/**
 * Reads a note's properties the way YAML does, for showing them: folded and literal blocks (`>-`, `|`),
 * quotes and plain text over several lines, and lists. Only top-level keys, and never a guess: a value
 * with a structure of its own comes back as its own lines.
 */
export interface Property {
  key: string;
  /** `source` is a nested value, shown as it's written. */
  kind: 'text' | 'list' | 'source';
  /** What a text says, or a nested value's lines without their shared indent. */
  text: string;
  values: string[];
  /** Its lines in the YAML, first and last. */
  from: number;
  to: number;
}

const KEY = /^(?:"([^"]+)"|'([^']+)'|([^\s#\-"'[\]{}&*!|>%@`,?].*?|[-?][^\s].*?))[ \t]*:(?=[ \t]|$)[ \t]*(.*)$/;
const BLOCK = /^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?[ \t]*(?:[ \t]#.*)?$/;
const EMPTY = /^[ \t]*(?:#.*)?$/;
const indentOf = (line: string) => /^ */.exec(line)![0].length;

export function readProperties(yaml: string): Property[] {
  const lines = yaml.split(/\r?\n/);
  const out: Property[] = [];
  for (let i = 0; i < lines.length; ) {
    const m = KEY.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    const rest = m[4].trimEnd();
    let last = i;
    if (/^["'[{]/.test(rest) && !closedAt(rest)) {
      // A quote or bracket runs on until it's closed, however its lines are indented.
      let whole = rest;
      for (let j = i + 1; j < lines.length && last === i; j++) {
        whole += '\n' + lines[j];
        if (closedAt(whole)) last = j;
      }
    }
    if (last === i) {
      const block = BLOCK.test(rest);
      for (let j = i + 1; j < lines.length; j++) {
        if (/^[ \t]+\S/.test(lines[j]) || (EMPTY.test(rest) && /^-(\s|$)/.test(lines[j]))) last = j;
        else if (lines[j].trim() !== '' && (block || !lines[j].startsWith('#'))) break;
      }
    }
    out.push({ key: m[1] ?? m[2] ?? m[3], from: i, to: last, ...readValue([rest, ...lines.slice(i + 1, last + 1)]) });
    i = last + 1;
  }
  return out;
}

type Value = Pick<Property, 'kind' | 'text' | 'values'>;
const asText = (text: string): Value => ({ kind: 'text', text, values: text ? [text] : [] });
/** A value as it's written, for whatever has parts of its own. */
function asSource(lines: string[]): Value {
  const kept = lines.filter((l, i) => i > 0 || l.trim() !== '');
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  // The first line may stand behind the key, where it has no indent to share.
  const shared = Math.min(...kept.slice(lines[0].trim() === '' ? 0 : 1).filter((l) => l.trim()).map(indentOf));
  const text = kept.map((l, i) => (i === 0 && lines[0].trim() !== '' ? l : l.slice(Number.isFinite(shared) ? shared : 0))).join('\n');
  return { kind: 'source', text, values: text ? [text] : [] };
}

/** `lines[0]` is what stands behind the key or the dash, the others are whole lines. `indent` is the key's or the dash's own. */
function readValue(lines: string[], indent = 0): Value {
  const first = lines[0];
  const more = lines.slice(1);
  const block = BLOCK.exec(first);
  if (block) {
    const given = block[3] ?? block[4];
    return asText(readBlock(more, block[1] === '>', given ? indent + Number(given) : 0));
  }
  const whole = lines.join('\n');
  if (/^["']/.test(first)) {
    const end = closedAt(whole);
    return end && EMPTY.test(whole.slice(end)) ? asText(readQuoted(whole.slice(0, end))) : asSource(lines);
  }
  if (first.startsWith('[')) return readFlowList(whole) ?? asSource(lines);
  if (/^[{&*!]/.test(first)) return asSource(lines);
  if (!EMPTY.test(first)) return more.some((l) => /^\s*-\s|:(\s|$)/.test(withoutComment(l))) ? asSource(lines) : asText(readPlain(lines));
  const start = more.find((l) => !EMPTY.test(l));
  if (start === undefined) return asText('');
  if (/^\s*-(\s|$)/.test(start)) return readList(more, indentOf(start)) ?? asSource(['', ...more]);
  return more.some((l) => KEY.test(l.trimStart())) || /^\s*["'[{&*!|>]/.test(start) ? asSource(['', ...more]) : asText(readPlain(more));
}

/** The items of a list, or null when one of them isn't plain text. */
function readList(lines: string[], indent: number): Value | null {
  const items: string[][] = [];
  for (const line of lines) {
    const dash = indentOf(line) === indent && /^ *-(?:[ \t]+(.*))?$/.exec(line);
    if (dash) items.push([(dash[1] ?? '').trimEnd()]);
    else if (items.length) items[items.length - 1].push(line);
    else if (!EMPTY.test(line)) return null;
  }
  const values: string[] = [];
  for (const item of items) {
    if (KEY.test(item[0]) || /^-(\s|$)/.test(item[0])) return null;
    const v = readValue(item, indent);
    if (v.kind !== 'text') return null;
    if (v.text) values.push(v.text);
  }
  return { kind: 'list', text: '', values };
}

/** The items of `[a, "b, c"]`, or null when it's not closed or an item isn't plain text. */
function readFlowList(whole: string): Value | null {
  const end = closedAt(whole);
  if (!end || !EMPTY.test(whole.slice(end))) return null;
  const inner = whole.slice(1, end - 1);
  const values: string[] = [];
  let from = 0;
  while (from <= inner.length) {
    const lead = /^(?:\s|#[^\n]*(?:\n|$))*/.exec(inner.slice(from))![0].length;
    const at = from + lead;
    let to: number;
    if (/["']/.test(inner[at] ?? '')) {
      const closed = closedAt(inner.slice(at));
      const comma = inner.indexOf(',', at + closed);
      to = comma < 0 ? inner.length : comma;
      if (inner.slice(at + closed, to).trim()) return null;
      values.push(readQuoted(inner.slice(at, at + closed)));
    } else {
      const comma = inner.indexOf(',', at);
      to = comma < 0 ? inner.length : comma;
      const item = readPlain(inner.slice(at, to).split('\n'));
      // Obsidian writes a bare link as `[[Note]]`, which YAML reads as a list in a list.
      if (/^[[{&*!]|[\]}]$|:(\s|$)/.test(item)) return null;
      if (item) values.push(item);
    }
    from = to + 1;
  }
  return { kind: 'list', text: '', values };
}

/** Where the quote or bracket that `s` starts with is closed, just past it, or 0. */
function closedAt(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    // Inside brackets a quote only counts where a value starts: the one in `it's` doesn't.
    if ((c === '"' || c === "'") && (i === 0 || /[[{,:\s]/.test(s[i - 1]))) {
      let j = i + 1;
      for (; j < s.length; j++) {
        if (c === '"' && s[j] === '\\') j++;
        else if (s[j] === c) {
          if (c === "'" && s[j + 1] === "'") j++;
          else break;
        }
      }
      if (j >= s.length) return 0;
      if (depth === 0) return j + 1;
      i = j;
    } else if (c === '#' && /\s/.test(s[i - 1] ?? '')) {
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
    } else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      if (--depth === 0) return i + 1;
    }
  }
  return 0;
}

/** `|` keeps every line break. `>` turns single ones into spaces, except around indented lines. */
function readBlock(lines: string[], fold: boolean, given: number): string {
  const indent = given || indentOf(lines.find((l) => l.trim() !== '') ?? '');
  let out = '';
  let blank = 0;
  let started = false;
  let deeper = false;
  for (const line of lines) {
    const text = line.slice(Math.min(indent, indentOf(line)));
    if (text === '') {
      blank++;
      continue;
    }
    const indented = /^\s/.test(text);
    if (!started) out += '\n'.repeat(blank);
    else if (!fold || indented || deeper) out += '\n'.repeat(blank + 1);
    else out += blank ? '\n'.repeat(blank) : ' ';
    out += text;
    started = true;
    deeper = indented;
    blank = 0;
  }
  return out;
}

/** Line breaks inside a quote or plain text: one is a space, and each empty line is a break. */
const folded = (s: string) => s.replace(/[ \t]*\n(?:[ \t]*\n)*[ \t]*/g, (gap) => '\n'.repeat(gap.split('\n').length - 2) || ' ');
const withoutComment = (line: string) => line.replace(/(^|\s)#.*$/, '');
const readPlain = (lines: string[]) => folded(lines.map((l) => withoutComment(l).trim()).join('\n').trim());

const ESCAPES: Record<string, string> = { '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };
function readQuoted(quoted: string): string {
  const inner = quoted.slice(1, -1);
  if (quoted[0] === "'") return folded(inner).replace(/''/g, "'");
  // A backslash at the end of a line joins it to the next. Escapes are read last, so an escaped break stays one.
  return inner.split(/(\\(?:\n\s*|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[^]))/).map((part, i) => {
    if (i % 2 === 0) return folded(part);
    const c = part[1];
    if (c === '\n') return '';
    if (part.length > 2) return String.fromCodePoint(Math.min(parseInt(part.slice(2), 16), 0x10ffff));
    return ESCAPES[c] ?? c;
  }).join('');
}
