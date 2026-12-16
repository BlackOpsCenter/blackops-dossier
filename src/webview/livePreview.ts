/**
 * Obsidian-style Live Preview for CodeMirror 6: Markdown syntax is hidden and
 * rendered everywhere except on the lines the selection touches.
 */
import { syntaxTree } from '@codemirror/language';
import { EditorState, Range, StateField, Extension, Facet } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { parseWikiLinkBody, isImageTarget } from '../core/wikilinks';
import { findTaskDates, toggleTaskLine as toggle } from '../core/tasks';
import type { NoteIndex } from '../core/resolve';
import { codeAt, codeText, plainCopy, quoteAt, quoteText } from './plainText';

export interface PreviewContext {
  index: () => NoteIndex;
  docPath: () => string;
  resolveImage: (target: string, wiki: boolean) => Promise<string | null>;
  today: () => string;
  /** Put text on the clipboard (through the host: the webview can't count on the browser clipboard). */
  copy: (text: string) => void;
}
export const previewContext = Facet.define<PreviewContext, PreviewContext>({ combine: (v) => v[0] });

// ---------------------------------------------------------------- helpers

/** Line numbers touched by any selection range. Empty when the editor is not focused and has never been clicked. */
function activeLines(state: EditorState): Set<number> {
  const out = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

const hidden = Decoration.replace({});

// ---------------------------------------------------------------- widgets

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly status: string) {
    super();
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked && o.status === this.status;
  }
  toDOM() {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'task-list-item-checkbox';
    box.checked = this.checked;
    box.dataset.task = this.status;
    box.setAttribute('aria-label', this.checked ? 'Mark task as not done' : 'Mark task as done');
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'list-bullet';
    s.textContent = '•';
    return s;
  }
}

class LinkWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly target: string,
    readonly subpath: string | undefined,
    readonly resolved: boolean,
    readonly tooltip: string,
    readonly embed: boolean,
  ) {
    super();
  }
  eq(o: LinkWidget) {
    return o.text === this.text && o.target === this.target && o.subpath === this.subpath && o.resolved === this.resolved && o.tooltip === this.tooltip && o.embed === this.embed;
  }
  toDOM() {
    const a = document.createElement('span');
    a.className = 'cm-hmd-internal-link vl-wikilink' + (this.resolved ? '' : ' is-unresolved') + (this.embed ? ' vl-embed-link' : '');
    a.dataset.target = this.target;
    if (this.subpath) a.dataset.subpath = this.subpath;
    a.title = this.tooltip;
    a.setAttribute('role', 'link');
    a.textContent = (this.embed ? '↳ ' : '') + this.text;
    return a;
  }
  ignoreEvent() {
    return false;
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly target: string, readonly wiki: boolean, readonly alt: string, readonly width: number | null, readonly ctx: PreviewContext) {
    super();
  }
  eq(o: ImageWidget) {
    return o.target === this.target && o.wiki === this.wiki && o.alt === this.alt && o.width === this.width;
  }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'image-embed vl-image';
    const img = document.createElement('img');
    img.alt = this.alt;
    if (this.width) img.width = this.width;
    wrap.appendChild(img);
    this.ctx.resolveImage(this.target, this.wiki).then((src) => {
      if (src) img.src = src;
      else {
        wrap.classList.add('is-unresolved');
        wrap.textContent = `Image not found: ${this.target}`;
      }
    });
    return wrap;
  }
}

class DateChipWidget extends WidgetType {
  constructor(readonly kind: string, readonly emoji: string, readonly date: string, readonly overdue: boolean) {
    super();
  }
  eq(o: DateChipWidget) {
    return o.kind === this.kind && o.date === this.date && o.overdue === this.overdue;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = `vl-date vl-date-${this.kind}` + (this.overdue ? ' is-overdue' : '');
    const labels: Record<string, string> = { due: 'Due', done: 'Done', created: 'Added', scheduled: 'Scheduled', start: 'Starts' };
    s.title = `${labels[this.kind] ?? ''} ${this.date}`.trim();
    s.textContent = `${this.emoji.replace('️', '')} ${formatDate(this.date)}`;
    return s;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement('hr');
    hr.className = 'vl-hr';
    return hr;
  }
}

class CalloutIconWidget extends WidgetType {
  constructor(readonly type: string, readonly title: string) {
    super();
  }
  eq(o: CalloutIconWidget) {
    return o.type === this.type && o.title === this.title;
  }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'callout-title-inner';
    s.textContent = this.title || this.type.charAt(0).toUpperCase() + this.type.slice(1);
    return s;
  }
}

const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

/** Copy button in the top right of a quote or code block. It copies the block's plain text. */
export class CopyButtonWidget extends WidgetType {
  constructor(readonly kind: 'quote' | 'code') {
    super();
  }
  eq(o: CopyButtonWidget) {
    return o.kind === this.kind;
  }
  toDOM(view: EditorView) {
    const label = this.kind === 'code' ? 'Copy code' : 'Copy quote';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `vl-copy-button vl-copy-${this.kind}`;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.contentEditable = 'false';
    btn.innerHTML = COPY_ICON;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Keep the caret where it is: a press here shouldn't move into the block and reveal its Markdown.
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = copyTextAt(view.state, view.posAtDOM(btn), this.kind);
      if (text === null) return;
      view.state.facet(previewContext).copy(text);
      btn.classList.add('is-copied');
      btn.innerHTML = CHECK_ICON + '<span>Copied</span>';
      btn.setAttribute('aria-label', 'Copied');
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.classList.remove('is-copied');
        btn.innerHTML = COPY_ICON;
        btn.setAttribute('aria-label', label);
      }, 1500);
    });
    return btn;
  }
  ignoreEvent() {
    return true;
  }
}

/** The plain text of the quote or code block whose first line holds `pos`. */
export function copyTextAt(state: EditorState, pos: number, kind: 'quote' | 'code'): string | null {
  const line = state.doc.lineAt(pos);
  // Look at the end of the first line too: the button sits before any text.
  for (const [p, side] of [[pos, 1], [line.to, -1]] as const) {
    const node = kind === 'code' ? codeAt(state, p, side) : quoteAt(state, p, side);
    if (node && state.doc.lineAt(node.from).number === line.number) return kind === 'code' ? codeText(state, node) : quoteText(state, node);
  }
  return null;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const thisYear = new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(y !== thisYear ? { year: 'numeric' } : {}) });
}

// ---------------------------------------------------------------- inline + line decorations

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const ctx = state.facet(previewContext);
  const active = activeLines(state);
  const today = ctx.today();
  const decos: Range<Decoration>[] = [];
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number);
  const lineClass = (pos: number, cls: string, attrs?: Record<string, string>) =>
    decos.push(Decoration.line({ class: cls, attributes: attrs }).range(state.doc.lineAt(pos).from));
  const hide = (from: number, to: number) => {
    if (to > from) decos.push(hidden.range(from, to));
  };
  const mark = (from: number, to: number, cls: string, attrs?: Record<string, string>) => {
    if (to > from) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(from, to));
  };
  const copyButton = (lineFrom: number, kind: 'quote' | 'code') => {
    lineClass(lineFrom, 'vl-has-copy');
    decos.push(Decoration.widget({ widget: new CopyButtonWidget(kind), side: -1 }).range(lineFrom));
  };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (ref) => {
        const node = ref.node;
        const name = node.name;
        const nFrom = node.from;
        const nTo = node.to;

        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          const level = heading[1];
          lineClass(nFrom, `HyperMD-header HyperMD-header-${level}`);
          mark(nFrom, nTo, `cm-header cm-header-${level}`);
          if (!isActive(nFrom)) {
            const m = node.getChild('HeaderMark');
            if (m) hide(m.from, Math.min(m.to + 1, nTo));
          }
          return;
        }
        const setext = /^SetextHeading(\d)$/.exec(name);
        if (setext) {
          lineClass(nFrom, `HyperMD-header HyperMD-header-${setext[1]}`);
          mark(nFrom, state.doc.lineAt(nFrom).to, `cm-header cm-header-${setext[1]}`);
          return;
        }

        switch (name) {
          case 'Frontmatter':
          case 'Table':
            return false; // drawn by the block field
          case 'Emphasis':
            mark(nFrom, nTo, 'cm-em');
            if (!isActive(nFrom)) hideChildren(node, 'EmphasisMark', hide);
            return;
          case 'StrongEmphasis':
            mark(nFrom, nTo, 'cm-strong');
            if (!isActive(nFrom)) hideChildren(node, 'EmphasisMark', hide);
            return;
          case 'Strikethrough':
            mark(nFrom, nTo, 'cm-strikethrough');
            if (!isActive(nFrom)) hideChildren(node, 'StrikethroughMark', hide);
            return;
          case 'Highlight':
            mark(nFrom, nTo, 'cm-highlight');
            if (!isActive(nFrom)) hideChildren(node, 'HighlightMark', hide);
            return;
          case 'InlineCode':
            mark(nFrom, nTo, 'cm-inline-code');
            if (!isActive(nFrom)) hideChildren(node, 'CodeMark', hide);
            return false;
          case 'Hashtag':
            mark(nFrom, nTo, 'cm-hashtag', { 'data-tag': state.sliceDoc(nFrom + 1, nTo) });
            return;
          case 'WikiLink':
            wikiLink(node);
            return false;
          case 'Link':
            mdLink(node);
            return false;
          case 'Image':
            mdImage(node);
            return false;
          case 'URL':
            if (node.parent?.name === 'Autolink' || node.parent?.name === 'Paragraph' || node.parent?.name === 'Task') {
              mark(nFrom, nTo, 'cm-url external-link', { 'data-href': state.sliceDoc(nFrom, nTo) });
            }
            return;
          case 'HorizontalRule':
            if (!isActive(nFrom)) decos.push(Decoration.replace({ widget: new HrWidget() }).range(nFrom, nTo));
            return;
          case 'Blockquote':
            blockquote(node);
            return;
          case 'FencedCode':
          case 'CodeBlock':
            codeBlock(node);
            return false;
          case 'ListItem':
            listItem(node);
            return;
        }
        return;
      },
    });
  }

  function wikiLink(node: SyntaxNode) {
    const raw = state.sliceDoc(node.from, node.to);
    const embed = raw.startsWith('!');
    const body = raw.slice(embed ? 3 : 2, -2);
    const link = parseWikiLinkBody(body);
    const index = ctx.index();
    const res = link.target ? index.resolve(link.target, ctx.docPath()) : null;
    const resolved = !link.target || !!res;
    const touching = selectionTouches(state, node.from, node.to);
    if (embed && isImageTarget(link.target)) {
      if (touching) {
        mark(node.from, node.to, 'cm-hmd-embed');
      } else {
        const width = link.alias && /^\d+$/.test(link.alias) ? Number(link.alias) : null;
        decos.push(Decoration.replace({ widget: new ImageWidget(link.target, true, link.alias && !width ? link.alias : link.target, width, ctx) }).range(node.from, node.to));
      }
      return;
    }
    const tooltip = res ? `${res.note.title ?? res.note.path}${res.ambiguous ? ` (also matches ${res.candidates.length - 1} other note${res.candidates.length > 2 ? 's' : ''})` : ''}\n${res.note.excerpt ?? ''}`.trim() : link.target ? `No note named "${link.target}" yet. Click to create it.` : '';
    if (touching) {
      const marks = node.getChildren('WikiLinkMark');
      for (const m of marks) mark(m.from, m.to, 'cm-formatting-link');
      const inner = marks.length === 2 ? [marks[0].to, marks[1].from] : [node.from, node.to];
      mark(inner[0], inner[1], 'cm-hmd-internal-link vl-wikilink-source' + (resolved ? '' : ' is-unresolved'), {
        'data-target': link.target,
        ...(link.subpath ? { 'data-subpath': link.subpath } : {}),
        title: `${tooltip}\n(Ctrl/Cmd-click to open)`.trim(),
      });
    } else {
      decos.push(Decoration.replace({ widget: new LinkWidget(link.display, link.target, link.subpath, resolved, tooltip, embed) }).range(node.from, node.to));
    }
  }

  function mdLink(node: SyntaxNode) {
    const urlNode = node.getChild('URL');
    const marks = node.getChildren('LinkMark');
    const href = urlNode ? state.sliceDoc(urlNode.from, urlNode.to) : '';
    if (marks.length < 2) return;
    const textFrom = marks[0].to;
    const textTo = marks[1].from;
    mark(textFrom, textTo, 'cm-link' + (href ? ' vl-mdlink' : ''), href ? { 'data-href': href, title: href } : undefined);
    if (!selectionTouches(state, node.from, node.to) && href) {
      hide(node.from, textFrom);
      hide(textTo, node.to);
    }
  }

  function mdImage(node: SyntaxNode) {
    if (selectionTouches(state, node.from, node.to)) return;
    const urlNode = node.getChild('URL');
    const marks = node.getChildren('LinkMark');
    if (!urlNode || marks.length < 2) return;
    const alt = state.sliceDoc(marks[0].to, marks[1].from);
    const width = /\|(\d+)$/.exec(alt);
    decos.push(
      Decoration.replace({ widget: new ImageWidget(state.sliceDoc(urlNode.from, urlNode.to), false, alt.replace(/\|\d+$/, ''), width ? Number(width[1]) : null, ctx) }).range(node.from, node.to),
    );
  }

  function blockquote(node: SyntaxNode) {
    const first = state.doc.lineAt(node.from);
    if (!hasAncestor(node, 'Blockquote')) copyButton(first.from, 'quote');
    const callout = /^(\s*>\s*)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/.exec(first.text);
    const startLine = first.number;
    const endLine = state.doc.lineAt(node.to).number;
    for (let n = startLine; n <= endLine; n++) {
      const line = state.doc.line(n);
      if (callout) {
        const cls = ['HyperMD-quote', 'HyperMD-callout', 'vl-callout'];
        if (n === startLine) cls.push('vl-callout-title');
        if (n === endLine) cls.push('vl-callout-last');
        decos.push(Decoration.line({ class: cls.join(' '), attributes: { 'data-callout': callout[2].toLowerCase() } }).range(line.from));
      } else {
        decos.push(Decoration.line({ class: 'HyperMD-quote HyperMD-quote-1' }).range(line.from));
      }
      const qm = /^(\s*>[ \t]?)+/.exec(line.text);
      if (qm && !active.has(n)) hide(line.from, line.from + qm[0].length);
    }
    if (callout && !active.has(startLine)) {
      const start = first.from + callout[1].length;
      decos.push(Decoration.replace({ widget: new CalloutIconWidget(callout[2].toLowerCase(), callout[4]) }).range(start, first.to));
    }
  }

  function codeBlock(node: SyntaxNode) {
    const startLine = state.doc.lineAt(node.from).number;
    // A code block that opens on a quote's first line shares that quote's button.
    const quote = quoteAt(state, node.from, 1);
    if (!quote || state.doc.lineAt(quote.from).number !== startLine) copyButton(state.doc.line(startLine).from, 'code');
    const endLine = state.doc.lineAt(node.to).number;
    const fenced = node.name === 'FencedCode';
    for (let n = startLine; n <= endLine; n++) {
      const line = state.doc.line(n);
      const cls = ['HyperMD-codeblock', 'HyperMD-codeblock-bg', 'vl-codeblock'];
      if (n === startLine) cls.push('HyperMD-codeblock-begin', 'vl-codeblock-begin');
      if (n === endLine) cls.push('HyperMD-codeblock-end', 'vl-codeblock-end');
      decos.push(Decoration.line({ class: cls.join(' ') }).range(line.from));
      if (fenced && (n === startLine || n === endLine) && !selectionTouches(state, node.from, node.to)) {
        mark(line.from, line.to, 'vl-codeblock-fence');
      }
    }
  }

  function listItem(node: SyntaxNode) {
    const markNode = node.getChild('ListMark');
    if (!markNode) return;
    const line = state.doc.lineAt(markNode.from);
    const task = node.getChild('Task');
    const lineActive = active.has(line.number);
    const markText = state.sliceDoc(markNode.from, markNode.to);
    const bullet = /^[-*+]$/.test(markText);
    if (task) {
      const tm = task.getChild('TaskMarker');
      if (!tm) return;
      const status = state.sliceDoc(tm.from + 1, tm.to - 1);
      const checked = status !== ' ';
      lineClass(line.from, 'HyperMD-task-line' + (checked ? ' is-checked' : ''), { 'data-task': status });
      if (checked) mark(tm.to, task.to, 'vl-task-done-text');
      // Hide "- " before the checkbox unless the cursor is right on it.
      if (bullet && !selectionTouches(state, markNode.from, tm.to)) hide(markNode.from, tm.from);
      if (!selectionTouches(state, tm.from, tm.to)) decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, status) }).range(tm.from, tm.to));
      const lineText = state.sliceDoc(task.from, task.to);
      for (const d of findTaskDates(lineText)) {
        const dFrom = task.from + d.from;
        const dTo = task.from + d.to;
        if (lineActive) continue;
        const overdue = d.kind === 'due' && !checked && d.date < today;
        decos.push(Decoration.replace({ widget: new DateChipWidget(d.kind, d.emoji, d.date, overdue) }).range(dFrom, dTo));
      }
      return;
    }
    lineClass(line.from, 'HyperMD-list-line');
    if (bullet && !lineActive) decos.push(Decoration.replace({ widget: new BulletWidget() }).range(markNode.from, markNode.to));
  }

  return Decoration.set(decos, true);
}

function hasAncestor(node: SyntaxNode, name: string): boolean {
  for (let p = node.parent; p; p = p.parent) if (p.name === name) return true;
  return false;
}

function hideChildren(node: SyntaxNode, name: string, hide: (from: number, to: number) => void) {
  for (const c of node.getChildren(name)) hide(c.from, c.to);
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state) || u.transactions.some((t) => t.effects.length)) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------------------------------------------------------------- block widgets: frontmatter and tables

class PropertiesWidget extends WidgetType {
  constructor(readonly yaml: string, readonly from: number) {
    super();
  }
  eq(o: PropertiesWidget) {
    return o.yaml === this.yaml && o.from === this.from;
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'metadata-container vl-properties';
    wrap.dataset.pos = String(this.from);
    const head = document.createElement('div');
    head.className = 'metadata-properties-heading';
    head.textContent = 'Properties';
    wrap.appendChild(head);
    const list = document.createElement('div');
    list.className = 'metadata-properties';
    let current: HTMLElement | null = null;
    for (const raw of this.yaml.split(/\r?\n/)) {
      const kv = /^([A-Za-z0-9_-][^:]*):\s*(.*)$/.exec(raw);
      const item = /^\s*-\s+(.*)$/.exec(raw);
      if (kv) {
        const row = document.createElement('div');
        row.className = 'metadata-property';
        row.dataset.propertyKey = kv[1];
        const k = document.createElement('div');
        k.className = 'metadata-property-key';
        k.textContent = kv[1];
        const v = document.createElement('div');
        v.className = 'metadata-property-value';
        const inline = /^\[(.*)\]$/.exec(kv[2].trim());
        if (inline) {
          for (const part of inline[1].split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)) {
            const pill = document.createElement('span');
            pill.className = 'multi-select-pill';
            pill.textContent = part;
            v.appendChild(pill);
          }
        } else {
          v.textContent = kv[2].replace(/^["']|["']$/g, '');
        }
        row.append(k, v);
        list.appendChild(row);
        current = v;
      } else if (item && current) {
        const pill = document.createElement('span');
        pill.className = 'multi-select-pill';
        pill.textContent = item[1].replace(/^["']|["']$/g, '');
        current.appendChild(pill);
      }
    }
    wrap.appendChild(list);
    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}

interface Cell {
  text: string;
  pos: number;
}

export function splitTableRow(line: string, lineFrom: number): Cell[] {
  const cells: Cell[] = [];
  let i = 0;
  const n = line.length;
  while (i < n && /\s/.test(line[i])) i++;
  if (line[i] === '|') i++;
  let start = i;
  let cur = '';
  for (; i <= n; i++) {
    const c = line[i];
    if (i === n || (c === '|' && line[i - 1] !== '\\')) {
      const text = cur.trim();
      if (i < n || text) cells.push({ text: text.replace(/\\\|/g, '|'), pos: lineFrom + start + (cur.length - cur.trimStart().length) });
      cur = '';
      start = i + 1;
    } else {
      cur += c;
    }
  }
  return cells;
}

class TableWidget extends WidgetType {
  constructor(readonly source: string, readonly from: number) {
    super();
  }
  eq(o: TableWidget) {
    return o.source === this.source && o.from === this.from;
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-table-widget vl-table';
    const table = document.createElement('table');
    const lines = this.source.split('\n');
    let offset = this.from;
    const rows: { cells: Cell[]; header: boolean }[] = [];
    let aligns: string[] = [];
    lines.forEach((l, idx) => {
      if (idx === 1 && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l)) {
        aligns = splitTableRow(l, 0).map((c) => (c.text.startsWith(':') && c.text.endsWith(':') ? 'center' : c.text.endsWith(':') ? 'right' : 'left'));
      } else {
        rows.push({ cells: splitTableRow(l, offset), header: idx === 0 });
      }
      offset += l.length + 1;
    });
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');
    for (const r of rows) {
      const tr = document.createElement('tr');
      r.cells.forEach((c, i) => {
        const td = document.createElement(r.header ? 'th' : 'td');
        td.textContent = c.text.replace(/\*\*|__|==|`/g, '').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2');
        td.dataset.pos = String(c.pos);
        if (aligns[i]) td.style.textAlign = aligns[i];
        tr.appendChild(td);
      });
      (r.header ? thead : tbody).appendChild(tr);
    }
    table.append(thead, tbody);
    wrap.appendChild(table);
    wrap.dataset.pos = String(this.from);
    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}

function buildBlocks(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter: (ref) => {
      if (ref.name === 'Frontmatter') {
        if (!selectionTouches(state, ref.from, ref.to)) {
          const text = state.sliceDoc(ref.from, ref.to);
          const yaml = text.split('\n').slice(1, -1).join('\n');
          decos.push(Decoration.replace({ widget: new PropertiesWidget(yaml, ref.from), block: true }).range(ref.from, ref.to));
        } else {
          const a = state.doc.lineAt(ref.from).number;
          const b = state.doc.lineAt(ref.to).number;
          for (let n = a; n <= b; n++) decos.push(Decoration.line({ class: 'vl-frontmatter-line cm-hmd-frontmatter' }).range(state.doc.line(n).from));
        }
        return false;
      }
      if (ref.name === 'Table') {
        const from = state.doc.lineAt(ref.from).from;
        const to = state.doc.lineAt(ref.to).to;
        if (!selectionTouches(state, from, to)) {
          decos.push(Decoration.replace({ widget: new TableWidget(state.sliceDoc(from, to), from), block: true }).range(from, to));
        } else {
          const a = state.doc.lineAt(from).number;
          const b = state.doc.lineAt(to).number;
          for (let n = a; n <= b; n++) decos.push(Decoration.line({ class: 'HyperMD-table-row vl-table-source' }).range(state.doc.line(n).from));
        }
        return false;
      }
      return;
    },
  });
  return Decoration.set(decos, true);
}

const blockField = StateField.define<DecorationSet>({
  create: (s) => buildBlocks(s),
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return buildBlocks(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---------------------------------------------------------------- events

export interface LinkHandlers {
  openLink(target: string, subpath: string | undefined, side: boolean): void;
  openHref(href: string, side: boolean): void;
}

export function toggleTaskAt(view: EditorView, pos: number, addDoneDate: boolean, today: string): boolean {
  const line = view.state.doc.lineAt(pos);
  // Imported lazily to keep this module's top free of cycles.
  const next = toggle(line.text, { addDoneDate, today });
  if (next === null || next === line.text) return false;
  // Change only the differing span so the edit is as small as possible.
  let a = 0;
  while (a < line.text.length && a < next.length && line.text[a] === next[a]) a++;
  let b = line.text.length;
  let c = next.length;
  while (b > a && c > a && line.text[b - 1] === next[c - 1]) {
    b--;
    c--;
  }
  view.dispatch({ changes: { from: line.from + a, to: line.from + b, insert: next.slice(a, c) }, userEvent: 'input.toggle-task' });
  return true;
}


export function livePreview(handlers: LinkHandlers, getSettings: () => { addDoneDate: boolean }): Extension {
  return [
    inlinePlugin,
    blockField,
    // Copying text inside a quote gives the text, not its "> " Markdown.
    EditorView.clipboardOutputFilter.of(plainCopy),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        const t = e.target as HTMLElement;
        const box = t.closest('.task-list-item-checkbox');
        if (box) {
          e.preventDefault();
          const pos = view.posAtDOM(box);
          toggleTaskAt(view, pos, getSettings().addDoneDate, view.state.facet(previewContext).today());
          return true;
        }
        const mod = e.metaKey || e.ctrlKey;
        const wl = t.closest('.vl-wikilink') as HTMLElement | null;
        const src = t.closest('.vl-wikilink-source') as HTMLElement | null;
        const link = wl ?? (mod ? src : null);
        if (link && e.button === 0) {
          e.preventDefault();
          handlers.openLink(link.dataset.target ?? '', link.dataset.subpath, mod || e.altKey);
          return true;
        }
        const href = t.closest('[data-href]') as HTMLElement | null;
        if (href && e.button === 0 && (mod || !href.classList.contains('vl-wikilink-source'))) {
          // Rendered Markdown links open on click; on the active line they need Ctrl/Cmd so you can edit them.
          const line = view.state.doc.lineAt(view.posAtDOM(href));
          const onActive = activeLines(view.state).has(line.number);
          if (!onActive || mod) {
            e.preventDefault();
            handlers.openHref(href.dataset.href!, mod);
            return true;
          }
        }
        const block = t.closest('.vl-table td, .vl-table th, .vl-properties, .vl-table') as HTMLElement | null;
        if (block?.dataset.pos) {
          e.preventDefault();
          const pos = Number(block.dataset.pos);
          view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) }, scrollIntoView: true });
          view.focus();
          return true;
        }
        return false;
      },
      keydown(e, view) {
        // Space on a focused checkbox (keyboard users).
        const t = e.target as HTMLElement;
        if ((e.key === ' ' || e.key === 'Enter') && t.classList?.contains('task-list-item-checkbox')) {
          e.preventDefault();
          toggleTaskAt(view, view.posAtDOM(t), getSettings().addDoneDate, view.state.facet(previewContext).today());
          return true;
        }
        return false;
      },
    }),
  ];
}

