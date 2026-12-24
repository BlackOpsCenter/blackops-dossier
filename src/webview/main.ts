/** Webview entry: a CodeMirror 6 editor kept in sync with the VS Code TextDocument. */
import { EditorState, Annotation, ChangeSpec, Compartment, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, drawSelection, highlightActiveLine, dropCursor } from '@codemirror/view';
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { autocompletion, CompletionContext, CompletionResult, closeBrackets } from '@codemirror/autocomplete';
import { search, searchKeymap } from '@codemirror/search';
import { ensureSyntaxTree, indentUnit, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { Frontmatter, WikiLink, Highlight, Hashtag } from './syntax';
import { focusTracking, headerWidget, indexChanged, livePreview, previewContext, webHost, type LinkHandlers, type PreviewContext } from './livePreview';
import { highlightStyle } from './highlight';
import { obsidianKeymap } from './formatting';
import { NoteHeader, bodyStart } from './header';
import { hoverCards } from './hover';
import { mobileToolbar } from './toolbar';
import { NoteIndex, NoteEntry } from '../core/resolve';
import { isoDate } from '../core/tasks';
import { findWikiLinks } from '../core/wikilinks';
import { diffLines, diffText } from '../core/textdiff';
import type { CompletionItem, EditChange, Heading, HostMessage, NoteMeta, PreviewSettings, WebviewMessage, LinePos } from '../core/protocol';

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
/** Web: which of the host's texts the editor holds. */
let rev = 0;
const settingsCompartment = new Compartment();
const modeCompartment = new Compartment();
/** Web: link targets the host looked up and didn't find. */
let missing = new Set<string>();
let header: NoteHeader | null = null;

// Requests the web host answers: note content for embeds and hover cards, and link completion.
let requestId = 0;
const waiters = new Map<number, (value: never) => void>();
function request<T>(send: (id: number) => void, timeout = 10_000): Promise<T | null> {
  const id = ++requestId;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiters.delete(id);
      resolve(null);
    }, timeout);
    waiters.set(id, (value) => {
      clearTimeout(timer);
      resolve(value as T);
    });
    send(id);
  });
}
function answer(id: number, value: unknown) {
  const w = waiters.get(id);
  waiters.delete(id);
  w?.(value as never);
}
type NoteBody = { title: string; markdown: string };
const noteCache = new Map<string, Promise<NoteBody | null>>();
function getNote(target: string): Promise<NoteBody | null> {
  const key = target.trim().toLowerCase();
  let p = noteCache.get(key);
  if (!p) {
    p = request<NoteBody>((id) => post({ type: 'getNote', id, target }));
    noteCache.set(key, p);
    // A miss or a timeout is asked again next time, so a note made meanwhile shows up.
    void p.then((n) => n ?? noteCache.delete(key));
  }
  return p;
}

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
  // Only the web host answers this, so in VS Code an embed stays a link.
  get getNote() {
    return settings.web ? getNote : undefined;
  },
  isMissing: (target) => (settings.web ? missing.has(target.trim().toLowerCase()) : !index.resolve(target, docPath)),
};

const handlers: LinkHandlers = {
  openLink: (target, subpath, side) => {
    if (settings.web && !target && subpath) return revealHeading(subpath);
    post({ type: 'openLink', target, subpath, side });
  },
  openHref: (href, side) => {
    if (settings.web && href.startsWith('#')) return revealHeading(href.slice(1));
    post({ type: 'openHref', href, side });
  },
};

/** Web: the host searches its notes, so the whole list never has to be sent here. */
async function remoteWikiCompletion(context: CompletionContext): Promise<CompletionResult | null> {
  const before = context.matchBefore(/!?\[\[[^\[\]|#\n]*$/);
  if (!before) return null;
  const from = before.from + before.text.indexOf('[[') + 2;
  const query = context.state.sliceDoc(from, context.pos);
  const close = context.state.sliceDoc(context.pos, context.pos + 2) === ']]' ? '' : ']]';
  const items = await request<CompletionItem[]>((id) => post({ type: 'completeNotes', id, query }), 5000);
  if (!items || context.aborted) return null;
  return {
    from,
    filter: false,
    options: items.map((n) => ({
      label: n.title,
      detail: n.detail,
      type: 'text',
      apply: (v: EditorView, _c: unknown, a: number, b: number) => {
        // Step over the closing brackets when they're already there.
        const end = a + n.title.length + 2;
        v.dispatch({ changes: { from: a, to: b, insert: n.title + close }, selection: { anchor: end }, userEvent: 'input.complete' });
      },
    })),
  };
}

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
  const web = !!settings.web;
  const state = EditorState.create({
    doc: text,
    extensions: [
      previewContext.of(ctx),
      markdown({ base: markdownLanguage, extensions: [Frontmatter, WikiLink, Highlight, Hashtag], addKeymap: false }),
      syntaxHighlighting(highlightStyle),
      web ? modeCompartment.of(modeExtensions()) : livePreview(handlers, () => settings),
      web ? webExtensions() : [],
      EditorView.lineWrapping,
      drawSelection(),
      dropCursor(),
      highlightActiveLine(),
      closeBrackets(),
      autocompletion({ override: [web ? remoteWikiCompletion : wikiCompletion], icons: false }),
      search({ top: true }),
      // No CodeMirror undo history: VS Code owns undo/redo for the document, and the
      // webview forwards Ctrl/Cmd+Z to it, so the file's own undo stack is used.
      keymap.of([...(web ? historyKeymap : []), ...markdownKeymap, ...searchKeymap, indentWithTab, ...defaultKeymap]),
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
            post({ type: 'edit', seq: ++seq, changes, ...(web ? { rev } : {}) });
          }
          if (web) afterChange(u.state);
        }
        if (u.selectionSet) {
          clearTimeout(cursorTimer);
          cursorTimer = setTimeout(() => post({ type: 'cursor', pos: toLinePos(u.state, u.state.selection.main.head) }), 150);
        }
      }),
    ],
  });
  view = new EditorView({ state, parent });
  if (web) return startWeb(view, cursor);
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
  // On the web the change is somebody else's edit: applied line by line so the caret stays put, and not theirs to undo.
  const one = settings.web ? null : diffText(current, next);
  const changes: ChangeSpec[] = settings.web ? diffLines(current, next) : one ? [one] : [];
  if (!changes.length) return;
  view.dispatch({ changes, annotations: [Remote.of(true), ...(settings.web ? [Transaction.addToHistory.of(false)] : [])] });
}

function refreshDecorations() {
  // Re-run the decorations when the note index changes (links may now resolve).
  view?.dispatch({ effects: [settingsCompartment.reconfigure([]), indexChanged.of(null)] });
}

// ---------------------------------------------------------------- web host

/** Live Preview, plain Markdown, or the finished note with nothing to edit. */
function modeExtensions() {
  const mode = settings.web?.mode ?? 'live';
  const live = livePreview(handlers, () => settings);
  if (mode === 'source') return [EditorView.editorAttributes.of({ class: 'vl-source' })];
  if (mode === 'reading') return [live, EditorState.readOnly.of(true), EditorView.editable.of(false)];
  return live;
}

function webExtensions() {
  return [
    webHost.of(true),
    // Outside the mode, so switching modes doesn't forget that the caret is in the note.
    focusTracking,
    history(),
    // A tab, as Obsidian does: two spaces don't nest under a numbered item.
    indentUnit.of('\t'),
    EditorState.tabSize.of(4),
    // First, so Ctrl/Cmd+B and friends win over CodeMirror's own keys.
    Prec.high(
      keymap.of([
        ...obsidianKeymap,
        { key: 'Alt-Enter', run: openLinkAtCaret },
      ]),
    ),
    headerWidget.of(header!),
  ];
}

function openLinkAtCaret(v: EditorView): boolean {
  const head = v.state.selection.main.head;
  const line = v.state.doc.lineAt(head);
  const link = findWikiLinks(line.text, line.from).find((l) => l.from <= head && l.to >= head);
  if (!link) return false;
  handlers.openLink(link.target, link.subpath, false);
  return true;
}

function startWeb(v: EditorView, cursor?: LinePos) {
  v.dispatch({ selection: { anchor: cursor ? fromLinePos(v.state, cursor) : bodyStart(v.state) } });
  // Obsidian wraps the text in these two, and themes set the line width on them.
  const sizer = document.createElement('div');
  sizer.className = 'cm-sizer';
  const container = document.createElement('div');
  container.className = 'cm-contentContainer';
  v.contentDOM.replaceWith(sizer);
  container.appendChild(v.contentDOM);
  sizer.appendChild(container);
  hoverCards(document.getElementById('editor')!, () => ctx, handlers);
  document.body.appendChild(mobileToolbar(() => view));
  v.scrollDOM.addEventListener('scroll', queueTopLine, { passive: true });
  afterChange(v.state, 0);
}

let changeTimer: ReturnType<typeof setTimeout> | undefined;
let linkTimer: ReturnType<typeof setTimeout> | undefined;
let sentOutline = '';
let sentLinks = '';
function afterChange(state: EditorState, wait = 300) {
  header?.sync(state);
  clearTimeout(changeTimer);
  clearTimeout(linkTimer);
  changeTimer = setTimeout(() => {
    const headings = outline(view!.state);
    const key = JSON.stringify(headings);
    if (key !== sentOutline) post({ type: 'outline', headings });
    sentOutline = key;
  }, wait);
  // Longer than the outline: each new target is a lookup for the host.
  linkTimer = setTimeout(() => {
    const targets = [...new Set(findWikiLinks(view!.state.doc.toString()).map((l) => l.target).filter(Boolean))];
    const key = targets.join('\n');
    if (key !== sentLinks) post({ type: 'links', targets });
    sentLinks = key;
  }, wait * 3);
}

export function outline(state: EditorState): Heading[] {
  const out: Heading[] = [];
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  tree.iterate({
    enter: (n) => {
      const m = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
      if (!m) return n.name === 'Document' || n.name === 'Blockquote';
      const line = state.doc.lineAt(n.from);
      const text = line.text
        .replace(/^\s*#{1,6}\s*/, '')
        .replace(/\s+#+\s*$/, '')
        .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|==|~~|`/g, '');
      if (text.trim()) out.push({ level: Number(m[1]), text: text.trim(), line: line.number - 1 });
      return false;
    },
  });
  return out;
}

let topTimer: ReturnType<typeof setTimeout> | undefined;
function queueTopLine() {
  if (topTimer) return;
  topTimer = setTimeout(() => {
    topTimer = undefined;
    if (!view) return;
    const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop + 60 - view.documentPadding.top);
    post({ type: 'topLine', line: view.state.doc.lineAt(top.from).number - 1 });
  }, 120);
}

function reveal(line: number, focus: boolean) {
  if (!view) return;
  const pos = view.state.doc.line(Math.min(Math.max(line + 1, 1), view.state.doc.lines)).from;
  view.dispatch({ ...(focus ? { selection: { anchor: pos } } : {}), effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) });
  if (focus) view.focus();
}

function revealHeading(name: string) {
  const want = name.split('#').pop()!.trim().toLowerCase();
  const hit = view && outline(view.state).find((h) => h.text.toLowerCase() === want);
  if (hit) reveal(hit.line, false);
}

function setMeta(meta: NoteMeta | undefined) {
  if (!meta || !settings.web) return;
  header ??= new NoteHeader(post, {
    managedKeys: () => settings.web?.managedKeys ?? [],
    readOnly: () => settings.web?.mode === 'reading',
    view: () => view,
    collapsed: innerWidth < 600,
  });
  if (view) header.sync(view.state);
  header.setMeta(meta);
}

const isMac = /Mac|iP(hone|ad|od)/.test(navigator.platform);

// These work wherever the focus is: in the note, the title or a property.
window.addEventListener('keydown', (e) => {
  // Cmd on a Mac, where Ctrl+E and Ctrl+O move the caret and open a line.
  if (!settings.web || !(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey) return;
  const name = ({ s: 'save', e: 'toggleReading', o: 'switcher' } as const)[e.key.toLowerCase() as 's' | 'e' | 'o'];
  if (!name) return;
  e.preventDefault();
  post({ type: 'shortcut', name });
});

function applyCss(css: string) {
  let el = document.getElementById('dossier-user-css') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'dossier-user-css';
    document.head.appendChild(el);
  }
  el.textContent = css;
  // A theme changes sizes, so the title's height and the line positions are measured again.
  requestAnimationFrame(() => header?.remeasure());
  document.body.classList.toggle('vl-has-theme', !!css.trim());
}

function applySettings(s: PreviewSettings) {
  const modeChanged = settings.web?.mode !== s.web?.mode;
  settings = s;
  if (s.web) {
    document.body.classList.toggle('theme-dark', s.web.dark);
    document.body.classList.toggle('theme-light', !s.web.dark);
    document.body.classList.toggle('is-mobile', matchMedia('(pointer: coarse)').matches);
    document.querySelector('.markdown-source-view')?.classList.toggle('is-live-preview', s.web.mode !== 'source');
    if (view && modeChanged) view.dispatch({ effects: modeCompartment.reconfigure(modeExtensions()) });
    header?.refresh();
  }
  document.querySelector('.markdown-source-view')?.classList.toggle('is-readable-line-width', s.readableLineLength);
  document.body.classList.toggle('dossier-palette', s.colors !== 'editor' && !s.web);
}

/** Obsidian themes key off body.theme-dark / body.theme-light. Follow VS Code's theme kind. */
function syncThemeClass() {
  if (settings.web) return; // the web host says which
  const b = document.body;
  const dark = b.classList.contains('vscode-dark') || b.classList.contains('vscode-high-contrast');
  b.classList.toggle('theme-dark', dark);
  b.classList.toggle('theme-light', !dark);
}
syncThemeClass();
new MutationObserver(syncThemeClass).observe(document.body, { attributes: true, attributeFilter: ['class'] });

window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  if (settings.web && e.source && e.source !== window.parent) return;
  const msg = e.data;
  switch (msg.type) {
    case 'init': {
      eol = msg.eol;
      docPath = msg.docPath;
      index = buildIndex(msg.notes);
      applySettings(msg.settings);
      applyCss(msg.css);
      setMeta(msg.meta);
      rev = msg.rev ?? 0;
      if (!view) createEditor(toEditorText(msg.text), msg.cursor);
      else applyRemote(msg.text);
      break;
    }
    case 'update':
      // Ignore a host snapshot that doesn't yet include edits we've sent; a fresh one follows.
      if (msg.ackSeq < seq) return;
      rev = msg.rev ?? 0;
      applyRemote(msg.text);
      break;
    case 'notes':
      index = buildIndex(msg.notes);
      missing = new Set((msg.missing ?? []).map((t) => t.trim().toLowerCase()));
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
      w?.(msg.blob ? URL.createObjectURL(msg.blob) : msg.src);
      break;
    }
    case 'meta':
      setMeta(msg.meta);
      break;
    case 'reveal':
      reveal(msg.line, msg.focus);
      break;
    case 'completions':
      answer(msg.id, msg.items);
      break;
    case 'noteContent':
      answer(msg.id, msg.note);
      break;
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
