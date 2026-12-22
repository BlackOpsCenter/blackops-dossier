import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { DEFAULT_SKILLS, buildPrompt, readSkillButtons } from '../src/core/skills';
import { CHAT_NEW, CHAT_OPEN, contextKeys, registerSkillButtons, runSkill, sendToChat } from '../src/skillButtons';
import type { BrainView, ProjectView } from '../src/core/dashboard';

const mock = vscode as any;
const skill = (id: string) => DEFAULT_SKILLS.find((s) => s.id === id)!;

function project(name: string, section: string | null): ProjectView {
  return { section, name, archived: false, tasks: [], recent: [] };
}
function brainView(root: string, name: string, hasConfig = true): BrainView {
  return { brain: { root, name, projects: [], hasConfig }, projects: [project('Project Alpha', 'project-alpha')], general: project('General', null) };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete mock.config['buttons'];
  delete mock.config['sendTo'];
});

describe('reading the skill buttons setting', () => {
  it('gives the defaults when the setting is not a list', () => {
    expect(readSkillButtons(undefined)).toBe(DEFAULT_SKILLS);
    expect(readSkillButtons(DEFAULT_SKILLS).map((s) => s.id)).toEqual(['startDay', 'endDay', 'weeklyRollup', 'tidyBrain', 'logTranscript', 'drop-to-blackops', 'catchUp']);
  });

  it('keeps good entries, fills in ids and places, and drops the rest', () => {
    const out = readSkillButtons([
      { label: 'Plan sprint', prompt: 'Use the sprint skill.' },
      { label: 'No prompt' },
      'junk',
      { id: 'startDay', label: 'Morning', prompt: 'Start my day, short version.', place: 'title', send: false },
      { id: 'startDay', label: 'Twice', prompt: 'Again', place: 'nowhere' },
    ]);
    expect(out).toEqual([
      { id: 'custom1', label: 'Plan sprint', prompt: 'Use the sprint skill.', send: true, place: 'menu', newChat: false },
      { id: 'startDay', label: 'Morning', prompt: 'Start my day, short version.', send: false, place: 'title', newChat: false },
      { id: 'startDay-5', label: 'Twice', prompt: 'Again', send: true, place: 'menu', newChat: false },
    ]);
  });

  it('starts End of day in a fresh chat unless the entry says otherwise, and lets any button opt in', () => {
    expect(DEFAULT_SKILLS.filter((s) => s.newChat).map((s) => s.id)).toEqual(['endDay', 'drop-to-blackops']);
    const out = readSkillButtons([
      { id: 'endDay', label: 'End of day', prompt: 'Close the day.' },
      { id: 'endDay', label: 'Wrap up', prompt: 'Close it here.', newChat: false },
      { label: 'Fresh', prompt: 'Start over.', newChat: true },
    ]);
    expect(out.map((s) => s.newChat)).toEqual([true, false, true]);
  });

  it('keeps the manifest defaults in step with the built-in buttons', async () => {
    const manifest = (await import('../package.json')).default as any;
    expect(readSkillButtons(manifest.contributes.configuration.properties['dossier.skills.buttons'].default)).toEqual(DEFAULT_SKILLS);
  });
});

describe('building a prompt', () => {
  it('fills in the project and section', () => {
    expect(buildPrompt(skill('catchUp'), { project: 'Project Alpha', section: 'project-alpha' })).toBe(
      'Use the summarize-section skill to catch me up on the Project Alpha project (section project-alpha).',
    );
  });

  it('names the brain when there is more than one, keeping an open prompt open', () => {
    expect(buildPrompt(skill('startDay'), { brain: 'work' })).toMatch(/open tasks\. Use the brain in work\/\.$/);
    expect(buildPrompt(skill('tidyBrain'), { brain: '' })).toMatch(/Use the brain at the workspace root\.$/);
    expect(buildPrompt(skill('logTranscript'), { brain: 'work' })).toBe('Use the brain in work/. Use the log-a-transcript skill to log this transcript: ');
    expect(buildPrompt(skill('startDay'))).toBe(skill('startDay').prompt);
  });
});

describe('sending to chat', () => {
  it('opens chat in agent mode, sending or only filling the box', async () => {
    vi.spyOn(mock.commands, 'getCommands').mockResolvedValue([CHAT_OPEN]);
    const exec = vi.spyOn(mock.commands, 'executeCommand');
    expect(await sendToChat('Start my day.', true, 'Start my day')).toBe('chat');
    expect(await sendToChat('Log this: ', false, 'Log a transcript')).toBe('chat');
    expect(exec.mock.calls).toEqual([
      [CHAT_OPEN, { query: 'Start my day.', isPartialQuery: false, mode: 'agent' }],
      [CHAT_OPEN, { query: 'Log this: ', isPartialQuery: true, mode: 'agent' }],
    ]);
  });

  it('starts a fresh chat before the prompt when asked, and uses the open one where VS Code has no New Chat', async () => {
    const getCommands = vi.spyOn(mock.commands, 'getCommands').mockResolvedValue([CHAT_OPEN, CHAT_NEW]);
    const exec = vi.spyOn(mock.commands, 'executeCommand');
    expect(await sendToChat('Close the day.', true, 'End of day', true)).toBe('chat');
    expect(exec.mock.calls).toEqual([[CHAT_OPEN], [CHAT_NEW], [CHAT_OPEN, { query: 'Close the day.', isPartialQuery: false, mode: 'agent' }]]);

    exec.mockClear();
    getCommands.mockResolvedValue([CHAT_OPEN]);
    expect(await sendToChat('Close the day.', true, 'End of day', true)).toBe('chat');
    expect(exec.mock.calls).toEqual([[CHAT_OPEN, { query: 'Close the day.', isPartialQuery: false, mode: 'agent' }]]);

    exec.mockClear();
    getCommands.mockResolvedValue([CHAT_OPEN, CHAT_NEW]);
    exec.mockImplementation(async (id: any) => {
      if (id === CHAT_NEW) throw new Error('no new chat');
    });
    expect(await sendToChat('Close the day.', true, 'End of day', true)).toBe('chat');
    expect(exec.mock.calls.at(-1)).toEqual([CHAT_OPEN, { query: 'Close the day.', isPartialQuery: false, mode: 'agent' }]);
  });

  it('copies the prompt when there is no chat, when chat fails, or when the setting says so', async () => {
    const copy = vi.spyOn(mock.env.clipboard, 'writeText');
    const info = vi.spyOn(mock.window, 'showInformationMessage');
    const getCommands = vi.spyOn(mock.commands, 'getCommands').mockResolvedValue([]);
    expect(await sendToChat('A', true, 'One')).toBe('clipboard');

    getCommands.mockResolvedValue([CHAT_OPEN]);
    vi.spyOn(mock.commands, 'executeCommand').mockRejectedValueOnce(new Error('no chat'));
    expect(await sendToChat('B', true, 'Two')).toBe('clipboard');

    mock.config['sendTo'] = 'clipboard';
    expect(await sendToChat('C', true, 'Three')).toBe('clipboard');
    expect(copy.mock.calls.map((c) => c[0])).toEqual(['A', 'B', 'C']);
    expect(info.mock.calls[0][0]).toBe('Copied the "One" prompt. Paste it into your agent\'s chat.');
  });
});

describe('running a skill', () => {
  it('asks which brain only when there are several, and stops if the pick is cancelled', async () => {
    vi.spyOn(mock.commands, 'getCommands').mockResolvedValue([CHAT_OPEN]);
    const exec = vi.spyOn(mock.commands, 'executeCommand');
    const pick = vi.spyOn(mock.window, 'showQuickPick');

    await runSkill({ getViews: () => [brainView('', 'Mine'), brainView('', 'Plain', false)] }, skill('endDay'));
    expect(pick).not.toHaveBeenCalled();
    expect((exec.mock.calls[0][1] as any).query).toBe(skill('endDay').prompt);

    const two = { getViews: () => [brainView('work', 'Work'), brainView('home', 'Home')] };
    pick.mockResolvedValueOnce({ label: 'Home', root: 'home' });
    await runSkill(two, skill('endDay'));
    expect((exec.mock.calls[1][1] as any).query).toMatch(/Use the brain in home\/\.$/);

    pick.mockResolvedValueOnce(undefined);
    expect(await runSkill(two, skill('endDay'))).toBeUndefined();
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('runs Catch me up on the project it was opened on', async () => {
    vi.spyOn(mock.commands, 'getCommands').mockResolvedValue([CHAT_OPEN]);
    const exec = vi.spyOn(mock.commands, 'executeCommand');
    const views = [brainView('work', 'Work'), brainView('home', 'Home')];
    await runSkill({ getViews: () => views }, skill('catchUp'), { brain: views[1], project: views[1].projects[0] });
    expect((exec.mock.calls[0][1] as any).query).toBe(
      'Use the summarize-section skill to catch me up on the Project Alpha project (section project-alpha). Use the brain in home/.',
    );
  });
});

describe('panel wiring', () => {
  it('shows a built-in button only while the setting has it', () => {
    expect(contextKeys(DEFAULT_SKILLS)).toEqual({
      'dossier.skills.startDay': true,
      'dossier.skills.endDay': true,
      'dossier.skills.weeklyRollup': true,
      'dossier.skills.tidyBrain': true,
      'dossier.skills.logTranscript': true,
      'dossier.skills.drop-to-blackops': true,
      'dossier.skills.catchUp': true,
      'dossier.skills.moreOnProject': false,
    });
    const keys = contextKeys(readSkillButtons([{ label: 'Risks', prompt: 'List the risks on {project}.', place: 'project' }]));
    expect(keys['dossier.skills.startDay']).toBe(false);
    expect(keys['dossier.skills.moreOnProject']).toBe(true);
  });

  it('registers a command for each button the manifest names, and the commands run', async () => {
    const handlers = new Map<string, (...a: any[]) => unknown>();
    vi.spyOn(mock.commands, 'registerCommand').mockImplementation((id: any, fn: any) => {
      handlers.set(id, fn);
      return { dispose() {} };
    });
    vi.spyOn(mock.workspace, 'onDidChangeConfiguration').mockReturnValue({ dispose() {} });
    vi.spyOn(mock.commands, 'getCommands').mockResolvedValue([CHAT_OPEN]);
    const exec = vi.spyOn(mock.commands, 'executeCommand');
    const views = [brainView('', 'Mine')];
    registerSkillButtons({ subscriptions: [] } as any, { getViews: () => views });

    const manifest = (await import('../package.json')).default as any;
    const declared = manifest.contributes.commands.map((c: any) => c.command).filter((c: string) => c.startsWith('dossier.skills.'));
    expect([...handlers.keys()].sort()).toEqual(declared.sort());
    for (const item of [...manifest.contributes.menus['view/title'], ...manifest.contributes.menus['view/item/context']]) {
      if (item.command.startsWith('dossier.work.')) continue; // the panel's edit buttons, tested in work.test.ts
      if (item.command === 'dossier.openBrainGraph') continue; // the Brain Graph, tested in graph.test.ts
      if (item.command === 'dossier.dropToBlackOps') continue; // one-way drop, tested in drop.test.ts
      expect(declared.concat('dossier.projects.refresh')).toContain(item.command);
    }

    await handlers.get('dossier.skills.startDay')!();
    await handlers.get('dossier.skills.catchUp')!({ kind: 'project', brain: views[0], project: views[0].projects[0] });
    const sent = exec.mock.calls.filter((c) => c[0] === CHAT_OPEN).map((c) => (c[1] as any).query);
    expect(sent).toEqual([skill('startDay').prompt, buildPrompt(skill('catchUp'), { project: 'Project Alpha', section: 'project-alpha' })]);
    expect(exec.mock.calls.filter((c) => c[0] === 'setContext')).toHaveLength(8);
  });
});
