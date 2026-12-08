import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { setField, yamlScalar } from '../src/core/frontmatter';
import { parseLsRemoteHeads, repoKey, repoWebUrl, shortRepoText } from '../src/core/gitRemote';
import { buildViews, extractFacts, parseBrainJson } from '../src/core/dashboard';
import { ProjectsTree, displayValue, repoUrl, type Node } from '../src/projectsView';
import { WorkEditor, canBeKeyNote, linkTarget, overviewTemplate, registerWorkEditing, stripLogin } from '../src/workEditor';
import * as mock from './mocks/vscode';
import { FakeDocument, docs } from './mocks/vscode';

const NOTE = `---
title: Alpha overview
tags: [project, overview]
repo: https://github.com/acme/x
key_notes:
  - "[[Hosting choice]]"
  - "[[Kickoff]]"
summary: Moving the service.
---

# Alpha
`;

describe('frontmatter writer', () => {
  it('replaces a scalar and leaves every other line alone', () => {
    const out = setField(NOTE, 'repo', ['https://gitlab.example.com/udx/wts']);
    expect(out).toBe(NOTE.replace('repo: https://github.com/acme/x', 'repo: https://gitlab.example.com/udx/wts'));
  });

  it('rewrites a block list in place, quoting links', () => {
    const out = setField(NOTE, 'key_notes', ['[[Kickoff]]', '[[hosting-choice|Hosting choice]]'], { list: true });
    expect(out).toContain('key_notes:\n  - "[[Kickoff]]"\n  - "[[hosting-choice|Hosting choice]]"\nsummary: Moving the service.\n---');
  });

  it('adds a missing key before the closing fence and removes a key set to nothing', () => {
    const added = setField(NOTE, 'branch', ['feature/cutover']);
    expect(added).toContain('summary: Moving the service.\nbranch: feature/cutover\n---\n');
    const removed = setField(NOTE, 'key_notes', []);
    expect(removed).not.toContain('key_notes');
    expect(removed).not.toContain('Kickoff');
    expect(removed).toContain('repo: https://github.com/acme/x\nsummary: Moving the service.\n');
  });

  it('keeps a list a list, even with one value, and keeps CRLF', () => {
    const crlf = NOTE.replace(/\n/g, '\r\n');
    const out = setField(crlf, 'key_notes', ['[[Kickoff]]']);
    expect(out).toContain('key_notes:\r\n  - "[[Kickoff]]"\r\nsummary');
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('turns an inline list into a block list and writes two values to a scalar key as a list', () => {
    const out = setField('---\ntags: [a, b]\n---\n', 'tags', ['a', 'c']);
    expect(out).toBe('---\ntags:\n  - a\n  - c\n---\n');
    expect(setField('---\nrepo: a/b\n---\n', 'repo', ['a/b', 'c/d'])).toBe('---\nrepo:\n  - a/b\n  - c/d\n---\n');
  });

  it('adds frontmatter to a note that has none', () => {
    expect(setField('# Hi\n', 'branch', ['main'])).toBe('---\nbranch: main\n---\n# Hi\n');
    expect(setField('---\n---\nBody', 'pr', ['https://x.io/a/b/pull/1'])).toBe('---\npr: https://x.io/a/b/pull/1\n---\nBody');
  });

  it('quotes what YAML would misread', () => {
    expect(yamlScalar('feature/cutover')).toBe('feature/cutover');
    expect(yamlScalar('[[Note]]')).toBe('"[[Note]]"');
    expect(yamlScalar('a: b')).toBe('"a: b"');
    expect(yamlScalar('yes')).toBe('"yes"');
    expect(yamlScalar('1.10')).toBe('"1.10"');
    expect(yamlScalar('#42')).toBe('"#42"');
    expect(yamlScalar('say "hi"')).toBe('say "hi"');
    expect(yamlScalar('"q"')).toBe('"\\"q\\""');
  });
});

describe('git remotes', () => {
  it('turns any remote into its web page, without a login', () => {
    expect(repoWebUrl('git@gitlab.example.com:udx/commerce/wts.git')).toBe('https://gitlab.example.com/udx/commerce/wts');
    expect(repoWebUrl('ssh://git@gitlab.example.com:2222/udx/wts.git')).toBe('https://gitlab.example.com/udx/wts');
    expect(repoWebUrl('https://ben:glpat-secret@gitlab.example.com/udx/wts.git')).toBe('https://gitlab.example.com/udx/wts');
    expect(repoWebUrl('https://github.com/acme/x')).toBe('https://github.com/acme/x');
    expect(repoWebUrl('gitlab.example.com/udx/wts')).toBe('https://gitlab.example.com/udx/wts');
    expect(repoWebUrl('acme/x')).toBe('https://github.com/acme/x');
    expect(repoWebUrl('udx/commerce/wts', 'gitlab.example.com')).toBe('https://gitlab.example.com/udx/commerce/wts');
    expect(repoWebUrl('udx/wts', 'https://gitlab.example.com/')).toBe('https://gitlab.example.com/udx/wts');
    expect(repoWebUrl('some repo')).toBeUndefined();
    expect(repoWebUrl('wts')).toBeUndefined();
  });

  it('matches the same repo written two ways', () => {
    expect(repoKey('git@gitlab.example.com:udx/WTS.git')).toBe(repoKey('https://gitlab.example.com/udx/wts'));
    expect(repoKey('udx/wts', 'gitlab.example.com')).toBe(repoKey('git@gitlab.example.com:udx/wts.git'));
  });

  it('reads branch names from ls-remote', () => {
    const out = 'a1b2c3d4e5f6\trefs/heads/main\n0123456789ab\trefs/heads/feature/cutover\n\n';
    expect(parseLsRemoteHeads(out)).toEqual(['main', 'feature/cutover']);
  });

  it('shortens values for the panel on GitHub and GitLab', () => {
    expect(shortRepoText('PR', 'https://gitlab.example.com/udx/wts/-/merge_requests/17', 'https://gitlab.example.com')).toBe('udx/wts !17');
    expect(displayValue('Repo', 'https://gitlab.example.com/udx/wts', 'gitlab.example.com')).toBe('udx/wts');
    expect(displayValue('Repo', 'https://gitlab.other.com/udx/wts')).toBe('gitlab.other.com/udx/wts');
    expect(displayValue('PR', 'https://github.com/acme/x/pull/12')).toBe('acme/x #12');
    expect(repoUrl('udx/wts', 'https://gitlab.example.com')).toBe('https://gitlab.example.com/udx/wts');
  });

  it('takes logins out of pasted URLs and reads link targets', () => {
    expect(stripLogin('https://user:tok@gitlab.example.com/a/b/-/merge_requests/1')).toBe('https://gitlab.example.com/a/b/-/merge_requests/1');
    expect(linkTarget('[[hosting-choice|Hosting choice]]')).toBe('hosting-choice');
    expect(linkTarget('[[Kickoff#Notes]]')).toBe('Kickoff');
  });
});

// ---------------------------------------------------------------------------

const FIXTURE = join(__dirname, 'fixtures', 'brain');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith('.md') ? [join(dir, n)] : []));
}
function setup(showArchived = false) {
  const brain = parseBrainJson(readFileSync(join(FIXTURE, 'brain.json'), 'utf8'), '')!;
  const facts = walk(FIXTURE).map((f) => extractFacts(relative(FIXTURE, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')));
  const views = buildViews([brain], facts, { today: '2026-12-03', recentDays: 7, touched: new Map(), showArchived });
  const source = {
    getViews: () => views,
    uriOf: (p: string) => vscode.Uri.file('/brain/' + p),
    settings: { recentDays: 7, gitHost: '', repoFolders: [] as string[] },
    onDidChange: new vscode.EventEmitter<void>().event,
  };
  return { views, source, tree: new ProjectsTree(source as any, () => '2026-12-03') };
}

describe('editing where work lives', () => {
  it('marks rows for the pencil, + and x buttons', () => {
    const { tree } = setup();
    const alpha = tree.getChildren()[0];
    const work = tree.getChildren(alpha)[1];
    expect((tree.getTreeItem(work) as any).contextValue).toBe('workGroup');
    const rows = tree.getChildren(work);
    expect(rows.map((n) => (tree.getTreeItem(n) as any).contextValue)).toEqual(['workField', 'workField', 'workField', 'keyNote', 'keyNote']);
    const first = rows[0] as Extract<Node, { kind: 'field' }>;
    expect(first).toMatchObject({ field: 'repo', index: 0, value: 'https://github.com/acme/reporting-service' });
    expect(first.project.name).toBe('Project Alpha');
  });

  it('offers to set fields that are not set', () => {
    const { tree, views } = setup(true);
    const beta = views[0].projects.find((p) => p.section === 'project-beta')!;
    const work = tree.getChildren({ kind: 'project', brain: views[0], project: beta } as Node)[1];
    const rows = tree.getChildren(work);
    const items = rows.map((n) => tree.getTreeItem(n) as any);
    expect(items.map((i) => i.contextValue)).toEqual(['workFieldEmpty', 'workFieldEmpty', 'workFieldEmpty', 'keyNotesEmpty']);
    expect(items[0].command.command).toBe('dossier.work.edit');
    expect(items[3].command.command).toBe('dossier.work.addKeyNote');
  });

  it('shows a key note by the title in its link', () => {
    const { tree, views } = setup();
    const alpha = views[0].projects[0];
    alpha.work!.keyNotes = ['[[hosting-choice|Hosting choice]]'];
    const work = tree.getChildren({ kind: 'project', brain: views[0], project: alpha } as Node)[1];
    const note = tree.getChildren(work)[3];
    const item = tree.getTreeItem(note) as any;
    expect(item.label).toBe('Hosting choice');
    expect(item.command.arguments[0]).toBe('hosting-choice');
  });

  it('writes a field to the overview note and saves it', async () => {
    const { views, source } = setup();
    const alpha = views[0].projects[0];
    const uri = source.uriOf(alpha.work!.notePath!);
    const doc = new FakeDocument(uri as any, readFileSync(join(FIXTURE, alpha.work!.notePath!), 'utf8'));
    docs.set(uri.toString(), doc);
    const editor = new WorkEditor(source as any, { facts: new Map() } as any);
    const name = await editor.write(views[0], alpha, 'branch', ['release/2026-12']);
    expect(name).toBe('project-alpha-overview.md');
    expect(doc.text).toContain('\nbranch: release/2026-12\n');
    expect(doc.text).toContain('\nrepo: https://github.com/acme/reporting-service\n');
    expect(doc.saves).toBe(1);

    await editor.write(views[0], alpha, 'key_notes', ['[[Hosting choice]]', '[[hosting-choice|Hosting choice]]']);
    expect(doc.text).toContain('key_notes:\n  - "[[Hosting choice]]"\n  - "[[hosting-choice|Hosting choice]]"\n---');
    docs.delete(uri.toString());
  });

  it('makes an overview note in the brain format', () => {
    expect(overviewTemplate('Hotels', 'hotels', '2026-12-07')).toBe('---\ntitle: Hotels overview\nsection: hotels\ntags: [project, overview]\ncreated: 2026-12-07\nupdated: 2026-12-07\n---\n\n# Hotels overview\n');
  });
});

describe('edit commands', () => {
  it('registers every edit command the manifest names, and its menus name no others', async () => {
    const ids: string[] = [];
    const spy = vi.spyOn(mock.commands, 'registerCommand').mockImplementation((id: any) => {
      ids.push(id);
      return { dispose() {} } as any;
    });
    registerWorkEditing({ subscriptions: [] } as any, { settings: { gitHost: '', repoFolders: [] } } as any, { facts: new Map() } as any);
    spy.mockRestore();
    const manifest = (await import('../package.json')).default as any;
    const declared = manifest.contributes.commands.map((c: any) => c.command).filter((c: string) => c.startsWith('dossier.work.'));
    expect(ids.sort()).toEqual(declared.sort());
    const inMenus = manifest.contributes.menus['view/item/context'].map((m: any) => m.command).filter((c: string) => c.startsWith('dossier.work.'));
    for (const c of inMenus) expect(declared).toContain(c);
  });
});

describe('canBeKeyNote', () => {
  it('offers notes, but not the brain files, daily notes or the generated section indexes', () => {
    expect(canBeKeyNote('sections/decisions/hosting-choice.md')).toBe(true);
    expect(canBeKeyNote('sections/project-alpha/meetings/kickoff.md')).toBe(true);
    for (const rel of ['INDEX.md', 'TASKS.md', 'AGENTS.md', 'daily/daily-note-2026-12-08.md', 'index/decisions.md', 'index/daily.md']) {
      expect(canBeKeyNote(rel)).toBe(false);
    }
  });
});
