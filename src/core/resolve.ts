/**
 * Note index and link resolution. Kept free of the VS Code API so it can be
 * unit tested and reused (language server, CLI) later.
 *
 * A link target matches, case-insensitively and in this order:
 *   1. a note's frontmatter `title`
 *   2. one of its `aliases`
 *   3. its file name without `.md`, or a path ending in the target
 * When several notes match at the same level, the one closest to the linking
 * note in the folder tree wins and the result is flagged ambiguous.
 */

export interface NoteEntry {
  /** Workspace-relative path with forward slashes, e.g. `sections/decisions/vendor-pricing.md`. */
  path: string;
  title?: string;
  aliases: string[];
  /** A short plain-text excerpt for hover previews. */
  excerpt?: string;
}

export type MatchKind = 'title' | 'alias' | 'file' | 'path';
export interface Resolution {
  note: NoteEntry;
  matchedBy: MatchKind;
  ambiguous: boolean;
  candidates: NoteEntry[];
}

export function normalizeName(s: string): string {
  return s.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function basename(path: string): string {
  const file = path.slice(path.lastIndexOf('/') + 1);
  return file.replace(/\.(md|markdown)$/i, '');
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Number of folder steps between two folders. */
export function folderDistance(a: string, b: string): number {
  const pa = a ? a.split('/') : [];
  const pb = b ? b.split('/') : [];
  let i = 0;
  while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
  return pa.length - i + (pb.length - i);
}

export class NoteIndex {
  private notes = new Map<string, NoteEntry>();
  private byTitle = new Map<string, Set<string>>();
  private byAlias = new Map<string, Set<string>>();
  private byFile = new Map<string, Set<string>>();

  get size(): number {
    return this.notes.size;
  }

  all(): NoteEntry[] {
    return [...this.notes.values()];
  }

  get(path: string): NoteEntry | undefined {
    return this.notes.get(path);
  }

  upsert(entry: NoteEntry): void {
    this.remove(entry.path);
    this.notes.set(entry.path, entry);
    if (entry.title) add(this.byTitle, normalizeName(entry.title), entry.path);
    for (const a of entry.aliases) add(this.byAlias, normalizeName(a), entry.path);
    add(this.byFile, normalizeName(basename(entry.path)), entry.path);
  }

  remove(path: string): void {
    const old = this.notes.get(path);
    if (!old) return;
    this.notes.delete(path);
    if (old.title) del(this.byTitle, normalizeName(old.title), path);
    for (const a of old.aliases) del(this.byAlias, normalizeName(a), path);
    del(this.byFile, normalizeName(basename(path)), path);
  }

  resolve(target: string, fromPath?: string): Resolution | null {
    const t = target.replace(/\\/g, '/').trim();
    if (!t) return null;
    const key = normalizeName(t.replace(/\.(md|markdown)$/i, ''));
    const fromDir = fromPath ? dirname(fromPath) : '';

    const levels: [MatchKind, string[]][] = [
      ['title', [...(this.byTitle.get(key) ?? [])]],
      ['alias', [...(this.byAlias.get(key) ?? [])]],
    ];
    if (t.includes('/')) {
      const suffix = key.replace(/^\.?\//, '');
      const norm = (p: string) => normalizeName(p.replace(/\.(md|markdown)$/i, ''));
      levels.push(['path', this.all().map((n) => n.path).filter((p) => norm(p) === suffix || norm(p).endsWith('/' + suffix))]);
    } else {
      levels.push(['file', [...(this.byFile.get(key) ?? [])]]);
    }

    for (const [kind, paths] of levels) {
      if (!paths.length) continue;
      const sorted = paths
        .map((p) => this.notes.get(p)!)
        .sort((a, b) => folderDistance(fromDir, dirname(a.path)) - folderDistance(fromDir, dirname(b.path)) || a.path.localeCompare(b.path));
      return { note: sorted[0], matchedBy: kind, ambiguous: sorted.length > 1, candidates: sorted };
    }
    return null;
  }

  /** Names to offer when typing `[[`: titles, aliases, and file names with no title. */
  completionNames(): { label: string; path: string; detail: string; kind: MatchKind }[] {
    const out: { label: string; path: string; detail: string; kind: MatchKind }[] = [];
    for (const n of this.notes.values()) {
      if (n.title) out.push({ label: n.title, path: n.path, detail: n.path, kind: 'title' });
      else out.push({ label: basename(n.path), path: n.path, detail: n.path, kind: 'file' });
      for (const a of n.aliases) out.push({ label: a, path: n.path, detail: `alias of ${n.title ?? basename(n.path)}`, kind: 'alias' });
    }
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }
}

function add(map: Map<string, Set<string>>, key: string, path: string): void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(path);
}

function del(map: Map<string, Set<string>>, key: string, path: string): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(path);
  if (!set.size) map.delete(key);
}

/** File name for a new note made from a missing link: lowercase words joined by hyphens. */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'untitled';
}

export function makeExcerpt(text: string, bodyStart: number, max = 280): string {
  const body = text
    .slice(bodyStart)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]|\[\[|\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return body.length > max ? body.slice(0, max - 1).trimEnd() + '…' : body;
}
