import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { buildViews, extractFacts, parseBrainJson, taskKey, type Brain, type NoteFacts } from '../src/core/dashboard';
import { readFields } from '../src/core/frontmatter';

const FIXTURE = join(__dirname, 'fixtures', 'brain');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (name.endsWith('.md')) out.push(full);
  }
  return out;
}

/** The fixture brain as if it sat in the workspace folder `work/`. */
function loadBrain(root = 'work') {
  const brain = parseBrainJson(readFileSync(join(FIXTURE, 'brain.json'), 'utf8'), root)!;
  const facts = walk(FIXTURE).map((f) => extractFacts(root + '/' + relative(FIXTURE, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')));
  return { brain, facts };
}

function view(opts: Partial<{ today: string; touched: Map<string, string>; showArchived: boolean }> = {}, extra: NoteFacts[] = []) {
  const { brain, facts } = loadBrain();
  const [v] = buildViews([brain], [...facts, ...extra], { today: opts.today ?? '2026-12-03', recentDays: 7, touched: opts.touched ?? new Map(), showArchived: opts.showArchived });
  return v;
}

describe('frontmatter fields', () => {
  it('reads scalars, inline lists and block lists', () => {
    const text = '---\nrepo: https://github.com/acme/x\npr: [a, "b"]\nkey_notes:\n  - "[[One]]"\n  - "[[Two]]"\ntitle: T\n---\nbody';
    expect(readFields(text, ['repo', 'pr', 'key_notes', 'branch'])).toEqual({ repo: ['https://github.com/acme/x'], pr: ['a', 'b'], key_notes: ['[[One]]', '[[Two]]'] });
  });
});

describe('extractFacts', () => {
  it('finds task lines with their headings, dates and file line numbers, skipping code blocks', () => {
    const text = '---\ntitle: N\ncreated: 2026-11-01\n---\n## Alpha\n### To-dos\n- [ ] Do it 📅 2026-12-04 ➕ 2026-12-01\n```\n- [ ] not a task\n```\n- [x] Done ✅ 2026-12-02\n- [/] Half done\n';
    const f = extractFacts('n.md', text);
    expect(f.created).toBe('2026-11-01');
    expect(f.tasks.map((t) => [t.line, t.text, t.checked, t.h2, t.h3, t.due, t.added])).toEqual([
      [6, 'Do it', false, 'Alpha', 'To-dos', '2026-12-04', '2026-12-01'],
      [10, 'Done', true, 'Alpha', 'To-dos', undefined, undefined],
      [11, 'Half done', false, 'Alpha', 'To-dos', undefined, undefined],
    ]);
  });

  it('treats the same words as the same task, whatever the dates or timestamps', () => {
    expect(taskKey('Send the project plan')).toBe(taskKey('Send  the project plan (00:14:05)'));
  });
});

describe('Projects panel model', () => {
  it('groups open tasks by project, oldest first, each shown once', () => {
    const v = view();
    expect(v.projects.map((p) => p.name)).toEqual(['Project Alpha']);
    const alpha = v.projects[0];
    expect(alpha.tasks.map((t) => [t.text, t.since])).toEqual([
      ['Ask Jane about the cluster quota', '2026-11-25'],
      // Same day: the one with a due date first.
      ['Send the project plan', '2026-12-01'],
      ['Review the cutover checklist', '2026-12-01'],
    ]);
    // The plan is in TASKS.md, the kickoff note and the daily note: one row, linked to the kickoff note.
    const plan = alpha.tasks.find((t) => t.text === 'Send the project plan')!;
    expect(plan.copies).toHaveLength(3);
    expect(plan.path).toBe('work/sections/project-alpha/meetings/project-alpha-kickoff-2026-12-01.md');
    expect(plan.due).toBe('2026-12-04');
    // A task only in TASKS.md links to TASKS.md, at its line.
    const review = alpha.tasks.find((t) => t.text === 'Review the cutover checklist')!;
    expect(review.path).toBe('work/TASKS.md');
    expect(readFileSync(join(FIXTURE, 'TASKS.md'), 'utf8').split('\n')[review.line]).toContain('Review the cutover checklist');
  });

  it('puts tasks with no project under General, including ones in shared notes', () => {
    const v = view();
    expect(v.general.tasks.map((t) => t.text)).toEqual(['Renew the conference pass', 'Send Jane the onboarding doc']);
  });

  it('ignores ticked tasks, code blocks and files outside notes, daily notes and TASKS.md', () => {
    const v = view();
    const all = [...v.general.tasks, ...v.projects.flatMap((p) => p.tasks)].map((t) => t.text);
    expect(all).not.toContain('Pick the cluster');
    expect(all).not.toContain('A task inside a code block is not a task');
    expect(all).not.toContain('Example task in a skill');
  });

  it('drops a task when any copy of it is ticked', () => {
    const ticked = extractFacts('work/daily/daily-note-2026-12-02.md', '---\ntitle: Daily note 2026-12-02\n---\n## Project Alpha\n- [x] Review the cutover checklist ✅ 2026-12-02\n');
    const v = view({}, [ticked]);
    expect(v.projects[0].tasks.map((t) => t.text)).not.toContain('Review the cutover checklist');
  });

  it('reads where work lives from the overview note', () => {
    const alpha = view().projects[0];
    expect(alpha.work).toEqual({
      notePath: 'work/sections/project-alpha/project-alpha-overview.md',
      repo: ['https://github.com/acme/reporting-service'],
      branch: ['feature/cutover'],
      pr: ['https://github.com/acme/reporting-service/pull/42'],
      keyNotes: ['[[Hosting choice]]', '[[Project Alpha kickoff 2026-12-01]]'],
    });
  });

  it('lists notes touched in the last 7 days, newest first, leaving out transcripts and daily notes', () => {
    const touched = new Map([
      ['work/sections/project-alpha/decisions/hosting-choice.md', '2026-12-03'],
      ['work/sections/project-alpha/meetings/transcripts/project-alpha-kickoff-2026-12-01-transcript.md', '2026-12-03'],
    ]);
    const v = view({ touched });
    expect(v.projects[0].recent.map((r) => [r.title, r.touched])).toEqual([
      ['Hosting choice', '2026-12-03'],
      ['Project Alpha kickoff 2026-12-01', '2026-12-01'],
      ['Project Alpha overview', '2026-12-01'],
    ]);
    expect(v.general.recent.map((r) => r.title)).toEqual(['Jane Doe']);
    // A week later nothing is recent.
    expect(view({ today: '2026-12-10' }).projects[0].recent).toEqual([]);
  });

  it('hides archived projects with no open tasks unless asked', () => {
    expect(view().projects.map((p) => p.name)).toEqual(['Project Alpha']);
    expect(view({ showArchived: true }).projects.map((p) => [p.name, p.archived])).toEqual([
      ['Project Alpha', false],
      ['Project Beta', true],
    ]);
    expect(view({ showArchived: true }).projects[1].work?.repo).toEqual([]);
  });

  it('shows a folder without brain.json as one brain with everything under General', () => {
    const { facts } = loadBrain('');
    const plain: Brain = { root: '', name: 'Notes', projects: [], hasConfig: false };
    const [v] = buildViews([plain], facts.map((f) => ({ ...f, path: f.path.replace(/^\//, '') })), { today: '2026-12-03', recentDays: 7, touched: new Map() });
    expect(v.projects).toEqual([]);
    expect(v.general.tasks.map((t) => t.text)).toContain('Send the project plan');
  });

  it('counts a note in the deepest brain that holds it', () => {
    const outer: Brain = { root: '', name: 'Outer', projects: [], hasConfig: true };
    const { brain, facts } = loadBrain();
    const views = buildViews([outer, brain], [...facts, extractFacts('TASKS.md', '- [ ] Outer task\n')], { today: '2026-12-03', recentDays: 7, touched: new Map() });
    expect(views[0].general.tasks.map((t) => t.text)).toEqual(['Outer task']);
    expect(views[1].projects[0].tasks).toHaveLength(3);
  });
});
