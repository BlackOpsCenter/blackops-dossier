/**
 * The Projects panel's model, kept free of the VS Code API so it can be unit
 * tested. It reads a brain in the open brain format
 * (https://github.com/BlackOpsCenter/blackops-brain-format):
 *
 * - A project is a section that `brain.json` lists under `projects`. A note
 *   belongs to a project when it sits in `sections/<project>/` (any subfolder).
 * - Tasks in TASKS.md belong to the project their `### <Project>` heading names.
 *   Tasks in a daily note belong to the project of the `## <Project>` heading
 *   they sit under. Everything else is General.
 * - Daily notes copy open tasks from TASKS.md, so the same task is shown once.
 *   When any copy is ticked, the task is done.
 * - Where work lives comes from the project's overview note: `repo`, `branch`,
 *   `pr` and `key_notes` in its frontmatter.
 *
 * A folder with no brain.json is shown as one brain with no projects.
 */

import { readFields, parseFrontmatter } from './frontmatter';
import { findTaskDates, parseTaskLine } from './tasks';

export const GENERAL = 'General';
export const WORK_FIELDS = ['repo', 'branch', 'pr', 'key_notes'] as const;
export type WorkField = (typeof WORK_FIELDS)[number];
const NOTE_FIELDS = ['created', 'updated', 'section', ...WORK_FIELDS] as const;

export interface ProjectDef {
  section: string;
  name: string;
  archived: boolean;
}

export interface Brain {
  /** Workspace-relative folder holding brain.json, '' for the workspace root. */
  root: string;
  name: string;
  projects: ProjectDef[];
  /** False for a folder shown without a brain.json. */
  hasConfig: boolean;
}

export function parseBrainJson(text: string, root: string): Brain | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const projects: ProjectDef[] = [];
  if (Array.isArray(r.projects)) {
    for (const p of r.projects) {
      if (!p || typeof p !== 'object' || typeof (p as any).section !== 'string') continue;
      const section = (p as any).section as string;
      const name = typeof (p as any).name === 'string' && (p as any).name.trim() ? (p as any).name.trim() : section;
      projects.push({ section, name, archived: (p as any).status === 'archived' });
    }
  }
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : root.split('/').pop() || 'Brain';
  return { root, name, projects, hasConfig: true };
}

export interface OpenTask {
  /** 0-based line in the file. */
  line: number;
  /** The whole line, as written. */
  raw: string;
  /** The task's words without the checkbox and date chips. */
  text: string;
  /** Lowercased words, used to spot the same task in several files. */
  key: string;
  checked: boolean;
  due?: string;
  added?: string;
  /** The `##` heading above the task, if any. */
  h2?: string;
  /** The `###` heading above the task, if any. */
  h3?: string;
}

export interface NoteFacts {
  /** Workspace-relative path. */
  path: string;
  title?: string;
  tags: string[];
  created?: string;
  updated?: string;
  work: Partial<Record<WorkField, string[]>>;
  tasks: OpenTask[];
}

const DATE = /^\d{4}-\d{2}-\d{2}/;
const FENCE = /^[ \t]*(```|~~~)/;
const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;

/** Read what the panel needs from a note's text: frontmatter dates, work fields and every task line. */
export function extractFacts(path: string, text: string): NoteFacts {
  const fm = parseFrontmatter(text);
  const fields = readFields(text, NOTE_FIELDS);
  const date = (k: string) => {
    const v = fields[k]?.[0];
    return v && DATE.test(v) ? v.slice(0, 10) : undefined;
  };
  const work: NoteFacts['work'] = {};
  for (const k of WORK_FIELDS) {
    const v = fields[k]?.map((s) => s.trim()).filter(Boolean);
    if (v && v.length) work[k] = v;
  }
  const tasks: OpenTask[] = [];
  const body = text.slice(fm.end);
  const startLine = text.slice(0, fm.end).split('\n').length - 1;
  let fence: string | null = null;
  let h2: string | undefined;
  let h3: string | undefined;
  body.split('\n').forEach((rawLine, i) => {
    const line = rawLine.replace(/\r$/, '');
    const f = FENCE.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1] === fence) fence = null;
      return;
    }
    if (fence) return;
    const h = HEADING.exec(line);
    if (h) {
      if (h[1].length <= 2) {
        h2 = h[1].length === 2 ? h[2] : undefined;
        h3 = undefined;
      } else if (h[1].length === 3) {
        h3 = h[2];
      }
      return;
    }
    const info = parseTaskLine(line);
    if (!info) return;
    const status = info.status;
    // Obsidian Tasks: ' ' is to do, '/' in progress; 'x', '-' and the rest are closed.
    const checked = status !== ' ' && status !== '/';
    const dates = findTaskDates(line);
    const due = dates.find((d) => d.kind === 'due')?.date;
    const added = dates.find((d) => d.kind === 'created')?.date;
    const text = taskWords(line.slice(info.statusOffset + 2));
    tasks.push({ line: startLine + i, raw: line, text, key: taskKey(text), checked, due, added, h2, h3 });
  });
  return { path, title: fm.title, tags: fm.tags, created: date('created'), updated: date('updated'), work, tasks };
}

function taskWords(rest: string): string {
  return rest
    .replace(/(📅|🗓️?|✅|➕|⏳|🛫)️?[ \t]*\d{4}-\d{2}-\d{2}/gu, '')
    .replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Two task lines are the same task when their words match, ignoring case, dates and trailing timestamps. */
export function taskKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/\(\d{1,2}:\d{2}(:\d{2})?\)/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// ---------------------------------------------------------------------------

export interface DashTask {
  text: string;
  raw: string;
  /** Where clicking the task goes. */
  path: string;
  line: number;
  /** The note's title, for display. */
  noteTitle?: string;
  due?: string;
  /** The date used for "oldest first": the ➕ date, else the note's created date. */
  since?: string;
  /** Every place the task appears. */
  copies: { path: string; line: number }[];
}

export interface WorkLives {
  /** The overview note the fields came from, if any. */
  notePath?: string;
  repo: string[];
  branch: string[];
  pr: string[];
  keyNotes: string[];
}

export interface RecentNote {
  path: string;
  title: string;
  touched: string;
}

export interface ProjectView {
  /** The section slug, or null for General. */
  section: string | null;
  name: string;
  archived: boolean;
  tasks: DashTask[];
  work?: WorkLives;
  recent: RecentNote[];
}

export interface BrainView {
  brain: Brain;
  projects: ProjectView[];
  general: ProjectView;
}

export interface BuildOptions {
  /** Today's date, YYYY-MM-DD. */
  today: string;
  /** How many days count as recent. */
  recentDays: number;
  /** Last change per workspace-relative path, YYYY-MM-DD (from git or the file's date). */
  touched: Map<string, string>;
  /** Include archived projects that have no open tasks. */
  showArchived?: boolean;
  /** The brain that owns a path, when brains are nested. Defaults to this one. */
  owner?: (path: string) => Brain | undefined;
}

/** The brain-relative path of a workspace-relative path, or null when it isn't inside the brain. */
export function inBrain(brain: Brain, path: string): string | null {
  if (!brain.root) return path;
  return path.startsWith(brain.root + '/') ? path.slice(brain.root.length + 1) : null;
}

/** The brain whose folder holds the path; the deepest one wins. */
export function brainFor(brains: Brain[], path: string): Brain | undefined {
  let best: Brain | undefined;
  for (const b of brains) {
    if (inBrain(b, path) === null) continue;
    if (!best || b.root.length > best.root.length) best = b;
  }
  return best;
}

type Kind = 'tasks' | 'note' | 'daily';

/** Which files of a brain the panel reads: notes, daily notes and TASKS.md. */
export function fileKind(brain: Brain, rel: string): Kind | null {
  if (!brain.hasConfig) return rel.toUpperCase() === 'TASKS.MD' ? 'tasks' : /(^|\/)daily\//.test(rel) ? 'daily' : 'note';
  if (rel === 'TASKS.md') return 'tasks';
  if (rel.startsWith('sections/')) return 'note';
  if (rel.startsWith('daily/')) return 'daily';
  return null;
}

function findProject(brain: Brain, heading: string | undefined): ProjectDef | null {
  if (!heading) return null;
  const k = heading.trim().toLowerCase();
  return brain.projects.find((p) => p.section.toLowerCase() === k || p.name.toLowerCase() === k) ?? null;
}

function sectionOf(rel: string): string | null {
  const m = /^sections\/([^/]+)\//.exec(rel);
  return m ? m[1] : null;
}

function isTranscript(rel: string, facts: NoteFacts): boolean {
  return rel.split('/').includes('transcripts') || facts.tags.includes('transcript');
}

function minDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function titleOf(facts: Pick<NoteFacts, 'title' | 'path'>): string {
  if (facts.title) return facts.title;
  const file = facts.path.slice(facts.path.lastIndexOf('/') + 1);
  return file.replace(/\.(md|markdown)$/i, '');
}

/** Build one brain's view from the facts of every note in the workspace. */
export function buildBrainView(brain: Brain, all: NoteFacts[], opts: BuildOptions): BrainView {
  const byProject = new Map<string | null, ProjectView>();
  const general: ProjectView = { section: null, name: GENERAL, archived: false, tasks: [], recent: [] };
  byProject.set(null, general);
  const projects: ProjectView[] = brain.projects.map((p) => {
    const v: ProjectView = { section: p.section, name: p.name, archived: p.archived, tasks: [], recent: [] };
    byProject.set(p.section, v);
    return v;
  });
  const projectOfSection = (section: string | null) => (section && brain.projects.some((p) => p.section === section) ? section : null);

  // Every task line, grouped by its words.
  interface Copy {
    facts: NoteFacts;
    task: OpenTask;
    kind: Kind;
    project: string | null;
  }
  const groups = new Map<string, Copy[]>();
  const workScore = new Map<string, number>();
  const since = opts.recentDays > 0 ? addDays(opts.today, -opts.recentDays) : opts.today;

  for (const facts of all) {
    const rel = inBrain(brain, facts.path);
    if (rel === null || (opts.owner && opts.owner(facts.path) !== brain)) continue;
    const kind = fileKind(brain, rel);
    if (!kind) continue;
    const section = kind === 'note' ? sectionOf(rel) : null;

    for (const task of facts.tasks) {
      if (!task.key) continue;
      let project: string | null = null;
      if (kind === 'tasks') project = findProject(brain, task.h3)?.section ?? null;
      else if (kind === 'daily') project = findProject(brain, task.h2)?.section ?? null;
      else project = projectOfSection(section);
      const list = groups.get(task.key) ?? [];
      list.push({ facts, task, kind, project });
      groups.set(task.key, list);
    }

    // Recently touched: notes, not TASKS.md, daily notes or transcripts.
    if (kind === 'note' && !isTranscript(rel, facts)) {
      const touched = latest(facts.updated, opts.touched.get(facts.path));
      if (touched && touched > since && touched <= addDays(opts.today, 1)) {
        const v = byProject.get(projectOfSection(section)) ?? general;
        v.recent.push({ path: facts.path, title: titleOf(facts), touched: touched > opts.today ? opts.today : touched });
      }
    }

    // Where work lives: the project's overview note.
    const proj = kind === 'note' ? projectOfSection(section) : null;
    if (proj) {
      const v = byProject.get(proj)!;
      const score = overviewScore(rel, proj, facts);
      if (score > 0 && score > (workScore.get(proj) ?? 0)) {
        workScore.set(proj, score);
        v.work = {
          notePath: facts.path,
          repo: facts.work.repo ?? [],
          branch: facts.work.branch ?? [],
          pr: facts.work.pr ?? [],
          keyNotes: facts.work.key_notes ?? [],
        };
      }
    }
  }

  const rank: Record<Kind, number> = { note: 0, tasks: 1, daily: 2 };
  for (const copies of groups.values()) {
    if (copies.some((c) => c.task.checked)) continue;
    // TASKS.md decides the project, then the note, then the daily note.
    const projectFrom = [...copies].sort((a, b) => (a.kind === 'tasks' ? -1 : b.kind === 'tasks' ? 1 : rank[a.kind] - rank[b.kind]));
    const project = projectFrom.find((c) => c.project !== null)?.project ?? null;
    // Clicking goes to the note the task came from, else TASKS.md, else the newest daily note.
    const link = [...copies].sort((a, b) => rank[a.kind] - rank[b.kind] || (a.kind === 'daily' ? b.facts.path.localeCompare(a.facts.path) : 0))[0];
    let sinceDate: string | undefined;
    let due: string | undefined;
    for (const c of copies) {
      sinceDate = minDate(sinceDate, c.task.added);
      due = due ?? c.task.due;
    }
    if (!sinceDate) for (const c of copies) if (c.kind !== 'daily') sinceDate = minDate(sinceDate, c.facts.created);
    if (!sinceDate) for (const c of copies) sinceDate = minDate(sinceDate, c.facts.created);
    const v = byProject.get(project) ?? general;
    // TASKS.md has the tidiest wording; a meeting note's line can carry a transcript timestamp.
    const words = (copies.find((c) => c.kind === 'tasks') ?? link).task.text.replace(/\s*\(\d{1,2}:\d{2}(:\d{2})?\)\s*$/, '');
    v.tasks.push({
      text: words,
      raw: link.task.raw,
      path: link.facts.path,
      line: link.task.line,
      noteTitle: link.kind === 'tasks' ? 'TASKS' : titleOf(link.facts),
      due,
      since: sinceDate,
      copies: copies.map((c) => ({ path: c.facts.path, line: c.task.line })),
    });
  }

  for (const v of byProject.values()) {
    // Oldest first; undated last; then by file and line so the order never jumps.
    v.tasks.sort((a, b) => {
      if (a.since && b.since && a.since !== b.since) return a.since < b.since ? -1 : 1;
      if (a.since && !b.since) return -1;
      if (!a.since && b.since) return 1;
      // Same day: the one due first, then file order.
      if (a.due !== b.due) return !a.due ? 1 : !b.due ? -1 : a.due < b.due ? -1 : 1;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line;
    });
    v.recent.sort((a, b) => (a.touched === b.touched ? a.title.localeCompare(b.title) : a.touched < b.touched ? 1 : -1));
  }

  const shown = projects.filter((p) => !p.archived || opts.showArchived || p.tasks.length > 0);
  return { brain, projects: shown, general };
}

function latest(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/** How sure we are that a note is the project's overview note (0: not it). */
function overviewScore(rel: string, section: string, facts: NoteFacts): number {
  const top = rel.split('/').length === 3; // sections/<project>/<note>.md
  const file = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  let score = 0;
  if (top && facts.tags.map((t) => t.toLowerCase()).includes('overview')) score = 4;
  else if (top && file === section.toLowerCase() + '-overview.md') score = 3;
  else if (top && /overview/.test(file)) score = 2;
  if (Object.keys(facts.work).length) score += 1;
  return score;
}

/** Views for every brain, each note counted in its deepest brain only. */
export function buildViews(brains: Brain[], all: NoteFacts[], opts: BuildOptions): BrainView[] {
  const owner = (path: string) => brainFor(brains, path);
  return [...brains].sort((a, b) => a.root.localeCompare(b.root)).map((b) => buildBrainView(b, all, { ...opts, owner }));
}
