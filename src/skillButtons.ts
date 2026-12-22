import * as vscode from 'vscode';
import { DEFAULT_SKILLS, buildPrompt, readSkillButtons, type SkillButton } from './core/skills';
import type { BrainView, ProjectView } from './core/dashboard';

/** VS Code's command that opens Copilot Chat, optionally with a prompt. */
export const CHAT_OPEN = 'workbench.action.chat.open';
/** VS Code's command that starts a fresh chat session in place of the open one. */
export const CHAT_NEW = 'workbench.action.chat.newChat';

/** The built-in buttons that have a command of their own. */
export const FIXED: Record<string, string> = {
  startDay: 'dossier.skills.startDay',
  endDay: 'dossier.skills.endDay',
  weeklyRollup: 'dossier.skills.weeklyRollup',
  tidyBrain: 'dossier.skills.tidyBrain',
  logTranscript: 'dossier.skills.logTranscript',
  'drop-to-blackops': 'dossier.skills.dropToBlackOps',
  catchUp: 'dossier.skills.catchUp',
};

export interface BrainSource {
  getViews(): BrainView[];
}

export interface ProjectTarget {
  brain: BrainView;
  project: ProjectView;
}

export function skillButtons(): SkillButton[] {
  return readSkillButtons(vscode.workspace.getConfiguration('dossier.skills').get('buttons', DEFAULT_SKILLS));
}

/**
 * Open chat in agent mode with the prompt, sent at once or left for the user to finish.
 * With newChat, start a fresh chat first; where VS Code has no New Chat command, the open chat is used.
 * Without a chat (no Copilot, or the setting says so), copy the prompt instead.
 */
export async function sendToChat(text: string, send: boolean, label: string, newChat = false): Promise<'chat' | 'clipboard'> {
  const target = vscode.workspace.getConfiguration('dossier.skills').get<string>('sendTo', 'chat');
  if (target !== 'clipboard') {
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes(CHAT_OPEN)) {
      try {
        if (newChat && commands.includes(CHAT_NEW)) {
          try {
            // Show the Chat view first so New Chat clears it, not an inline chat that had focus last.
            await vscode.commands.executeCommand(CHAT_OPEN);
            await vscode.commands.executeCommand(CHAT_NEW);
          } catch {
            // No fresh chat: the prompt goes to the open one.
          }
        }
        await vscode.commands.executeCommand(CHAT_OPEN, { query: text, isPartialQuery: !send, mode: 'agent' });
        return 'chat';
      } catch {
        // Chat is there but wouldn't open: fall back to the clipboard.
      }
    }
  }
  await vscode.env.clipboard.writeText(text);
  void vscode.window.showInformationMessage(`Copied the "${label}" prompt. Paste it into your agent's chat.`);
  return 'clipboard';
}

const configured = (source: BrainSource) => source.getViews().filter((v) => v.brain.hasConfig);

/** Which brain a button is for: none to name with one brain, a pick with several, null if the pick is cancelled. */
async function pickBrain(source: BrainSource): Promise<string | undefined | null> {
  const brains = configured(source);
  if (brains.length <= 1) return undefined;
  const pick = await vscode.window.showQuickPick(
    brains.map((v) => ({ label: v.brain.name, description: v.brain.root || 'workspace root', root: v.brain.root })),
    { placeHolder: 'Which brain?' },
  );
  return pick ? pick.root : null;
}

/** Build the button's prompt for its brain (and project) and send it. */
export async function runSkill(source: BrainSource, skill: SkillButton, target?: ProjectTarget): Promise<'chat' | 'clipboard' | undefined> {
  let brain: string | undefined;
  if (target) {
    brain = configured(source).length > 1 ? target.brain.brain.root : undefined;
  } else {
    const picked = await pickBrain(source);
    if (picked === null) return undefined;
    brain = picked;
  }
  const text = buildPrompt(skill, { project: target?.project.name, section: target?.project.section ?? undefined, brain });
  return sendToChat(text, skill.send, skill.label, skill.newChat);
}

async function pickSkill(list: SkillButton[], placeHolder: string): Promise<SkillButton | undefined> {
  if (!list.length) {
    void vscode.window.showInformationMessage('No skill buttons here. Add some in the dossier.skills.buttons setting.');
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(list.map((s) => ({ label: s.label, detail: s.prompt, skill: s })), { placeHolder });
  return pick?.skill;
}

/** Context keys that show each built-in button only while the setting still has it. */
export function contextKeys(buttons: SkillButton[]): Record<string, boolean> {
  const keys: Record<string, boolean> = {};
  for (const id of Object.keys(FIXED)) keys[`dossier.skills.${id}`] = buttons.some((b) => b.id === id);
  keys['dossier.skills.moreOnProject'] = buttons.some((b) => b.place === 'project' && b.id !== 'catchUp');
  return keys;
}

function isProject(node: unknown): node is ProjectTarget & { kind: 'project' } {
  const n = node as { kind?: string; project?: ProjectView } | undefined;
  return n?.kind === 'project' && !!n.project && n.project.section !== null;
}

export function registerSkillButtons(context: vscode.ExtensionContext, source: BrainSource): void {
  const updateKeys = () => {
    for (const [key, value] of Object.entries(contextKeys(skillButtons()))) void vscode.commands.executeCommand('setContext', key, value);
  };
  updateKeys();

  const byId = (id: string) => skillButtons().find((s) => s.id === id);
  const general = () => skillButtons().filter((s) => s.place !== 'project');

  for (const [id, command] of Object.entries(FIXED)) {
    if (id === 'catchUp') continue;
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async () => {
        const skill = byId(id) ?? (await pickSkill(general(), 'Run a skill in chat'));
        if (skill) await runSkill(source, skill);
      }),
    );
  }

  const onProject = async (node: unknown, skill: SkillButton | undefined) => {
    if (!isProject(node)) {
      void vscode.window.showInformationMessage('Right-click a project in the Projects panel to run this on it.');
      return;
    }
    if (skill) await runSkill(source, skill, node);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('dossier.skills.run', async () => {
      const skill = await pickSkill(general(), 'Run a skill in chat');
      if (skill) await runSkill(source, skill);
    }),
    vscode.commands.registerCommand(FIXED.catchUp, (node: unknown) => onProject(node, byId('catchUp'))),
    vscode.commands.registerCommand('dossier.skills.runOnProject', async (node: unknown) => {
      if (!isProject(node)) return onProject(node, undefined);
      const skill = await pickSkill(skillButtons().filter((s) => s.place === 'project'), `Run a skill on ${node.project.name}`);
      await onProject(node, skill);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('dossier.skills') && updateKeys()),
  );
}
