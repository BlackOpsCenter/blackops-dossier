/**
 * Minimal frontmatter reader. Dossier needs a note's `title`, `aliases` and
 * `tags` (Obsidian and the BlackOps brain format both use them), plus a few
 * scalar or list keys for the Projects panel, so this reads keys from a YAML
 * block without pulling in a YAML library.
 */

export interface Frontmatter {
  /** Offset just past the closing `---` line, or 0 when the note has none. */
  end: number;
  title?: string;
  aliases: string[];
  tags: string[];
}

const FENCE = /^---[ \t]*\r?\n/;

export function splitFrontmatter(text: string): { yaml: string; end: number } | null {
  if (!FENCE.test(text)) return null;
  const firstLineEnd = text.indexOf('\n') + 1;
  const re = /^(?:---|\.\.\.)[ \t]*$/gm;
  re.lastIndex = firstLineEnd;
  const close = re.exec(text);
  if (!close) return null;
  let end = close.index + close[0].length;
  if (text[end] === '\r') end++;
  if (text[end] === '\n') end++;
  return { yaml: text.slice(firstLineEnd, close.index), end };
}

export function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) {
    const inner = v.slice(1, -1);
    return v[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  // Strip a trailing comment (` # ...`) on an unquoted scalar.
  return v.replace(/\s+#.*$/, '');
}

function parseInlineList(value: string): string[] {
  const inner = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!inner.trim()) return [];
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (const ch of inner) {
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map(unquote).filter(Boolean);
}

/** Read a key that may hold a scalar, an inline list or a block list. */
function readList(lines: string[], key: RegExp): string[] | undefined {
  for (let i = 0; i < lines.length; i++) {
    const m = key.exec(lines[i]);
    if (!m) continue;
    const rest = lines[i].slice(m[0].length).trim();
    if (rest.startsWith('[')) return parseInlineList(rest);
    if (rest) return [unquote(rest)].filter(Boolean);
    const items: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^\s*-\s+(.*)$/.exec(lines[j]);
      if (item) {
        const v = unquote(item[1]);
        if (v) items.push(v);
      } else if (/^\s*$/.test(lines[j])) {
        continue;
      } else {
        break;
      }
    }
    return items;
  }
  return undefined;
}

export function parseFrontmatter(text: string): Frontmatter {
  const split = splitFrontmatter(text);
  if (!split) return { end: 0, aliases: [], tags: [] };
  const lines = split.yaml.split(/\r?\n/);
  let title: string | undefined;
  for (const line of lines) {
    const m = /^title:\s*(.*)$/.exec(line);
    if (m) {
      const v = unquote(m[1]);
      if (v) title = v;
      break;
    }
  }
  const aliases = readList(lines, /^aliases:/) ?? readList(lines, /^alias:/) ?? [];
  const tags = (readList(lines, /^tags:/) ?? []).map((t) => t.replace(/^#/, ''));
  return { end: split.end, title, aliases, tags };
}

/**
 * Read top-level keys that may hold a scalar, an inline list or a block list.
 * Every key comes back as a list of strings; a missing key is left out.
 */
export function readFields(text: string, keys: readonly string[]): Record<string, string[]> {
  const split = splitFrontmatter(text);
  const out: Record<string, string[]> = {};
  if (!split) return out;
  const lines = split.yaml.split(/\r?\n/);
  for (const key of keys) {
    const list = readList(lines, new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':'));
    if (list !== undefined) out[key] = list;
  }
  return out;
}

/** A YAML scalar as Dossier writes it: plain where that's safe, double-quoted otherwise. */
export function yamlScalar(value: string): string {
  const v = value.trim();
  const plain =
    v !== '' &&
    !/^[-?:,\[\]{}#&*!|>'"%@`]/.test(v) &&
    !/:(\s|$)/.test(v) &&
    !/\s#/.test(v) &&
    !/^(true|false|yes|no|on|off|null|~)$/i.test(v) &&
    !/^[-+]?(\d[\d_]*(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(v);
  return plain ? v : '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export interface FieldEdit {
  /** Replace text[start, end) with `insert`. */
  start: number;
  end: number;
  insert: string;
}

/**
 * The edit that sets a top-level frontmatter key, keeping every other line as
 * it is. `values` empty removes the key. One value is written as a scalar
 * unless `list` is set or the key already holds a list; more are a block list.
 * A note with no frontmatter gets a block at the top.
 */
export function setFieldEdit(text: string, key: string, values: string[], opts: { list?: boolean } = {}): FieldEdit {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const clean = values.map((v) => v.trim()).filter(Boolean);
  const split = splitFrontmatter(text);
  const render = (asList: boolean) => {
    if (!clean.length) return [];
    if (!asList && clean.length === 1) return [`${key}: ${yamlScalar(clean[0])}`];
    return [`${key}:`, ...clean.map((v) => `  - ${yamlScalar(v)}`)];
  };

  if (!split) {
    const lines = render(!!opts.list);
    if (!lines.length) return { start: 0, end: 0, insert: '' };
    return { start: 0, end: 0, insert: ['---', ...lines, '---', ''].join(nl) };
  }

  const firstLineEnd = text.indexOf('\n') + 1;
  const yamlStart = firstLineEnd;
  const lines = split.yaml.split(/\r?\n/);
  // The yaml block ends with the newline before the closing fence; split leaves a trailing ''.
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const keyRe = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':(.*)$');
  const at = lines.findIndex((l) => keyRe.test(l));

  let out: string[];
  if (at === -1) {
    out = [...lines, ...render(!!opts.list)];
  } else {
    const rest = keyRe.exec(lines[at])![1].trim();
    let last = at;
    let wasList = rest.startsWith('[');
    if (!rest) {
      // A block list or nested value: every following item, indented or blank line.
      for (let j = at + 1; j < lines.length; j++) {
        if (/^\s*-\s/.test(lines[j]) || /^\s*-$/.test(lines[j])) {
          wasList = true;
          last = j;
        } else if (/^\s+\S/.test(lines[j])) {
          last = j;
        } else if (/^\s*$/.test(lines[j])) {
          continue;
        } else {
          break;
        }
      }
    }
    out = [...lines.slice(0, at), ...render(!!opts.list || wasList), ...lines.slice(last + 1)];
  }
  const yaml = out.length ? out.join(nl) + nl : '';
  return { start: yamlStart, end: yamlStart + split.yaml.length, insert: yaml };
}

/** `text` with the key set (see setFieldEdit). */
export function setField(text: string, key: string, values: string[], opts: { list?: boolean } = {}): string {
  const e = setFieldEdit(text, key, values, opts);
  return text.slice(0, e.start) + e.insert + text.slice(e.end);
}
