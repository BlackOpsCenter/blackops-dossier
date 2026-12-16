import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { Frontmatter, WikiLink, Highlight, Hashtag } from '../src/webview/syntax';
import { codeAt, codeText, plainCopy, quoteAt, quoteText } from '../src/webview/plainText';
import { copyTextAt } from '../src/webview/livePreview';

function state(doc: string, selection?: EditorSelection) {
  const s = EditorState.create({
    doc,
    selection,
    extensions: [EditorState.allowMultipleSelections.of(true), markdown({ base: markdownLanguage, extensions: [Frontmatter, WikiLink, Highlight, Hashtag] })],
  });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

/** Copy what CodeMirror would put on the clipboard for the selection, then run the filter. */
function copy(s: EditorState) {
  const raw = s.selection.ranges.filter((r) => !r.empty).map((r) => s.sliceDoc(r.from, r.to)).join(s.lineBreak);
  return plainCopy(raw, s);
}

const QUOTE = ['Intro', '', '> First line of the **quote**', '> with a [link](https://example.com) and [[Jane Doe|Jane]].', '> > A nested ==reply== with `code`', '', 'After'].join('\n');

describe('quote text', () => {
  it('drops markers and inline Markdown, and keeps the words', () => {
    const s = state(QUOTE);
    const q = quoteAt(s, QUOTE.indexOf('> First'))!;
    expect(quoteText(s, q)).toBe('First line of the quote\nwith a link and Jane.\nA nested reply with code');
  });

  it('keeps a callout title and drops its [!type] header', () => {
    const doc = '> [!warning] Mind the gap\n> Step **carefully**.';
    const s = state(doc);
    expect(quoteText(s, quoteAt(s, 0)!)).toBe('Mind the gap\nStep carefully.');
    const bare = '> [!note]\n> Just the body.';
    const b = state(bare);
    expect(quoteText(b, quoteAt(b, 0)!)).toBe('Just the body.');
  });

  it('keeps escaped characters without the backslash', () => {
    const doc = '> 2 \\* 3 is not a list';
    const s = state(doc);
    expect(quoteText(s, quoteAt(s, 0)!)).toBe('2 * 3 is not a list');
  });
});

describe('copying a selection', () => {
  it('copies the text of a selection inside a quote, not its Markdown', () => {
    const from = QUOTE.indexOf('> First');
    const to = QUOTE.indexOf(' with `code`');
    const s = state(QUOTE, EditorSelection.single(from, to));
    expect(copy(s)).toBe('First line of the quote\nwith a link and Jane.\nA nested reply');
  });

  it('copies part of one quoted line as plain text', () => {
    const from = QUOTE.indexOf('line of');
    const s = state(QUOTE, EditorSelection.single(from, from + 'line of the **quote**'.length));
    expect(copy(s)).toBe('line of the quote');
  });

  it('leaves Markdown alone when the selection runs outside the quote', () => {
    const s = state(QUOTE, EditorSelection.single(0, QUOTE.length));
    expect(copy(s)).toBe(QUOTE);
  });

  it('leaves Markdown alone outside quotes', () => {
    const doc = 'Some **bold** text';
    const s = state(doc, EditorSelection.single(0, doc.length));
    expect(copy(s)).toBe(doc);
  });

  it('handles several selections inside quotes', () => {
    const doc = '> one **a**\n\ntext\n\n> two _b_';
    const s = state(doc, EditorSelection.create([EditorSelection.range(0, 11), EditorSelection.range(19, doc.length)]));
    expect(copy(s)).toBe('one a\ntwo b');
  });
});

describe('code text', () => {
  it('copies fenced code without its fences or language', () => {
    const doc = 'x\n\n```ts\nconst a = 1;\n\nconsole.log(a);\n```\n\ny';
    const s = state(doc);
    expect(codeText(s, codeAt(s, doc.indexOf('```'))!)).toBe('const a = 1;\n\nconsole.log(a);');
  });

  it('copies an unclosed fence to the end of the note', () => {
    const doc = '```\nline one\nline two';
    const s = state(doc);
    expect(codeText(s, codeAt(s, 0)!)).toBe('line one\nline two');
  });

  it('copies indented code without its indent', () => {
    const doc = 'para\n\n    if (x) {\n        y();\n    }\n';
    const s = state(doc);
    expect(codeText(s, codeAt(s, doc.indexOf('if ('))!)).toBe('if (x) {\n    y();\n}');
  });

  it('finds the block for a button on its first line', () => {
    const doc = '> quoted\n\n```\ncode\n```';
    const s = state(doc);
    expect(copyTextAt(s, 0, 'quote')).toBe('quoted');
    expect(copyTextAt(s, doc.indexOf('```'), 'code')).toBe('code');
    const ind = state('para\n\n    indented();\n');
    expect(copyTextAt(ind, 6, 'code')).toBe('indented();');
  });
});
