import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BrainView } from './core/dashboard';
import { repoKey, repoWebUrl, shortRepoText } from './core/gitRemote';
import {
  CONFIG_FILE,
  buildCodeWorkspace,
  codeWorkspaceName,
  configToJson,
  hasLogin,
  parseWorkspaceConfig,
  repoDir,
  starterConfig,
  type ParsedConfig,
  type PathContext,
  type RepoCandidate,
} from './core/workspace';
import { expandHome, findRepos, type LocalRepo } from './gitRepos';
import type { ProjectsModel } from './projectsView';
import { workRepoMode } from './vaultIndex';

/**
 * Work repo mode: the repos a brain's work happens in, listed in the brain's
 * `dossier.workspace.json` and opened beside it in one window. Off unless
 * `dossier.workspace.enabled` is set, which the generated workspace does.
 */

export const MODE_KEY = 'dossier.workspaceMode';

export function registerWorkRepos(context: vscode.ExtensionContext, model: ProjectsModel): void {
  const setKey = () => void vscode.commands.executeCommand('setContext', MODE_KEY, workRepoMode());
  setKey();
  const repos = new WorkRepos(model);
  const watcher = vscode.workspace.createFileSystemWatcher(`**/${CONFIG_FILE}`);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('dossier.workspace.enabled') && setKey()),
    vscode.commands.registerCommand('dossier.workspace.setUp', () => repos.setUp()),
    vscode.commands.registerCommand('dossier.workspace.open', () => repos.openWorkspace()),
    watcher,
    watcher.onDidChange((u) => repos.refreshOpenWorkspace(u)),
    watcher.onDidCreate((u) => repos.refreshOpenWorkspace(u)),
  );
}

interface BrainPick {
  view: BrainView;
  /** The brain's folder. */
  dir: vscode.Uri;
}

export class WorkRepos {
  constructor(private readonly model: ProjectsModel) {}

  /** Brains with a brain.json on disk in this window. */
  private brains(): BrainPick[] {
    const out: BrainPick[] = [];
    for (const view of this.model.getViews()) {
      if (!view.brain.hasConfig) continue;
      const file = this.model.uriOf((view.brain.root ? view.brain.root + '/' : '') + 'brain.json');
      if (file && file.scheme === 'file') out.push({ view, dir: vscode.Uri.file(path.dirname(file.fsPath)) });
    }
    return out;
  }

  private async pickBrain(placeHolder: string, filter?: (b: BrainPick) => boolean): Promise<BrainPick | undefined> {
    await this.model.whenReady();
    const all = this.brains().filter(filter ?? (() => true));
    if (all.length <= 1) return all[0];
    const pick = await vscode.window.showQuickPick(
      all.map((b) => ({ label: b.view.brain.name, description: b.view.brain.root || 'workspace root', b })),
      { placeHolder },
    );
    return pick?.b;
  }

  private pathContext(brainDir: string): PathContext {
    const c = vscode.workspace.getConfiguration('dossier.workspace');
    return {
      brainDir,
      cloneRootSetting: c.get<string>('cloneRoot', ''),
      paths: c.get<Record<string, string>>('paths', {}),
      expand: expandHome,
    };
  }

  private async readConfig(brainDir: vscode.Uri): Promise<ParsedConfig | null> {
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(brainDir, CONFIG_FILE));
      return parseWorkspaceConfig(new TextDecoder().decode(bytes));
    } catch {
      return null;
    }
  }

  private async openConfig(brainDir: vscode.Uri): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(brainDir, CONFIG_FILE));
    await vscode.window.showTextDocument(doc, { preview: false });
  }

  // --- Set Up Work Repos -----------------------------------------------------

  /** Write a first dossier.workspace.json from the brain's projects and the clones on this machine. */
  async setUp(): Promise<void> {
    const brain = await this.pickBrain('Which brain are the work repos for?');
    if (!brain) {
      if (!this.brains().length) void vscode.window.showInformationMessage('Work repos belong to a brain. Open a folder with a brain.json first.');
      return;
    }
    const existing = await this.readConfig(brain.dir);
    if (existing) {
      await this.openConfig(brain.dir);
      const n = existing.config?.repos.length ?? 0;
      const said = existing.problems.length
        ? `${CONFIG_FILE} has ${existing.problems.length === 1 ? 'a problem' : `${existing.problems.length} problems`}: ${existing.problems[0]}`
        : `${brain.view.brain.name} already lists ${n} work ${n === 1 ? 'repo' : 'repos'}. Change them in ${CONFIG_FILE}.`;
      const open = 'Open Work Workspace';
      if ((await vscode.window.showInformationMessage(said, ...(existing.problems.length ? [] : [open]))) === open) await this.openWorkspace(brain);
      return;
    }

    const candidates = await this.candidates(brain);
    let picked: RepoCandidate[] = [];
    if (candidates.length) {
      const items = candidates.map((c) => ({
        label: `$(repo) ${c.url ? shortRepoText('Repo', c.url, this.model.settings.gitHost) : path.basename(c.dir!)}`,
        description: [c.project ? `project ${c.project}` : '', c.branch ? `on ${c.branch}` : '', c.dir ? '' : 'not cloned here'].filter(Boolean).join(' · '),
        detail: c.dir,
        picked: Boolean(c.project) || Boolean(c.open),
        c,
      }));
      const chosen = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        title: `Work repos for ${brain.view.brain.name}`,
        placeHolder: 'Pick the repos to open beside this brain. You can add more to the file later.',
      });
      if (!chosen) return;
      picked = chosen.map((i) => i.c);
    }

    const { config, paths } = starterConfig(picked, { home: os.homedir() });
    const file = vscode.Uri.joinPath(brain.dir, CONFIG_FILE);
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(configToJson(config)));
    if (Object.keys(paths).length) {
      // Clones outside the clone root: their folders are this machine's, so they go in user settings, not the brain.
      const c = vscode.workspace.getConfiguration('dossier.workspace');
      await c.update('paths', { ...c.get<Record<string, string>>('paths', {}), ...paths }, vscode.ConfigurationTarget.Global);
    }
    await this.openConfig(brain.dir);

    const n = config.repos.length;
    const open = 'Open Work Workspace';
    const msg = n
      ? `Saved ${n} work ${n === 1 ? 'repo' : 'repos'} in ${CONFIG_FILE}. Set each repo's branch there, then open the work workspace.`
      : `Made ${CONFIG_FILE} with no repos yet. Add your repos to it, then open the work workspace.`;
    if ((await vscode.window.showInformationMessage(msg, ...(n ? [open] : []))) === open) await this.openWorkspace(brain);
  }

  /** Repos to offer: each project's repo, and the clones in this window and the repo folders. */
  private async candidates(brain: BrainPick): Promise<(RepoCandidate & { open?: boolean })[]> {
    const host = this.model.settings.gitHost;
    const openDirs = new Set(
      (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => path.normalize(f.uri.fsPath)),
    );
    const brainDir = path.normalize(brain.dir.fsPath);
    const search = [...openDirs].filter((d) => d !== brainDir);
    for (const f of this.model.settings.repoFolders) {
      const p = expandHome(f);
      search.push(path.isAbsolute(p) ? p : path.resolve(brainDir, p));
    }
    const clones: LocalRepo[] = (await findRepos([...new Set(search)], host)).filter((r) => {
      const d = path.normalize(r.dir);
      return d !== brainDir && !brainDir.startsWith(d + path.sep);
    });

    const out: (RepoCandidate & { open?: boolean })[] = [];
    const used = new Set<LocalRepo>();
    for (const p of brain.view.projects) {
      if (!p.section || !p.work) continue;
      p.work.repo.forEach((repo, i) => {
        const key = repoKey(repo, host);
        const clone = clones.find((c) => c.url && repoKey(c.url, host) === key);
        if (clone) used.add(clone);
        const url = clone?.remote && !hasLogin(clone.remote) ? clone.remote : (repoWebUrl(repo, host) ?? (hasLogin(repo) ? undefined : repo));
        out.push({ dir: clone?.dir, url, branch: p.work!.branch[i] ?? p.work!.branch[0] ?? clone?.branch, project: p.section!, open: clone ? openDirs.has(path.normalize(clone.dir)) : false });
      });
    }
    for (const c of clones) {
      if (used.has(c)) continue;
      out.push({ dir: c.dir, url: c.remote && !hasLogin(c.remote) ? c.remote : c.url, branch: c.branch, open: openDirs.has(path.normalize(c.dir)) });
    }
    return out;
  }

  // --- Open Work Workspace ---------------------------------------------------

  /** Write <brain>.code-workspace beside the brain, with each cloned repo, and open it. */
  async openWorkspace(given?: BrainPick): Promise<void> {
    const brain = given ?? (await this.pickBrain('Which brain\'s work workspace?'));
    if (!brain) {
      if (!this.brains().length) void vscode.window.showInformationMessage('Work repos belong to a brain. Open a folder with a brain.json first.');
      return;
    }
    const parsed = await this.readConfig(brain.dir);
    if (!parsed) {
      const setUp = 'Set Up Work Repos';
      if ((await vscode.window.showInformationMessage(`${brain.view.brain.name} has no ${CONFIG_FILE} yet.`, setUp)) === setUp) await this.setUp();
      return;
    }
    if (!parsed.config) {
      await this.openConfig(brain.dir);
      void vscode.window.showErrorMessage(`${CONFIG_FILE} can't be read: ${parsed.problems[0]}`);
      return;
    }
    const written = await this.writeWorkspace(brain, parsed);
    if (!written) return;
    const { file, missing } = written;
    if (missing.length) {
      void vscode.window.showWarningMessage(
        `${missing.length === 1 ? `${missing[0]} isn't` : `${missing.join(', ')} aren't`} cloned where ${CONFIG_FILE} says, so the workspace leaves ${missing.length === 1 ? 'it' : 'them'} out for now.`,
      );
    }
    if (parsed.problems.length) void vscode.window.showWarningMessage(`${CONFIG_FILE}: ${parsed.problems.join(' ')}`);
    if (vscode.workspace.workspaceFile?.fsPath === file.fsPath) {
      void vscode.window.showInformationMessage('This window is the work workspace; its folders are up to date.');
      return;
    }
    const here = 'Open Here';
    const beside = 'New Window';
    const choice = await vscode.window.showInformationMessage(`Work workspace saved as ${path.basename(file.fsPath)}.`, here, beside);
    if (choice) await vscode.commands.executeCommand('vscode.openFolder', file, { forceNewWindow: choice === beside });
  }

  /** Write the .code-workspace file; null when it couldn't be written. */
  private async writeWorkspace(brain: BrainPick, parsed: ParsedConfig): Promise<{ file: vscode.Uri; missing: string[] } | null> {
    const config = parsed.config!;
    const brainDir = path.normalize(brain.dir.fsPath);
    const ctx = this.pathContext(brainDir);
    const present: { name: string; dir: string }[] = [];
    const missing: string[] = [];
    for (const r of config.repos) {
      const dir = repoDir(r, config, ctx);
      if (fs.existsSync(dir)) present.push({ name: r.id, dir });
      else missing.push(r.id);
    }
    const fileDir = path.dirname(brainDir);
    const file = vscode.Uri.file(path.join(fileDir, codeWorkspaceName(brainDir)));
    const text = buildCodeWorkspace({ name: brain.view.brain.name, dir: brainDir }, present, fileDir);
    try {
      await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(text));
    } catch (e) {
      void vscode.window.showErrorMessage(`Couldn't write ${file.fsPath}: ${(e as Error).message}`);
      return null;
    }
    return { file, missing };
  }

  /** When this window is a brain's work workspace and its config changes, keep the folders in step. */
  async refreshOpenWorkspace(configUri: vscode.Uri): Promise<void> {
    if (!workRepoMode() || configUri.scheme !== 'file') return;
    const brainDir = path.dirname(configUri.fsPath);
    const target = path.join(path.dirname(brainDir), codeWorkspaceName(brainDir));
    if (vscode.workspace.workspaceFile?.fsPath !== target) return;
    const brain = this.brains().find((b) => path.normalize(b.dir.fsPath) === path.normalize(brainDir));
    const parsed = brain ? await this.readConfig(brain.dir) : null;
    if (!brain || !parsed?.config) return;
    await this.writeWorkspace(brain, parsed);
  }
}
