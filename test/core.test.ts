import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { parseFrontmatter, splitFrontmatter } from '../src/core/frontmatter';
import { findWikiLinks, parseWikiLinkBody, isImageTarget } from '../src/core/wikilinks';
import { toggleTaskLine, parseTaskLine, findTaskDates } from '../src/core/tasks';
import { NoteIndex, slugify, makeExcerpt } from '../src/core/resolve';
import { diffText, applyChanges } from '../src/core/textdiff';

const VAULT = join(__dirname, 'fixtures', 'vault');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.md') ? [p] : [];
  });
}

function loadVault(): NoteIndex {
  const index = new NoteIndex();
  for (const file of walk(VAULT)) {
    const text = readFileSync(file, 'utf8');
    const fm = parseFrontmatter(text);
    index.upsert({ path: relative(VAULT, file), title: fm.title, aliases: fm.aliases, excerpt: makeExcerpt(text, fm.end) });
  }
  return index;
}

describe('frontmatter', () => {
  it('reads title, inline and block lists', () => {
    const fm = parseFrontmatter('---\ntitle: "Jane: Doe"\naliases:\n  - Jane\n  - JD\ntags: [a, "b"]\n---\nbody');
    expect(fm.title).toBe('Jane: Doe');
    expect(fm.aliases).toEqual(['Jane', 'JD']);
    expect(fm.tags).toEqual(['a', 'b']);
    expect(fm.end).toBe('---\ntitle: "Jane: Doe"\naliases:\n  - Jane\n  - JD\ntags: [a, "b"]\n---\n'.length);
  });

  it('handles CRLF files and a missing block', () => {
    expect(parseFrontmatter('---\r\ntitle: X\r\n---\r\nhi').title).toBe('X');
    expect(splitFrontmatter('# no frontmatter')).toBeNull();
    expect(parseFrontmatter('no fm').aliases).toEqual([]);
  });

  it('accepts alias: as well as aliases:', () => {
    expect(parseFrontmatter('---\nalias: Solo\n---\n').aliases).toEqual(['Solo']);
  });
});

describe('wiki links', () => {
  it('parses target, heading and alias', () => {
    expect(parseWikiLinkBody('Note#Goals|the goals')).toMatchObject({ target: 'Note', subpath: 'Goals', alias: 'the goals', display: 'the goals' });
    expect(parseWikiLinkBody('Note#Goals')).toMatchObject({ display: 'Note > Goals' });
    expect(parseWikiLinkBody('#Local')).toMatchObject({ target: '', subpath: 'Local' });
  });

  it('finds links and embeds but skips code', () => {
    const text = 'See [[A]] and ![[pic.png]] but `[[not]]` and\n```\n[[nope]]\n```\n';
    const links = findWikiLinks(text);
    expect(links.map((l) => [l.target, l.embed])).toEqual([
      ['A', false],
      ['pic.png', true],
    ]);
    expect(text.slice(links[0].from, links[0].to)).toBe('[[A]]');
    expect(isImageTarget('pic.png')).toBe(true);
    expect(isImageTarget('Note')).toBe(false);
  });
});

describe('tasks', () => {
  const opts = { today: '2026-12-02', addDoneDate: true };

  it('checks a task and adds a done date', () => {
    expect(toggleTaskLine('- [ ] Send the plan 📅 2026-12-04', opts)).toBe('- [x] Send the plan 📅 2026-12-04 ✅ 2026-12-02');
  });

  it('unchecks a task and removes the done date', () => {
    expect(toggleTaskLine('- [x] Send the plan ✅ 2026-12-01', opts)).toBe('- [ ] Send the plan');
  });

  it('keeps a block id at the end', () => {
    expect(toggleTaskLine('- [ ] Thing ^abc-1', opts)).toBe('- [x] Thing ✅ 2026-12-02 ^abc-1');
  });

  it('works in quotes, numbered lists and with the setting off', () => {
    expect(toggleTaskLine('> 1. [ ] Quoted', opts)).toBe('> 1. [x] Quoted ✅ 2026-12-02');
    expect(toggleTaskLine('  * [ ] Plain', { ...opts, addDoneDate: false })).toBe('  * [x] Plain');
    expect(toggleTaskLine('Not a task', opts)).toBeNull();
    expect(parseTaskLine('- [/] In progress')).toMatchObject({ status: '/', checked: true });
  });

  it('round-trips without touching the rest of the line', () => {
    const line = '- [ ] Review [[Cutover checklist]] #alpha ⏳ 2026-12-03';
    expect(toggleTaskLine(toggleTaskLine(line, opts)!, opts)).toBe(line);
  });

  it('finds Tasks-format dates', () => {
    const dates = findTaskDates('- [ ] A 📅 2026-12-04 ➕ 2026-12-01 ⏳ 2026-12-03 🛫 2026-12-02 ✅ 2026-12-05');
    expect(dates.map((d) => d.kind)).toEqual(['due', 'created', 'scheduled', 'start', 'done']);
  });
});

describe('link resolution', () => {
  const index = loadVault();

  it('resolves by title, alias and file name, case-insensitively', () => {
    expect(index.resolve('Jane Doe')?.note.path).toBe(join('people', 'jane-doe.md'));
    expect(index.resolve('jane')?.matchedBy).toBe('alias');
    expect(index.resolve('Alpha')?.note.title).toBe('Project Alpha overview');
    expect(index.resolve('project-alpha-kickoff')?.matchedBy).toBe('file');
    expect(index.resolve('TASKS')?.note.path).toBe('TASKS.md');
    expect(index.resolve('Hosting choice')).toBeNull();
  });

  it('resolves a path link', () => {
    expect(index.resolve('alpha/project-alpha-kickoff')?.matchedBy).toBe('path');
  });

  it('picks the nearest note when names clash', () => {
    const i = new NoteIndex();
    i.upsert({ path: 'a/notes.md', aliases: [] });
    i.upsert({ path: 'b/c/notes.md', aliases: [] });
    const r = i.resolve('notes', 'b/c/today.md')!;
    expect(r.note.path).toBe('b/c/notes.md');
    expect(r.ambiguous).toBe(true);
  });

  it('offers titles and aliases for completion', () => {
    const labels = index.completionNames().map((n) => n.label);
    expect(labels).toContain('Jane');
    expect(labels).toContain('Project Alpha overview');
  });

  it('makes file names for new notes', () => {
    expect(slugify('Hosting choice')).toBe('hosting-choice');
    expect(slugify('Café: plan!')).toBe('cafe-plan');
    expect(slugify('???')).toBe('untitled');
  });

  it('resolves every link in the sample daily note except the missing one', () => {
    const text = readFileSync(join(VAULT, 'daily', 'daily-note-2026-12-01.md'), 'utf8');
    const missing = findWikiLinks(text)
      .filter((l) => !index.resolve(l.target, 'daily/daily-note-2026-12-01.md'))
      .map((l) => l.target);
    expect(missing).toEqual(['Hosting choice']);
  });
});

describe('text diff', () => {
  it('finds one minimal change', () => {
    const a = 'Hello world';
    const b = 'Hello brave world';
    const c = diffText(a, b)!;
    expect(c).toEqual({ from: 6, to: 6, insert: 'brave ' });
    expect(applyChanges(a, [c])).toBe(b);
    expect(diffText(a, a)).toBeNull();
  });

  it('does not split a surrogate pair', () => {
    const a = 'x 📅 y';
    const b = 'x 📆 y';
    const c = diffText(a, b)!;
    expect(applyChanges(a, [c])).toBe(b);
    expect(c.insert).toBe('📆');
  });
});
