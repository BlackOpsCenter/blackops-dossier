/**
 * Plain text for what the Live Preview shows: quotes without their `>` markers,
 * callout headers and inline Markdown, and code without its fences.
 * Used by the copy buttons and when copying a selection inside a quote.
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { parseWikiLinkBody } from '../core/wikilinks';

const CALLOUT_HEAD = /^\[![\w-]+\][+-]?[ \t]*/;

interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** The outermost quote that holds `pos`, or null. */
export function quoteAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 1): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
    if (n.name === 'Blockquote') found = n;
  }
  return found;
}

/** The code block (fenced or indented) that holds `pos`, or null. */
export function codeAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 1): SyntaxNode | null {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock') return n;
  }
  return null;
}

/** A code block's code: no fences, no info string, no indented-code indent. */
export function codeText(state: EditorState, node: SyntaxNode): string {
  const doc = state.doc;
  const first = doc.lineAt(node.from).number;
  const last = doc.lineAt(node.to).number;
  const lines: string[] = [];
  if (node.name === 'FencedCode') {
    const marks = node.getChildren('CodeMark');
    const closed = marks.length >= 2 && doc.lineAt(marks[marks.length - 1].from).number === last && last > first;
    for (let n = first + 1; n <= (closed ? last - 1 : last); n++) lines.push(doc.line(n).text);
  } else {
    for (let n = first; n <= last; n++) lines.push(doc.line(n).text.replace(/^( {1,4}|\t)/, ''));
  }
  return lines.join('\n');
}

/**
 * The text a reader sees between `from` and `to`: quote markers, callout headers
 * and inline Markdown marks removed, links reduced to their text.
 */
export function plainText(state: EditorState, from: number, to: number): string {
  const doc = state.doc;
  const edits: Edit[] = [];
  const drop = (a: number, b: number) => {
    a = Math.max(a, from);
    b = Math.min(b, to);
    if (b > a) edits.push({ from: a, to: b, insert: '' });
  };
  // Replace a whole node only when the range holds all of it.
  const replace = (a: number, b: number, insert: string) => {
    if (a >= from && b <= to) edits.push({ from: a, to: b, insert });
  };
  const quoteStarts = new Set<number>();

  syntaxTree(state).iterate({
    from,
    to,
    enter: (ref) => {
      const node = ref.node;
      switch (node.name) {
        case 'Blockquote':
          quoteStarts.add(doc.lineAt(node.from).number);
          return;
        case 'QuoteMark': {
          const after = doc.sliceString(node.to, node.to + 1);
          drop(node.from, node.to + (after === ' ' || after === '\t' ? 1 : 0));
          return;
        }
        case 'EmphasisMark':
        case 'StrikethroughMark':
        case 'HighlightMark':
          drop(node.from, node.to);
          return;
        case 'InlineCode':
          for (const m of node.getChildren('CodeMark')) drop(m.from, m.to);
          return false;
        case 'Escape':
          drop(node.from, node.from + 1);
          return false;
        case 'WikiLink': {
          const raw = state.sliceDoc(node.from, node.to);
          const embed = raw.startsWith('!');
          replace(node.from, node.to, parseWikiLinkBody(raw.slice(embed ? 3 : 2, -2)).display);
          return false;
        }
        case 'Image': {
          const marks = node.getChildren('LinkMark');
          if (marks.length >= 2) replace(node.from, node.to, state.sliceDoc(marks[0].to, marks[1].from).replace(/\|\d+$/, ''));
          return false;
        }
        case 'Link': {
          const marks = node.getChildren('LinkMark');
          if (!node.getChild('URL') || marks.length < 2) return; // [!note] and other bare brackets stay
          drop(node.from, marks[0].to);
          drop(marks[1].from, node.to);
          return;
        }
      }
      return;
    },
  });

  // Callout headers: "[!note] Title" keeps the title; a header with no title goes with its line.
  for (const n of quoteStarts) {
    const line = doc.line(n);
    const marker = /^(\s*>[ \t]?)+/.exec(line.text);
    const start = line.from + (marker ? marker[0].length : 0);
    const head = CALLOUT_HEAD.exec(line.text.slice(start - line.from));
    if (!head) continue;
    const titleEmpty = start + head[0].length >= line.to;
    if (titleEmpty) drop(line.from, Math.min(line.to + 1, doc.length));
    else drop(start, start + head[0].length);
  }

  edits.sort((a, b) => a.from - b.from || b.to - a.to);
  let out = '';
  let pos = from;
  for (const e of edits) {
    if (e.from < pos) {
      // Overlaps an edit already applied: a drop can extend it, a replacement can't.
      if (!e.insert && e.to > pos) pos = e.to;
      continue;
    }
    out += doc.sliceString(pos, e.from) + e.insert;
    pos = e.to;
  }
  out += doc.sliceString(pos, to);
  return out;
}

/** A quote's text as a reader sees it. */
export function quoteText(state: EditorState, node: SyntaxNode): string {
  const from = state.doc.lineAt(node.from).from;
  return plainText(state, from, node.to).replace(/\n+$/, '');
}

/**
 * Copy filter: when every selected range sits inside a quote, copy what the reader
 * sees instead of the Markdown. Anything else (a whole note, a line-wise copy,
 * a drag) keeps its Markdown.
 */
export function plainCopy(text: string, state: EditorState): string {
  const ranges = state.selection.ranges.filter((r) => !r.empty);
  if (!ranges.length) return text;
  if (ranges.map((r) => state.sliceDoc(r.from, r.to)).join(state.lineBreak) !== text) return text;
  const quotes = ranges.map((r) => {
    const q = quoteAt(state, r.from, 1);
    return q && r.to <= q.to ? q : null;
  });
  if (quotes.some((q) => !q)) return text;
  return ranges
    .map((r) => {
      // A selection from the very start of a quote line should lose that line's markers too.
      const lineFrom = state.doc.lineAt(r.from).from;
      const marker = /^(\s*>[ \t]?)+/.exec(state.sliceDoc(lineFrom, state.doc.lineAt(r.from).to));
      const start = marker && r.from < lineFrom + marker[0].length ? lineFrom : r.from;
      return plainText(state, start, r.to);
    })
    .join(state.lineBreak);
}
