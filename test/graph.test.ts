import { describe, expect, it } from 'vitest';
import { buildGraph, cleanTags, isGraphNote, type GraphNoteInput } from '../src/core/graph';
import { NoteIndex } from '../src/core/resolve';

function graphOf(notes: GraphNoteInput[], maxDetail?: number) {
  const index = new NoteIndex();
  for (const n of notes) index.upsert({ path: n.path, title: n.title, aliases: [], excerpt: '' });
  return buildGraph(notes, (t, from) => index.resolve(t, from)?.note.path ?? null, maxDetail);
}

describe('brain graph', () => {
  it('links notes by title, alias-free file name or path, once per pair', () => {
    const g = graphOf([
      { path: 'sections/a.md', title: 'Alpha', tags: [], links: ['Beta', 'sections/c', 'Beta', 'Missing', 'Alpha'] },
      { path: 'sections/b.md', title: 'Beta', tags: [], links: ['Alpha'] },
      { path: 'sections/c.md', tags: [], links: [] },
    ]);
    expect(g.clustered).toBe(false);
    expect(g.links.filter((l) => l.kind === 'wikilink')).toHaveLength(2);
    const a = g.nodes.find((n) => n.id === 'sections/a.md')!;
    expect(a.degree).toBe(2);
    expect(g.nodes.find((n) => n.id === 'sections/c.md')!.label).toBe('c');
  });

  it('ignores links to notes outside the graph', () => {
    const notes = [{ path: 'sections/a.md', title: 'A', tags: [], links: ['B'] }];
    const index = new NoteIndex();
    index.upsert({ path: 'sections/a.md', title: 'A', aliases: [], excerpt: '' });
    index.upsert({ path: 'daily/2026-12-11.md', title: 'B', aliases: [], excerpt: '' });
    const g = buildGraph(notes, (t, f) => index.resolve(t, f)?.note.path ?? null);
    expect(g.links).toHaveLength(0);
  });

  it('adds a hub for tags on two or more notes', () => {
    const g = graphOf([
      { path: 'a.md', tags: ['#Film', 'solo'], links: [] },
      { path: 'b.md', tags: ['film'], links: [] },
    ]);
    expect(g.nodes.filter((n) => n.kind === 'tag').map((n) => n.label)).toEqual(['#film']);
    expect(g.links.filter((l) => l.kind === 'tag')).toHaveLength(2);
  });

  it('groups a big brain into tag clusters, untagged kept apart from #untagged', () => {
    const g = graphOf(
      [
        { path: 'a.md', title: 'A', tags: ['film'], links: ['C'] },
        { path: 'b.md', title: 'B', tags: ['film'], links: ['C', 'D'] },
        { path: 'c.md', title: 'C', tags: [], links: [] },
        { path: 'd.md', title: 'D', tags: ['untagged'], links: [] },
      ],
      2,
    );
    expect(g.clustered).toBe(true);
    expect(g.noteCount).toBe(4);
    expect(g.nodes.map((n) => [n.label, n.size]).sort()).toEqual([['#film', 2], ['#untagged', 1], ['Untagged', 1]]);
    const filmToNone = g.links.find((l) => l.source === 'cluster:film' && l.target === 'cluster:');
    expect(filmToNone?.weight).toBe(2);
    expect(new Set(g.nodes.map((n) => n.id)).size).toBe(3);
  });

  it('keeps brain files, daily notes and generated indexes out', () => {
    expect(isGraphNote('sections/work/note.md', true)).toBe(true);
    expect(isGraphNote('notes/loose.md', true)).toBe(false);
    expect(isGraphNote('notes/loose.md', false)).toBe(true);
    for (const p of ['TASKS.md', 'INDEX.md', 'sections/x/INDEX.md', 'daily/2026-12-11.md', 'index/a.md', 'journal/2026-12-11.md', 'image.png']) {
      expect(isGraphNote(p, false)).toBe(false);
    }
  });

  it('cleans tags', () => {
    expect(cleanTags(['#A', 'a', ' b ', ''])).toEqual(['a', 'b']);
  });
});

describe('brain graph wiring', () => {
  it('declares the command and its Projects panel button', async () => {
    const manifest = (await import('../package.json')).default as any;
    expect(manifest.contributes.commands.map((c: any) => c.command)).toContain('dossier.openBrainGraph');
    expect(manifest.contributes.menus['view/title'].some((m: any) => m.command === 'dossier.openBrainGraph' && m.when === 'view == dossier.projects')).toBe(true);
  });
});

describe('brain graph packaging', () => {
  it('ships every script the build makes, so no webview is left without its script', async () => {
    const { readFileSync } = await import('fs');
    const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
    const ignore = readFileSync(new URL('../.vscodeignore', import.meta.url), 'utf8').split(/\r?\n/).map((l) => l.trim());
    const outfiles = [...build.matchAll(/outfile:\s*'([^']+)'/g)].map((m) => m[1]);
    expect(outfiles).toContain('dist/graph.js');
    for (const out of outfiles) expect(ignore, `${out} is left out of the .vsix`).toContain(`!${out}`);
  });
});

describe('brain graph host', () => {
  it('graphs a brain at the workspace root whose name is not its folder name, with a split index', async () => {
    const { graphOf: hostGraphOf } = await import('../src/graphPanel');
    const paths = [
      'sections/project-alpha/project-alpha-overview.md',
      'sections/people/jane-doe.md',
      'sections/reference/glossary.md',
      'index/project-alpha.md',
      'INDEX.md',
      'TASKS.md',
      'AGENTS.md',
      'daily/daily-note-2026-12-11.md',
    ];
    const index = new NoteIndex();
    for (const path of paths) index.upsert({ path, title: undefined, aliases: [], excerpt: '' });
    const vault = {
      index,
      notes: () => paths.map((path) => ({ path, title: undefined, excerpt: '' })),
      graphFacts: new Map([['sections/project-alpha/project-alpha-overview.md', { tags: [], links: ['jane-doe', 'glossary'] }]]),
    } as any;
    const g = hostGraphOf(vault, '', true);
    expect(g.noteCount).toBe(3);
    expect(g.links.filter((l) => l.kind === 'wikilink')).toHaveLength(2);
  });
});
