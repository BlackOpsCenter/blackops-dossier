/**
 * The page's side of the web editor: builds the sandboxed frame, keeps the
 * Markdown in step with it, and answers what it asks for. No framework, no
 * dependencies, so any page can use it (BlackOps wraps it in React).
 *
 * Why a frame: a theme is somebody else's CSS. In here it can restyle the note
 * as freely as it does in Obsidian, but it can't reach, cover or imitate the
 * page around it, and the frame's own policy stops it from loading anything.
 */
import type { CompletionItem, EditChange, Heading, HostMessage, NoteMeta, WebviewMessage } from '../core/protocol';
import type { NoteEntry } from '../core/resolve';
import { applyChanges, diffLines, rebaseEdit, type TextChange } from '../core/textdiff';

export type EditorMode = 'live' | 'source' | 'reading';

export interface EditorAssets {
  /** Absolute URL of dist/web-editor.js, or its source. */
  script: { url: string } | { inline: string };
  style: { url: string } | { inline: string };
}

export interface LinkLookup {
  notes: NoteEntry[];
  missing: string[];
}

export interface NoteEditorOptions {
  assets: EditorAssets;
  text: string;
  meta: NoteMeta;
  themeCss: string;
  dark: boolean;
  mode: EditorMode;
  readableLineLength?: boolean;
  managedKeys?: string[];
  title?: string;
  onChange(text: string): void;
  onTitle(value: string): void;
  onProperty(key: string, value: string, values?: string[]): void;
  onOutline?(headings: Heading[]): void;
  onTopLine?(line: number): void;
  onShortcut?(name: 'save' | 'toggleReading' | 'switcher'): void;
  onOpenLink(target: string, subpath: string | undefined, newTab: boolean): void;
  onOpenHref(href: string): void;
  onCopy?(text: string): void;
  lookupLinks(targets: string[]): Promise<LinkLookup>;
  completeNotes(query: string): Promise<CompletionItem[]>;
  getNote(target: string): Promise<{ title: string; markdown: string } | null>;
  /** The image's bytes, or null. The frame has no network, so it can't fetch them itself. */
  loadImage(target: string, wiki: boolean): Promise<Blob | null>;
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The frame's whole document. Exported for tests: the policy in it is what contains a theme. */
export function frameDocument(assets: EditorAssets, nonce: string): string {
  const scriptSrc = 'url' in assets.script ? new URL(assets.script.url) : null;
  const styleSrc = 'url' in assets.style ? new URL(assets.style.url) : null;
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    // Themes are inline styles. Nothing a stylesheet can ask for (images, fonts, @import) may leave the page.
    `style-src 'unsafe-inline'${styleSrc ? ` ${styleSrc.origin}${styleSrc.pathname}` : ''}`,
    'img-src data: blob:',
    'font-src data:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const script = scriptSrc
    ? `<script nonce="${nonce}" src="${attr(scriptSrc.href)}"></script>`
    : `<script nonce="${nonce}">${(assets.script as { inline: string }).inline.replace(/<\/script/gi, '<\\/script')}</script>`;
  const style = styleSrc ? `<link rel="stylesheet" href="${attr(styleSrc.href)}">` : `<style>${(assets.style as { inline: string }).inline.replace(/<\/style/gi, '<\\/style')}</style>`;
  // The nesting is Obsidian's, so theme selectors that start at the app or workspace still match.
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${attr(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
${style}
<title>Note</title>
</head>
<body class="dossier dossier-web theme-dark show-inline-title is-focused">
<div class="app-container"><div class="horizontal-main-container"><div class="workspace is-left-sidedock-open"><div class="workspace-split mod-vertical mod-root"><div class="workspace-tabs mod-active mod-top"><div class="workspace-tab-container"><div class="workspace-leaf mod-active"><div class="workspace-leaf-content" data-type="markdown" data-mode="source"><div class="view-content"><div class="markdown-source-view cm-s-obsidian mod-cm6 node-insert-event is-readable-line-width is-live-preview is-folding show-properties" id="editor"></div></div></div></div></div></div></div></div></div></div>
${script}
</body>
</html>`;
}

/**
 * Links the page may open for a note. Everything else (javascript:, data:, file:) is dropped.
 * Only what Markdown itself links without a scheme gets one: `other.md` is a note, not a website.
 */
export function safeHref(href: string): string | null {
  const bare = /^www\./i.test(href) ? `https://${href}` : /^[^\s/@:]+@[^\s/@:]+\.[^\s/@:]+$/.test(href) ? `mailto:${href}` : href;
  try {
    const url = new URL(bare);
    return ['http:', 'https:', 'mailto:', 'tel:', 'obsidian:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** `[text](other note.md#Heading)`: a relative path is another note, as in Obsidian. */
export function noteHref(href: string): { target: string; subpath?: string } | null {
  if (/^([a-z][a-z\d+.-]*:|\/|www\.)/i.test(href)) return null;
  let path = href;
  try {
    path = decodeURIComponent(href);
  } catch {
    // A stray % sign: use it as written.
  }
  const hash = path.indexOf('#');
  const target = (hash < 0 ? path : path.slice(0, hash)).replace(/^(\.\.?\/)+/, '').replace(/\.md$/i, '').trim();
  const subpath = hash < 0 ? undefined : path.slice(hash + 1) || undefined;
  return target ? { target, subpath } : null;
}

/** Positions in an edit are lines and columns in the text before it; these are plain offsets, in order. */
function toOffsets(text: string, changes: EditChange[]): TextChange[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const at = (p: { line: number; ch: number }) => Math.min((starts[p.line] ?? text.length) + p.ch, text.length);
  return changes.map((c) => ({ from: at(c.from), to: at(c.to), insert: c.insert })).sort((a, b) => a.from - b.from);
}

export function applyLineEdits(text: string, changes: EditChange[]): string {
  return applyChanges(text, toOffsets(text, changes));
}

export class NoteEditorFrame {
  readonly iframe: HTMLIFrameElement;
  private text: string;
  private eol: string;
  private lastSeq = 0;
  /** Numbers each text sent to the frame. An edit says which one it was typed on. */
  private rev = 0;
  /** What the frame shows, as far as its edits have told, and the newer texts it may not have taken in yet. */
  private frameText: string;
  private frameRev = 0;
  private sent = new Map<number, string>();
  private ready = false;
  private opts: NoteEditorOptions;
  private readonly listener: (e: MessageEvent) => void;

  constructor(parent: HTMLElement, opts: NoteEditorOptions) {
    this.opts = opts;
    this.text = opts.text;
    this.frameText = opts.text;
    this.eol = opts.text.includes('\r\n') ? '\r\n' : '\n';
    this.iframe = document.createElement('iframe');
    // No allow-same-origin: whatever runs in the frame has no cookies, storage or access to this page.
    this.iframe.setAttribute('sandbox', 'allow-scripts');
    this.iframe.title = opts.title ?? 'Note editor';
    this.iframe.style.cssText = 'display:block;width:100%;height:100%;border:0;color-scheme:normal';
    this.listener = (e) => {
      if (e.source !== this.iframe.contentWindow || !e.data || e.data.dossier !== 1) return;
      this.receive(e.data.m as WebviewMessage);
    };
    window.addEventListener('message', this.listener);
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    this.iframe.srcdoc = frameDocument(opts.assets, nonce);
    parent.appendChild(this.iframe);
  }

  destroy() {
    window.removeEventListener('message', this.listener);
    this.iframe.remove();
  }

  getText(): string {
    return this.text;
  }

  /** New text from outside (an agent's edit, a reload). The caret and undo history stay. */
  setText(text: string) {
    if (text === this.text) return;
    this.text = text;
    this.sendText();
  }

  private sendText() {
    this.sent.set(++this.rev, this.text);
    this.send({ type: 'update', text: this.text, ackSeq: this.lastSeq, rev: this.rev });
  }

  /**
   * An edit from the frame. When it was typed before the frame took in our latest text, it's moved
   * onto that text, so neither side is lost, and the frame gets the result.
   */
  private edit(changes: EditChange[], rev: number) {
    if (rev > this.frameRev) {
      this.frameText = this.sent.get(rev) ?? this.text;
      this.frameRev = rev;
    }
    for (const r of this.sent.keys()) if (r <= this.frameRev) this.sent.delete(r);
    const edits = toOffsets(this.frameText, changes);
    const next = applyChanges(this.frameText, edits);
    if (rev === this.rev) {
      this.text = next;
    } else {
      const ours = diffLines(this.frameText, this.text);
      this.text = applyChanges(this.text, edits.flatMap((e) => rebaseEdit(e, ours)));
    }
    this.frameText = next;
    this.opts.onChange(this.text);
    // Not when onChange itself set a newer text: that one is on its way already.
    if (rev < this.rev && this.sent.get(this.rev) !== this.text) this.sendText();
    else if (rev < this.rev) this.send({ type: 'update', text: this.text, ackSeq: this.lastSeq, rev: this.rev });
  }

  update(patch: Partial<Pick<NoteEditorOptions, 'meta' | 'themeCss' | 'dark' | 'mode' | 'readableLineLength'>>) {
    this.opts = { ...this.opts, ...patch };
    if ('themeCss' in patch) this.send({ type: 'css', css: this.opts.themeCss });
    if ('dark' in patch || 'mode' in patch || 'readableLineLength' in patch) this.send({ type: 'settings', settings: this.settings() });
    if ('meta' in patch) this.send({ type: 'meta', meta: this.opts.meta });
  }

  /** Swap callbacks without rebuilding the frame (React passes new ones on every render). */
  setHandlers(handlers: Partial<NoteEditorOptions>) {
    Object.assign(this.opts, handlers);
  }

  reveal(line: number, focus = false) {
    this.send({ type: 'reveal', line, focus });
  }

  private settings() {
    return {
      addDoneDate: false,
      readableLineLength: this.opts.readableLineLength ?? true,
      colors: 'editor' as const,
      web: { dark: this.opts.dark, mode: this.opts.mode, managedKeys: this.opts.managedKeys ?? [] },
    };
  }

  private send(m: HostMessage) {
    if (this.ready || m.type === 'init') this.iframe.contentWindow?.postMessage(m, '*');
  }

  private receive(m: WebviewMessage) {
    const o = this.opts;
    switch (m.type) {
      case 'ready':
        this.ready = true;
        this.lastSeq = 0;
        this.frameText = this.text;
        this.frameRev = this.rev;
        this.sent.clear();
        this.send({ type: 'init', text: this.text, rev: this.rev, eol: this.eol, settings: this.settings(), notes: [], docPath: '', css: o.themeCss, meta: o.meta });
        break;
      case 'edit':
        this.lastSeq = m.seq;
        this.edit(m.changes, m.rev ?? this.rev);
        break;
      case 'title':
        o.onTitle(m.value);
        break;
      case 'property':
        o.onProperty(m.key, m.value, m.values);
        break;
      case 'outline':
        o.onOutline?.(m.headings);
        break;
      case 'topLine':
        o.onTopLine?.(m.line);
        break;
      case 'shortcut':
        o.onShortcut?.(m.name);
        break;
      case 'openLink':
        o.onOpenLink(m.target, m.subpath, m.side);
        break;
      case 'openHref': {
        const note = noteHref(m.href);
        const href = note ? null : safeHref(m.href);
        if (note) o.onOpenLink(note.target, note.subpath, m.side);
        else if (href) o.onOpenHref(href);
        break;
      }
      case 'copy':
        if (o.onCopy) o.onCopy(m.text);
        else void navigator.clipboard?.writeText(m.text).catch(() => {});
        break;
      case 'links':
        void o.lookupLinks(m.targets).then(
          (r) => this.send({ type: 'notes', notes: r.notes, missing: r.missing }),
          () => {}, // links stay drawn as links
        );
        break;
      case 'completeNotes':
        void o.completeNotes(m.query).then(
          (items) => this.send({ type: 'completions', id: m.id, items }),
          () => this.send({ type: 'completions', id: m.id, items: [] }),
        );
        break;
      case 'getNote':
        void o.getNote(m.target).then(
          (note) => this.send({ type: 'noteContent', id: m.id, note }),
          () => this.send({ type: 'noteContent', id: m.id, note: null }),
        );
        break;
      case 'resolveImage':
        void o.loadImage(m.target, m.wiki).then(
          (blob) => this.send({ type: 'image', id: m.id, src: null, ...(blob ? { blob } : {}) }),
          () => this.send({ type: 'image', id: m.id, src: null }),
        );
        break;
    }
  }
}

export type { CompletionItem, Heading, HostProperty, NoteMeta } from '../core/protocol';
