/** Parsing for Obsidian-style `[[wiki links]]` and `![[embeds]]`. */

export interface WikiLink {
  /** Offset of the first `[` (or the `!` of an embed). */
  from: number;
  /** Offset just past the closing `]]`. */
  to: number;
  embed: boolean;
  /** The note part: `Note` in `[[Note#Heading|Label]]`. May be empty for `[[#Heading]]`. */
  target: string;
  /** `Heading` or `^block-id`, without the `#`. */
  subpath?: string;
  /** Text after `|`. */
  alias?: string;
  /** What to show: the alias, else the target (plus subpath when there is no target). */
  display: string;
}

const LINK_RE = /(!?)\[\[([^\[\]\n]+?)\]\]/g;

export function parseWikiLinkBody(body: string): Pick<WikiLink, 'target' | 'subpath' | 'alias' | 'display'> {
  let rest = body;
  let alias: string | undefined;
  const pipe = rest.indexOf('|');
  if (pipe >= 0) {
    alias = rest.slice(pipe + 1).trim();
    rest = rest.slice(0, pipe);
  }
  let subpath: string | undefined;
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    subpath = rest.slice(hash + 1).trim();
    rest = rest.slice(0, hash);
  }
  const target = rest.trim();
  const display = alias || (target ? (subpath ? `${target} > ${subpath}` : target) : subpath ?? '');
  return { target, subpath: subpath || undefined, alias: alias || undefined, display };
}

/** Find every wiki link in `text`, skipping fenced code and inline code. */
export function findWikiLinks(text: string, offset = 0): WikiLink[] {
  const out: WikiLink[] = [];
  const masked = maskCode(text);
  LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LINK_RE.exec(masked))) {
    const body = text.slice(m.index + m[1].length + 2, m.index + m[0].length - 2);
    const parsed = parseWikiLinkBody(body);
    if (!parsed.target && !parsed.subpath) continue;
    out.push({ from: offset + m.index, to: offset + m.index + m[0].length, embed: m[1] === '!', ...parsed });
  }
  return out;
}

/** Replace the contents of code spans and fenced blocks with spaces so link regexes skip them. */
export function maskCode(text: string): string {
  let out = text.replace(/^([ \t]*)(```|~~~)[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm, (s) => s.replace(/[^\n]/g, ' '));
  out = out.replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g, (s) => s.replace(/[^\n]/g, ' '));
  return out;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i;
export function isImageTarget(target: string): boolean {
  return IMAGE_EXT.test(target);
}
