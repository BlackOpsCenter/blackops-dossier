/** Read-only rendering: inline Markdown for table cells, and whole notes for embeds and hover cards. */
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { GFM, parser as commonmark } from '@lezer/markdown';
import { parseWikiLinkBody } from '../core/wikilinks';
import { Frontmatter, Hashtag, Highlight, WikiLink } from './syntax';
import { highlightStyle } from './highlight';
import { livePreview, previewContext, webHost, type LinkHandlers, type PreviewContext } from './livePreview';

const parser = commonmark.configure([GFM, WikiLink, Highlight, Hashtag]);

const MARKS = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'CodeMark', 'LinkMark', 'WikiLinkMark', 'LinkTitle']);
const WRAP: Record<string, [tag: string, cls: string]> = {
  Emphasis: ['em', 'cm-em'],
  StrongEmphasis: ['strong', 'cm-strong'],
  Strikethrough: ['s', 'cm-strikethrough'],
  Highlight: ['mark', 'cm-highlight'],
  InlineCode: ['code', 'cm-inline-code'],
};

/** Inline Markdown as DOM. Text only ever goes in through text nodes, so note content can't add markup. */
export function renderInline(text: string, ctx: PreviewContext): DocumentFragment {
  const out = document.createDocumentFragment();
  const tree = parser.parse(text);
  const block = tree.topNode.firstChild;
  // Anything but a plain paragraph (a cell that is just "-", say) is shown as written.
  if (!block || block.name !== 'Paragraph' || block.nextSibling) {
    out.append(text);
    return out;
  }
  walk(block, out);
  return out;

  function walk(node: SyntaxNode, into: Node) {
    let pos = node.from;
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.from > pos) into.appendChild(document.createTextNode(text.slice(pos, c.from)));
      pos = c.to;
      if (MARKS.has(c.name)) continue;
      const wrap = WRAP[c.name];
      if (wrap) {
        const el = document.createElement(wrap[0]);
        el.className = wrap[1];
        walk(c, el);
        into.appendChild(el);
      } else if (c.name === 'WikiLink') {
        const embed = text[c.from] === '!';
        const link = parseWikiLinkBody(text.slice(c.from + (embed ? 3 : 2), c.to - 2));
        const a = document.createElement('span');
        a.className = 'cm-hmd-internal-link vl-wikilink' + (ctx.isMissing(link.target) ? ' is-unresolved' : '');
        a.dataset.target = link.target;
        if (link.subpath) a.dataset.subpath = link.subpath;
        a.setAttribute('role', 'link');
        a.textContent = link.display;
        into.appendChild(a);
      } else if (c.name === 'Link') {
        const url = c.getChild('URL');
        const marks = c.getChildren('LinkMark');
        const a = document.createElement('span');
        a.className = 'cm-link external-link';
        if (url) a.dataset.href = text.slice(url.from, url.to);
        a.setAttribute('role', 'link');
        a.textContent = marks.length > 1 ? text.slice(marks[0].to, marks[1].from) : text.slice(c.from, c.to);
        into.appendChild(a);
      } else if (c.name === 'URL') {
        const a = document.createElement('span');
        a.className = 'cm-url external-link';
        a.dataset.href = text.slice(c.from, c.to);
        a.textContent = text.slice(c.from, c.to);
        into.appendChild(a);
      } else if (c.name === 'Hashtag') {
        const t = document.createElement('span');
        t.className = 'cm-hashtag';
        t.textContent = text.slice(c.from, c.to);
        into.appendChild(t);
      } else if (c.name === 'Escape') {
        into.appendChild(document.createTextNode(text.slice(c.from + 1, c.to)));
      } else {
        into.appendChild(document.createTextNode(text.slice(c.from, c.to)));
      }
    }
    if (node.to > pos) into.appendChild(document.createTextNode(text.slice(pos, node.to)));
  }
}

/** The part of a note a `#Heading` or `#^block` link points at, or the whole note without its frontmatter. */
export function noteSection(text: string, subpath?: string): string {
  const body = text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n(---|\.\.\.)[ \t]*(\r?\n|$)/, '').replace(/^\s*\n/, '');
  if (!subpath) return body;
  const lines = body.split(/\r?\n/);
  if (subpath.startsWith('^')) {
    const hit = lines.find((l) => l.trimEnd().endsWith(subpath));
    return hit ? hit.slice(0, hit.lastIndexOf(subpath)).trimEnd() : body;
  }
  const want = subpath.split('#').pop()!.trim().toLowerCase();
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s+/, '').trim().toLowerCase() === want);
  if (start < 0) return body;
  const level = /^#+/.exec(lines[start])![0].length;
  let end = start + 1;
  while (end < lines.length && !(/^#{1,6}\s/.test(lines[end]) && /^#+/.exec(lines[end])![0].length <= level)) end++;
  return lines.slice(start, end).join('\n').trimEnd();
}

/** A note drawn with the same Live Preview, but nothing in it can be edited. */
export function renderNote(text: string, ctx: PreviewContext, handlers: LinkHandlers): EditorView {
  return new EditorView({
    state: EditorState.create({
      doc: text,
      extensions: [
        webHost.of(true),
        previewContext.of(ctx),
        markdown({ base: markdownLanguage, extensions: [Frontmatter, WikiLink, Highlight, Hashtag], addKeymap: false }),
        syntaxHighlighting(highlightStyle),
        livePreview(handlers, () => ({ addDoneDate: false })),
        EditorView.lineWrapping,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
      ],
    }),
  });
}
