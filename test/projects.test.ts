import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { ProjectsTree, displayValue, relativeDay, repoUrl, type Node } from '../src/projectsView';
import { buildViews, extractFacts, parseBrainJson } from '../src/core/dashboard';

const FIXTURE = join(__dirname, 'fixtures', 'brain');
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith('.md') ? [join(dir, n)] : []));
}

function tree(today = '2026-12-03') {
  const brain = parseBrainJson(readFileSync(join(FIXTURE, 'brain.json'), 'utf8'), '')!;
  const facts = walk(FIXTURE).map((f) => extractFacts(relative(FIXTURE, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')));
  const views = buildViews([brain], facts, { today, recentDays: 7, touched: new Map() });
  const source = {
    getViews: () => views,
    uriOf: (p: string) => vscode.Uri.file('/brain/' + p),
    settings: { recentDays: 7 },
    onDidChange: new vscode.EventEmitter<void>().event,
  };
  return new ProjectsTree(source as any, () => today);
}

const label = (t: ProjectsTree, n: Node) => {
  const item = t.getTreeItem(n) as any;
  return [item.label, item.description].filter((x) => x !== undefined && x !== '').join(' | ');
};

describe('Projects panel tree', () => {
  it('shows each project, then General, with counts', () => {
    const t = tree();
    expect(t.getChildren().map((n) => label(t, n))).toEqual(['Project Alpha | 3 open · 3 recent', 'General | 2 open · 1 recent']);
  });

  it('shows open tasks, where work lives and recently touched under a project', () => {
    const t = tree();
    const alpha = t.getChildren()[0];
    const groups = t.getChildren(alpha);
    expect(groups.map((n) => label(t, n))).toEqual(['Open tasks | 3', 'Where work lives', 'Recently touched | 3']);

    const tasks = t.getChildren(groups[0]);
    expect(tasks.map((n) => label(t, n))).toEqual([
      'Ask Jane about the cluster quota | since Nov 25 · Hosting choice',
      'Send the project plan | due Dec 4 · since Dec 1 · Project Alpha kickoff 2026-12-01',
      'Review the cutover checklist | since Dec 1 · TASKS',
    ]);
    const open = (t.getTreeItem(tasks[2]) as any).command;
    expect(open).toMatchObject({ command: 'dossier.projects.open', arguments: ['TASKS.md', expect.any(Number)] });

    const work = t.getChildren(groups[1]);
    expect(work.map((n) => label(t, n))).toEqual([
      'Repo | acme/reporting-service',
      'Branch | feature/cutover',
      'PR | acme/reporting-service #42',
      'Hosting choice | key note',
      'Project Alpha kickoff 2026-12-01 | key note',
    ]);
    expect((t.getTreeItem(work[2]) as any).command.command).toBe('vscode.open');
    expect((t.getTreeItem(work[1]) as any).command).toMatchObject({ command: 'dossier.work.edit', arguments: [work[1]] });
    expect((t.getTreeItem(work[3]) as any).command).toMatchObject({ command: 'dossier.followLink', arguments: ['Hosting choice', null, 'file:///brain/sections/project-alpha/project-alpha-overview.md'] });
  });

  it('marks overdue tasks and says "not set" for missing work fields', () => {
    const t = tree('2026-12-20');
    const general = t.getChildren()[1];
    const [tasks] = t.getChildren(general);
    const renew = t.getChildren(tasks)[0];
    expect(label(t, renew)).toBe('Renew the conference pass | overdue Dec 15 · since Nov 20 · TASKS');
    expect((t.getTreeItem(renew) as any).iconPath.color?.id).toBe('list.errorForeground');
    // General has no "Where work lives".
    expect(t.getChildren(general).map((n) => label(t, n))).toEqual(['Open tasks | 2', 'Recently touched | 0']);
    expect(label(t, t.getChildren(t.getChildren(general)[1])[0])).toBe('Nothing in the last 7 days');
  });

  it('formats values for the panel', () => {
    expect(repoUrl('acme/x')).toBe('https://github.com/acme/x');
    expect(repoUrl('https://gitlab.com/a/b')).toBe('https://gitlab.com/a/b');
    expect(repoUrl('some repo')).toBeUndefined();
    expect(displayValue('PR', 'https://github.com/acme/x/pull/12')).toBe('acme/x #12');
    expect(relativeDay('2026-12-03', '2026-12-03')).toBe('today');
    expect(relativeDay('2026-12-02', '2026-12-03')).toBe('yesterday');
    expect(relativeDay('2026-11-30', '2026-12-03')).toBe('3 days ago');
  });
});
