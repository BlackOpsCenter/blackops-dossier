import { HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

/** Lezer tags to the class names Obsidian themes style. */
export const highlightStyle = HighlightStyle.define([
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
