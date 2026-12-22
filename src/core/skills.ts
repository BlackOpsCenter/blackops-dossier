/** Skill buttons: a label and a prompt that asks the agent in chat to run one of the brain's skills. */

export type SkillPlace = 'title' | 'menu' | 'project';

export interface SkillButton {
  /** Stable id. The built-in buttons use startDay, endDay, weeklyRollup, tidyBrain, logTranscript, drop-to-blackops and catchUp. */
  id: string;
  label: string;
  /** The text sent to chat. {project}, {section} and {brain} are filled in. */
  prompt: string;
  /** Send at once, or only fill the chat box so the user can finish the prompt. */
  send: boolean;
  /** Where the button shows: the panel's title bar, its ... menu, or a project's right-click menu. */
  place: SkillPlace;
  /** Start a fresh chat for the prompt instead of adding it to the chat that's open. */
  newChat: boolean;
}

export const DEFAULT_SKILLS: SkillButton[] = [
  { id: 'startDay', label: 'Start my day', prompt: "Use the daily-note skill to start my day: open today's daily note with my focus and open tasks.", send: true, place: 'title', newChat: false },
  { id: 'endDay', label: 'End of day', prompt: "Use the daily-note skill to close today's daily note and file what its log holds.", send: true, place: 'title', newChat: true },
  { id: 'weeklyRollup', label: 'Weekly rollup', prompt: "Use the weekly-rollup skill to write this week's rollup.", send: true, place: 'menu', newChat: false },
  { id: 'tidyBrain', label: 'Tidy brain', prompt: 'Use the tidy-brain skill to check this brain and fix what can be fixed.', send: true, place: 'menu', newChat: false },
  { id: 'logTranscript', label: 'Log a transcript', prompt: 'Use the log-a-transcript skill to log this transcript: ', send: false, place: 'menu', newChat: false },
  {
    id: 'drop-to-blackops',
    label: 'Drop to BlackOps',
    prompt:
      'Draft a sanitized note I can drop one-way to my personal BlackOps brain. Before you write it, strip company names, client names, internal URLs, tickets, and proprietary code snippets. Show me the draft and stop. Do not send it anywhere. I will review it, then run Dossier: Drop to BlackOps.',
    send: true,
    place: 'menu',
    newChat: true,
  },
  { id: 'catchUp', label: 'Catch me up', prompt: 'Use the summarize-section skill to catch me up on the {project} project (section {section}).', send: true, place: 'project', newChat: false },
];

const PLACES: SkillPlace[] = ['title', 'menu', 'project'];

/**
 * Read the dossier.skills.buttons setting. Entries without a label or prompt are dropped;
 * anything that isn't a list gives the defaults. An entry may reuse a built-in id to change
 * that button's prompt. Without its own newChat, End of day and Drop to BlackOps start a fresh chat and the rest don't.
 */
export function readSkillButtons(raw: unknown): SkillButton[] {
  if (!Array.isArray(raw)) return DEFAULT_SKILLS;
  const out: SkillButton[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') return;
    const e = entry as Record<string, unknown>;
    const label = typeof e.label === 'string' ? e.label.trim() : '';
    const prompt = typeof e.prompt === 'string' ? e.prompt : '';
    if (!label || !prompt.trim()) return;
    let id = typeof e.id === 'string' && e.id.trim() ? e.id.trim() : `custom${i + 1}`;
    if (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const place = PLACES.includes(e.place as SkillPlace) ? (e.place as SkillPlace) : 'menu';
    const newChat = typeof e.newChat === 'boolean' ? e.newChat : id === 'endDay' || id === 'drop-to-blackops';
    out.push({ id, label, prompt, send: e.send !== false, place, newChat });
  });
  return out;
}

export interface PromptContext {
  /** The project's name and section, for buttons on a project. */
  project?: string;
  section?: string;
  /** The brain folder, relative to the workspace ('' for the workspace root), when the workspace holds more than one brain. */
  brain?: string;
}

/** Fill in {project}, {section} and {brain}, and name the brain when there is more than one. */
export function buildPrompt(skill: SkillButton, ctx: PromptContext = {}): string {
  let text = skill.prompt
    .replace(/\{project\}/g, ctx.project ?? '')
    .replace(/\{section\}/g, ctx.section ?? '')
    .replace(/\{brain\}/g, ctx.brain === undefined ? '' : ctx.brain || '.');
  if (ctx.brain !== undefined && !skill.prompt.includes('{brain}')) {
    const note = ctx.brain ? `Use the brain in ${ctx.brain}/.` : 'Use the brain at the workspace root.';
    // A prompt left open for the user to finish keeps its open end.
    text = skill.send ? `${text.trimEnd()} ${note}` : `${note} ${text}`;
  }
  return text;
}
