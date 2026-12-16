/** Webview entry: a CodeMirror 6 editor kept in sync with the VS Code TextDocument. */
import { EditorState, Annotation, ChangeSpec, Compartment } from '@codemirror/state';
import { EditorView, keymap, drawSelection, highlightActiveLine, dropCursor } from '@codemirror/view';
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { autocompletion, CompletionContext, CompletionResult, closeBrackets } from '@codemirror/autocomplete';
import { search, searchKeymap } from '@codemirror/search';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { Frontmatter, WikiLink, Highlight, Hashtag } from './syntax';
import { livePreview, previewContext, PreviewContext } from './livePreview';
import { NoteIndex, NoteEntry } from '../core/resolve';
import { isoDate } from '../core/tasks';
import { diffText } from '../core/textdiff';
import type { EditChange, HostMessage, PreviewSettings, WebviewMessage, LinePos } from '../core/protocol';

interface VsCodeApi {
  postMessage(msg: WebviewMessage): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const post = (m: WebviewMessage) => vscode.postMessage(m);

const Remote = Annotation.define<boolean>();
let view: EditorView | null = null;
let index = new NoteIndex();
let settings: PreviewSettings = { addDoneDate: true, readableLineLength: true, colors: 'dossier' };
let docPath = '';
let eol = '\n';
let seq = 0;
const settingsCompartment = new Compartment();

// Images resolve through the host (it owns file access and webview URIs).
let imageId = 0;
const imageWaiters = new Map<number, (src: string | null) => void>();
const imageCache = new Map<string, Promise<string | null>>();
function resolveImage(target: string, wiki: boolean): Promise<string | null> {
  const key = `${wiki ? 'w' : 'm'}:${target}`;
  let p = imageCache.get(key);
  if (!p) {
    p = new Promise((resolve) => {
      const id = ++imageId;
      imageWaiters.set(id, resolve);
      post({ type: 'resolveImage', id, target, wiki });
    });
    imageCache.set(key, p);
  }
  return p;
}

const ctx: PreviewContext = {
  index: () => index,
  docPath: () => docPath,
  resolveImage,
  today: () => isoDate(new Date()),
  copy: (text) => post({ type: 'copy', text }),
};

/** `[[` completion over note titles, aliases and file names. */
function wikiCompletion(context: CompletionContext): CompletionResult | null {
  const before = context.matchBefore(/!?\[\[[^\[\]|#\n]*$/);
  if (!before) return null;
  const open = before.text.indexOf('[[') + 2;
  const from = before.from + open;
  const after = context.state.sliceDoc(context.pos, context.pos + 2);
  const close = after === ']]' ? '' : ']]';
  const seen = new Set<string>();
  const options = index
    .completionNames()
    .filter((n) => {
      const k = n.label.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((n) => ({
      label: n.label,
      detail: n.kind === 'alias' ? n.detail : n.path,
      type: n.kind === 'alias' ? 'variable' : 'text',
      apply: n.label + close,
    }));
  return { from, options, validFor: /^[^\[\]|#\n]*$/ };
}

const highlight = HighlightStyle.define([
  { tag: t.monospace, class: 'cm-inline-code' },
  { tag: t.link, class: 'cm-link' },
  { tag: t.url, class: 'cm-url' },
  { tag: t.quote, class: 'cm-quote' },
  { tag: t.processingInstruction, class: 'cm-formatting' },
  { tag: t.meta, class: 'cm-meta' },
  { tag: t.comment, class: 'cm-comment' },
  { tag: t.keyword, class: 'cm-keyword' },
  { tag: t.string, class: 'cm-string' },
  { tag: t.number, class: 'cm-number' },
]);

function toLinePos(state: EditorState, pos: number): LinePos {
  const line = state.doc.lineAt(pos);
  return { line: line.number - 1, ch: pos - line.from };
}
function fromLinePos(state: EditorState, p: LinePos): number {
  const n = Math.min(Math.max(p.line + 1, 1), state.doc.lines);
  const line = state.doc.line(n);
  return Math.min(line.from + p.ch, line.to);
}

/**
 * Host text uses the file's own line endings. CodeMirror stores lines without them
 * (positions count each break as one character), so CRLF becomes LF on the way in
 * and edits are sent back with the file's own line ending.
 */
function toEditorText(text: string): string {
  return eol === '\n' ? text : text.split(eol).join('\n');
}

let cursorTimer: ReturnType<typeof setTimeout> | undefined;

function createEditor(text: string, cursor?: LinePos) {
  const parent = document.getElementById('editor')!;
  const state = EditorState.create({
    doc: text,
    extensions: [
      previewContext.of(ctx),
      markdown({ base: markdownLanguage, extensions: [Frontmatter, WikiLink, Highlight, Hashtag], addKeymap: false }),
      syntaxHighlighting(highlight),
      livePreview(
        {
          openLink: (target, subpath, side) => post({ type: 'openLink', target, subpath, side }),
          openHref: (href, side) => post({ type: 'openHref', href, side }),
        },
        () => settings,
      ),
      EditorView.lineWrapping,
      drawSelection(),
      dropCursor(),
      highlightActiveLine(),
      closeBrackets(),
      autocompletion({ override: [wikiCompletion], icons: false }),
      search({ top: true }),
      // No CodeMirror undo history: VS Code owns undo/redo for the document, and the
      // webview forwards Ctrl/Cmd+Z to it, so the file's own undo stack is used.
      keymap.of([...markdownKeymap, ...searchKeymap, indentWithTab, ...defaultKeymap]),
      EditorView.contentAttributes.of({ spellcheck: 'true', 'aria-label': 'Note editor' }),
      EditorView.editorAttributes.of({ class: 'cm-s-obsidian' }),
      settingsCompartment.of([]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          for (const tr of u.transactions) {
            if (!tr.docChanged || tr.annotation(Remote)) continue;
            const changes: EditChange[] = [];
            tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
              changes.push({
                from: toLinePos(tr.startState, fromA),
                to: toLinePos(tr.startState, toA),
                insert: inserted.sliceString(0, inserted.length, eol),
              });
            });
            // iterChanges gives ranges in the old document; the host applies them as one edit.
            post({ type: 'edit', seq: ++seq, changes });
          }
        }
        if (u.selectionSet) {
          clearTimeout(cursorTimer);
          cursorTimer = setTimeout(() => post({ type: 'cursor', pos: toLinePos(u.state, u.state.selection.main.head) }), 150);
        }
      }),
    ],
  });
  view = new EditorView({ state, parent });
  if (cursor) {
    const pos = fromLinePos(view.state, cursor);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  }
  view.focus();
}

function applyRemote(text: string) {
  if (!view) return;
  const current = view.state.doc.toString();
  const next = toEditorText(text);
  const change = diffText(current, next);
  if (!change) return;
  const spec: ChangeSpec = { from: change.from, to: change.to, insert: change.insert };
  view.dispatch({ changes: spec, annotations: [Remote.of(true)] });
}

function refreshDecorations() {
  // Re-run the decorations when the note index changes (links may now resolve).
  view?.dispatch({ effects: settingsCompartment.reconfigure([]) });
}

function applyCss(css: string) {
  let el = document.getElementById('dossier-user-css') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'dossier-user-css';
    document.head.appendChild(el);
  }
  el.textContent = css;
  document.body.classList.toggle('vl-has-theme', !!css.trim());
}

function applySettings(s: PreviewSettings) {
  settings = s;
  document.querySelector('.markdown-source-view')?.classList.toggle('is-readable-line-width', s.readableLineLength);
  document.body.classList.toggle('dossier-palette', s.colors !== 'editor');
}

/** Obsidian themes key off body.theme-dark / body.theme-light. Follow VS Code's theme kind. */
function syncThemeClass() {
  const b = document.body;
  const dark = b.classList.contains('vscode-dark') || b.classList.contains('vscode-high-contrast');
  b.classList.toggle('theme-dark', dark);
  b.classList.toggle('theme-light', !dark);
}
syncThemeClass();
new MutationObserver(syncThemeClass).observe(document.body, { attributes: true, attributeFilter: ['class'] });

window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'init': {
      eol = msg.eol;
      docPath = msg.docPath;
      index = buildIndex(msg.notes);
      applySettings(msg.settings);
      applyCss(msg.css);
      if (!view) createEditor(toEditorText(msg.text), msg.cursor);
      else applyRemote(msg.text);
      break;
    }
    case 'update':
      // Ignore a host snapshot that doesn't yet include edits we've sent; a fresh one follows.
      if (msg.ackSeq < seq) return;
      applyRemote(msg.text);
      break;
    case 'notes':
      index = buildIndex(msg.notes);
      refreshDecorations();
      break;
    case 'settings':
      applySettings(msg.settings);
      refreshDecorations();
      break;
    case 'css':
      applyCss(msg.css);
      break;
    case 'image': {
      const w = imageWaiters.get(msg.id);
      imageWaiters.delete(msg.id);
      w?.(msg.src);
      break;
    }
  }
});

function buildIndex(notes: NoteEntry[]): NoteIndex {
  const i = new NoteIndex();
  for (const n of notes) i.upsert(n);
  return i;
}

post({ type: 'ready' });

// Exposed for tests and the demo page.
(window as unknown as { dossier: unknown }).dossier = { get view() { return view; } };
