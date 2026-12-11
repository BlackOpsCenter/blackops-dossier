/**
 * The Brain Graph: a brain's notes as nodes, its `[[wiki links]]` as lines, and a
 * hub for each tag that two or more notes share. Past MAX_DETAIL_NOTES the graph
 * shows one node per tag cluster instead, so a huge vault still draws.
 *
 * Pure, so it is shared by the extension host and the tests. Mirrors the graph
 * BlackOps Center draws for a brain on its Graph tab.
 */

export const MAX_DETAIL_NOTES = 2000;
export const MIN_TAG_HUB_NOTES = 2;

export type GraphNodeKind = 'note' | 'tag' | 'cluster' | 'agent';

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  degree: number;
  size: number;
  /** Workspace-relative path of the note, for notes. */
  noteId?: string;
  group?: string | null;
  excerpt?: string;
}

export interface GraphLink {
  source: string;
  target: string;
  kind: 'wikilink' | 'tag' | 'cluster';
  weight: number;
}

export interface Graph {
  nodes: GraphNode[];
  links: GraphLink[];
  clustered: boolean;
  noteCount: number;
}

export interface GraphNoteInput {
  path: string;
  title?: string;
  tags: string[];
  /** Raw link targets, `Note` in `[[Note#Heading|Label]]`. */
  links: string[];
  excerpt?: string;
}

/** Resolve a link target written in `fromPath` to a note path, or null. */
export type ResolveLink = (target: string, fromPath: string) => string | null;

/**
 * Whether a brain-relative path is a note for the graph: not TASKS.md, INDEX.md,
 * AGENTS.md and the like, not a daily note, not a generated index under `index/`.
 */
export function isGraphNote(rel: string, hasConfig: boolean): boolean {
  if (!/\.(md|markdown)$/i.test(rel)) return false;
  if (/(^|\/)(TASKS|INDEX|AGENTS|CLAUDE|README|CHANGELOG)\.md$/i.test(rel)) return false;
  if (/(^|\/)daily\//.test(rel) || /(^|\/)index\//.test(rel)) return false;
  if (/(^|\/)\d{4}-\d{2}-\d{2}\.(md|markdown)$/i.test(rel)) return false;
  return hasConfig ? rel.startsWith('sections/') : true;
}

export function cleanTags(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    const tag = t.trim().replace(/^#/, '').toLowerCase();
    if (tag) out.add(tag);
  }
  return [...out];
}

function noteLabel(n: GraphNoteInput): string {
  if (n.title?.trim()) return n.title.trim();
  const file = n.path.slice(n.path.lastIndexOf('/') + 1);
  return file.replace(/\.(md|markdown)$/i, '');
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

export function buildGraph(notes: readonly GraphNoteInput[], resolve: ResolveLink, maxDetail = MAX_DETAIL_NOTES): Graph {
  if (notes.length > maxDetail) return buildClusters(notes, resolve);

  const inGraph = new Set(notes.map((n) => n.path));
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const seen = new Set<string>();
  const tagNotes = new Map<string, string[]>();

  for (const n of notes) {
    const tags = cleanTags(n.tags);
    nodes.push({ id: n.path, kind: 'note', label: noteLabel(n), degree: 0, size: 1, noteId: n.path, group: tags[0] ?? null, excerpt: n.excerpt });
    for (const t of tags) {
      const list = tagNotes.get(t) ?? [];
      list.push(n.path);
      tagNotes.set(t, list);
    }
    for (const target of n.links) {
      const to = resolve(target, n.path);
      if (!to || to === n.path || !inGraph.has(to)) continue;
      const key = pairKey(n.path, to);
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ source: n.path, target: to, kind: 'wikilink', weight: 1 });
    }
  }

  for (const [tag, paths] of tagNotes) {
    if (paths.length < MIN_TAG_HUB_NOTES) continue;
    const id = `tag:${tag}`;
    nodes.push({ id, kind: 'tag', label: `#${tag}`, degree: 0, size: paths.length, group: tag });
    for (const p of paths) links.push({ source: p, target: id, kind: 'tag', weight: 1 });
  }

  countDegrees(nodes, links);
  return { nodes, links, clustered: false, noteCount: notes.length };
}

/** The no-tag cluster's key: NUL-prefixed so a real #untagged tag stays its own cluster. */
const UNTAGGED = '\u0000untagged';

function buildClusters(notes: readonly GraphNoteInput[], resolve: ResolveLink): Graph {
  const clusterOf = new Map<string, string>();
  const sizes = new Map<string, number>();
  for (const n of notes) {
    const key = cleanTags(n.tags)[0] ?? UNTAGGED;
    clusterOf.set(n.path, key);
    sizes.set(key, (sizes.get(key) ?? 0) + 1);
  }
  const weights = new Map<string, { a: string; b: string; weight: number }>();
  for (const n of notes) {
    const from = clusterOf.get(n.path)!;
    for (const target of n.links) {
      const to = resolve(target, n.path);
      const toCluster = to ? clusterOf.get(to) : undefined;
      if (!toCluster || toCluster === from) continue;
      const key = pairKey(from, toCluster);
      const pair = weights.get(key) ?? { a: from, b: toCluster, weight: 0 };
      pair.weight += 1;
      weights.set(key, pair);
    }
  }
  // Tags are never empty, so 'cluster:' alone is free for the untagged cluster.
  const id = (key: string) => `cluster:${key === UNTAGGED ? '' : key}`;
  const nodes: GraphNode[] = [...sizes].map(([key, size]) => ({
    id: id(key),
    kind: 'cluster',
    label: key === UNTAGGED ? 'Untagged' : `#${key}`,
    degree: 0,
    size,
    group: key === UNTAGGED ? null : key,
  }));
  const links: GraphLink[] = [...weights.values()].map(({ a, b, weight }) => ({ source: id(a), target: id(b), kind: 'cluster', weight }));
  countDegrees(nodes, links);
  return { nodes, links, clustered: true, noteCount: notes.length };
}

function countDegrees(nodes: GraphNode[], links: GraphLink[]): void {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const l of links) {
    const a = byId.get(l.source);
    const b = byId.get(l.target);
    if (a) a.degree += 1;
    if (b) b.degree += 1;
  }
}
