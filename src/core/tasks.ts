/**
 * Task lines in the Obsidian Tasks format:
 *   - [ ] Send the questions 📅 2026-12-01 ➕ 2026-11-26
 *   - [x] Book the kickoff ✅ 2026-11-27
 */

export const TASK_RE = /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+)\[(.)\]([ \t]|$)/;
const DONE_DATE_RE = /[ \t]*✅[ \t]*\d{4}-\d{2}-\d{2}/u;

export interface TaskInfo {
  /** Offset of the status character inside the line. */
  statusOffset: number;
  status: string;
  checked: boolean;
}

export function parseTaskLine(line: string): TaskInfo | null {
  const m = TASK_RE.exec(line);
  if (!m) return null;
  const statusOffset = m[1].length + 1;
  const status = m[2];
  return { statusOffset, status, checked: status !== ' ' };
}

export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

export interface ToggleOptions {
  today: string;
  addDoneDate: boolean;
}

/**
 * Toggle a task line. Returns the new line, or null when the line isn't a task.
 * Checking adds ` ✅ <today>` at the end (before any trailing block id `^id`);
 * unchecking removes it. Nothing else in the line changes.
 */
export function toggleTaskLine(line: string, opts: ToggleOptions): string | null {
  const info = parseTaskLine(line);
  if (!info) return null;
  const nextChecked = !info.checked;
  let out = line.slice(0, info.statusOffset) + (nextChecked ? 'x' : ' ') + line.slice(info.statusOffset + 1);
  if (!opts.addDoneDate) return out;
  if (nextChecked) {
    if (DONE_DATE_RE.test(out)) return out;
    const blockId = /(\s+\^[A-Za-z0-9-]+)\s*$/.exec(out);
    const trailing = /[ \t]*$/.exec(blockId ? out.slice(0, blockId.index) : out)![0];
    const cut = (blockId ? blockId.index : out.length) - trailing.length;
    const head = out.slice(0, cut);
    out = `${head} ✅ ${opts.today}${blockId ? blockId[1] : ''}`;
  } else {
    out = out.replace(DONE_DATE_RE, '');
  }
  return out;
}

export type DateKind = 'due' | 'done' | 'created' | 'scheduled' | 'start';
export interface TaskDate {
  kind: DateKind;
  emoji: string;
  date: string;
  /** Offsets relative to the line. */
  from: number;
  to: number;
}

const DATE_EMOJI: Record<string, DateKind> = {
  '📅': 'due',
  '🗓': 'due',
  '✅': 'done',
  '➕': 'created',
  '⏳': 'scheduled',
  '🛫': 'start',
};
const TASK_DATE_RE = /(📅|🗓️?|✅|➕|⏳|🛫)️?[ \t]*(\d{4}-\d{2}-\d{2})/gu;

export function findTaskDates(line: string): TaskDate[] {
  const out: TaskDate[] = [];
  TASK_DATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TASK_DATE_RE.exec(line))) {
    const emoji = m[1].replace('️', '');
    out.push({ kind: DATE_EMOJI[emoji] ?? 'due', emoji: m[1], date: m[2], from: m.index, to: m.index + m[0].length });
  }
  return out;
}
