/** Lezer Markdown extensions for Obsidian syntax: frontmatter, [[wiki links]], ==highlights== and #tags. */
import type { MarkdownConfig, BlockContext, Line, InlineContext } from '@lezer/markdown';

export const Frontmatter: MarkdownConfig = {
  defineNodes: [{ name: 'Frontmatter', block: true }, { name: 'FrontmatterMark' }],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx: BlockContext, line: Line) {
        if (cx.lineStart !== 0 || !/^---[ \t]*$/.test(line.text)) return false;
        const start = cx.lineStart;
        const marks = [cx.elt('FrontmatterMark', start, start + line.text.length)];
        while (cx.nextLine()) {
          if (/^(---|\.\.\.)[ \t]*$/.test(line.text)) {
            marks.push(cx.elt('FrontmatterMark', cx.lineStart, cx.lineStart + line.text.length));
            const end = cx.lineStart + line.text.length;
            cx.nextLine();
            cx.addElement(cx.elt('Frontmatter', start, end, marks));
            return true;
          }
        }
        // No closing fence: not frontmatter. Lezer can't rewind, so mark it anyway as a plain block.
        cx.addElement(cx.elt('Frontmatter', start, cx.prevLineEnd(), marks));
        return true;
      },
    },
  ],
};

export const WikiLink: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiLinkMark'],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx: InlineContext, next: number, pos: number) {
        const embed = next === 33; /* ! */
        const open = embed ? pos + 1 : pos;
        if ((embed && cx.char(open) !== 91) || (!embed && next !== 91) || cx.char(open + 1) !== 91) return -1;
        for (let i = open + 2; i < cx.end - 1; i++) {
          const c = cx.char(i);
          if (c === 10 || c === 91) return -1;
          if (c === 93 && cx.char(i + 1) === 93) {
            if (i === open + 2) return -1;
            return cx.addElement(
              cx.elt('WikiLink', pos, i + 2, [cx.elt('WikiLinkMark', pos, open + 2), cx.elt('WikiLinkMark', i, i + 2)]),
            );
          }
        }
        return -1;
      },
    },
  ],
};

export const Highlight: MarkdownConfig = {
  defineNodes: ['Highlight', 'HighlightMark'],
  parseInline: [
    {
      name: 'Highlight',
      before: 'Emphasis',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61 || cx.char(pos + 2) === 32) return -1;
        for (let i = pos + 3; i < cx.end - 1; i++) {
          const c = cx.char(i);
          if (c === 10) return -1;
          if (c === 61 && cx.char(i + 1) === 61 && cx.char(i - 1) !== 32) {
            return cx.addElement(
              cx.elt('Highlight', pos, i + 2, [cx.elt('HighlightMark', pos, pos + 2), cx.elt('HighlightMark', i, i + 2)]),
            );
          }
        }
        return -1;
      },
    },
  ],
};

const TAG_CHAR = /[\p{L}\p{N}_\-/]/u;
export const Hashtag: MarkdownConfig = {
  defineNodes: ['Hashtag'],
  parseInline: [
    {
      name: 'Hashtag',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== 35) return -1;
        const prev = pos > cx.offset ? cx.char(pos - 1) : 32;
        if (prev !== 32 && prev !== 9 && prev !== 10 && prev !== 40) return -1;
        let end = pos + 1;
        let hasLetter = false;
        while (end < cx.end) {
          const ch = cx.slice(end, end + 1);
          if (!TAG_CHAR.test(ch)) break;
          if (/[^\d_\-/]/.test(ch)) hasLetter = true;
          end++;
        }
        if (end === pos + 1 || !hasLetter) return -1;
        return cx.addElement(cx.elt('Hashtag', pos, end));
      },
    },
  ],
};
