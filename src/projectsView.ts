import * as vscode from 'vscode';
import { VaultIndex, EXCLUDE } from './vaultIndex';
import { gitTouched } from './gitActivity';
import { isoDate } from './core/tasks';
import { addDays, buildViews, parseBrainJson, type Brain, type BrainView, type DashTask, type ProjectView, type RecentNote } from './core/dashboard';

export const PROJECTS_VIEW = 'dossier.projects';

/** Loads brains, watches them and builds the panel's views on demand. */
export class ProjectsModel implements vscode.Disposable {
  private brains: Brain[] = [];
  private brainUris = new Map<string, vscode.Uri>();
  private touched = new Map<string, string>();
  private views: BrainView[] | null = null;
  private disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private gitTimer: ReturnType<typeof setTimeout> | undefined;
  private ready: Promise<void>;

  constructor(private readonly vault: VaultIndex) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/brain.json');
    this.disposables.push(
      watcher,
      watcher.onDidCreate(() => void this.reload()),
      watcher.onDidChange(() => void this.reload()),
      watcher.onDidDelete(() => void this.reload()),
      vault.onDidChange(() => this.invalidate()),
      vscode.workspace.onDidSaveTextDocument(() => this.scheduleGit()),
      vscode.window.onDidChangeWindowState((s) => s.focused && this.scheduleGit()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.reload()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('dossier.projects') && void this.refresh()),
      this.changed,
    );
    this.ready = this.reload();
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  get settings() {
    const c = vscode.workspace.getConfiguration('dossier.projects');
    return { recentDays: Math.max(1, c.get<number>('recentDays', 7)), showArchived: c.get<boolean>('showArchived', false) };
  }

  /** Re-read brain.json files and git, then redraw. */
  async refresh(): Promise<void> {
    await this.reload();
  }

  getViews(): BrainView[] {
    if (!this.views) {
      const { recentDays, showArchived } = this.settings;
      this.views = buildViews(this.brains, [...this.vault.facts.values()], { today: isoDate(new Date()), recentDays, touched: this.touched, showArchived });
    }
    return this.views;
  }

  uriOf(path: string): vscode.Uri | undefined {
    return this.vault.uriOf(path) ?? this.brainUris.get(path);
  }

  private invalidate(): void {
    this.views = null;
    this.changed.fire();
  }

  private async reload(): Promise<void> {
    await this.vault.whenReady();
    const files = await vscode.workspace.findFiles('**/brain.json', EXCLUDE);
    const brains: Brain[] = [];
    this.brainUris.clear();
    for (const uri of files) {
      try {
        const rel = this.vault.pathOf(uri);
        const root = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        const brain = parseBrainJson(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)), root);
        if (brain) {
          brains.push(brain);
          this.brainUris.set(rel, uri);
        }
      } catch {
        // Unreadable brain.json: leave it out.
      }
    }
    if (!brains.length) {
      const folders = vscode.workspace.workspaceFolders ?? [];
      for (const f of folders) brains.push({ root: folders.length > 1 ? f.name : '', name: f.name, projects: [], hasConfig: false });
    }
    this.brains = brains;
    await this.readTouched();
    this.invalidate();
  }

  private scheduleGit(): void {
    clearTimeout(this.gitTimer);
    this.gitTimer = setTimeout(async () => {
      await this.readTouched();
      this.invalidate();
    }, 1000);
  }

  /** Last change per note: git where the brain is in a repo, the file's date where it isn't. */
  private async readTouched(): Promise<void> {
    const { recentDays } = this.settings;
    const today = isoDate(new Date());
    const out = new Map<string, string>();
    for (const brain of this.brains) {
      const dir = this.folderOf(brain);
      const viaGit = dir && dir.scheme === 'file' ? await gitTouched(dir.fsPath, recentDays, today) : null;
      if (viaGit) {
        for (const [abs, date] of viaGit) out.set(this.vault.pathOf(vscode.Uri.file(abs)), date);
        continue;
      }
      // No git: the file's modified date, for notes only.
      const since = addDays(today, -recentDays);
      const prefix = brain.root ? brain.root + '/' : '';
      const paths = [...this.vault.facts.keys()].filter((p) => p.startsWith(prefix) && (!brain.hasConfig || p.startsWith(prefix + 'sections/')));
      await Promise.all(
        paths.map(async (p) => {
          const uri = this.vault.uriOf(p);
          if (!uri) return;
          try {
            const date = isoDate(new Date((await vscode.workspace.fs.stat(uri)).mtime));
            if (date > since) out.set(p, date);
          } catch {
            // Gone since it was indexed.
          }
        }),
      );
    }
    this.touched = out;
  }

  private folderOf(brain: Brain): vscode.Uri | undefined {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) return undefined;
    if (folders.length === 1) return brain.root ? vscode.Uri.joinPath(folders[0].uri, brain.root) : folders[0].uri;
    const [name, ...rest] = brain.root.split('/');
    const folder = folders.find((f) => f.name === name);
    return folder && (rest.length ? vscode.Uri.joinPath(folder.uri, rest.join('/')) : folder.uri);
  }

  dispose(): void {
    clearTimeout(this.gitTimer);
    for (const d of this.disposables) d.dispose();
  }
}

// ---------------------------------------------------------------------------

export type Node =
  | { kind: 'brain'; view: BrainView }
  | { kind: 'project'; brain: BrainView; project: ProjectView }
  | { kind: 'group'; group: 'tasks' | 'work' | 'recent'; brain: BrainView; project: ProjectView }
  | { kind: 'task'; task: DashTask }
  | { kind: 'field'; label: string; value?: string; icon: string; href?: string; tooltip?: string }
  | { kind: 'keynote'; target: string; from?: string }
  | { kind: 'recent'; note: RecentNote }
  | { kind: 'empty'; label: string };

export interface ViewSource {
  getViews(): BrainView[];
  uriOf(path: string): vscode.Uri | undefined;
  readonly settings: { recentDays: number };
  onDidChange: vscode.Event<void>;
}

/** The Projects panel: per project, open tasks, where work lives and recently touched notes. */
export class ProjectsTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined | void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly source: ViewSource, private readonly today: () => string = () => isoDate(new Date())) {
    source.onDidChange(() => this.changed.fire());
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      const views = this.source.getViews();
      if (views.length === 1) return this.projectsOf(views[0]);
      return views.map((view) => ({ kind: 'brain', view }));
    }
    switch (node.kind) {
      case 'brain':
        return this.projectsOf(node.view);
      case 'project': {
        const groups: Node[] = [{ kind: 'group', group: 'tasks', brain: node.brain, project: node.project }];
        if (node.project.section) groups.push({ kind: 'group', group: 'work', brain: node.brain, project: node.project });
        groups.push({ kind: 'group', group: 'recent', brain: node.brain, project: node.project });
        return groups;
      }
      case 'group':
        return this.groupChildren(node.group, node.project);
      default:
        return [];
    }
  }

  private projectsOf(view: BrainView): Node[] {
    const nodes: Node[] = view.projects.map((project) => ({ kind: 'project', brain: view, project }));
    nodes.push({ kind: 'project', brain: view, project: view.general });
    return nodes;
  }

  private groupChildren(group: 'tasks' | 'work' | 'recent', p: ProjectView): Node[] {
    if (group === 'tasks') return p.tasks.length ? p.tasks.map((task) => ({ kind: 'task', task })) : [{ kind: 'empty', label: 'No open tasks' }];
    if (group === 'recent') {
      return p.recent.length ? p.recent.map((note) => ({ kind: 'recent', note })) : [{ kind: 'empty', label: `Nothing in the last ${this.source.settings.recentDays} days` }];
    }
    const w = p.work;
    const hint = w?.notePath ? undefined : "Add repo, branch, pr and key_notes to the project's overview note.";
    const field = (label: string, icon: string, values: string[] | undefined, link: (v: string) => string | undefined): Node[] =>
      values && values.length ? values.map((v) => ({ kind: 'field', label, value: v, icon, href: link(v), tooltip: v })) : [{ kind: 'field', label, icon, tooltip: hint }];
    const keyNotes: Node[] = w?.keyNotes.length
      ? w.keyNotes.map((k) => ({ kind: 'keynote', target: k.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0].split('#')[0].trim(), from: w.notePath }))
      : [{ kind: 'field', label: 'Key notes', icon: 'note', tooltip: hint }];
    return [...field('Repo', 'repo', w?.repo, repoUrl), ...field('Branch', 'git-branch', w?.branch, () => undefined), ...field('PR', 'git-pull-request', w?.pr, webUrl), ...keyNotes];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const C = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case 'brain': {
        const item = new vscode.TreeItem(node.view.brain.name, C.Expanded);
        item.iconPath = new vscode.ThemeIcon('library');
        item.description = node.view.brain.hasConfig ? node.view.brain.root || undefined : 'no brain.json';
        return item;
      }
      case 'project': {
        const p = node.project;
        const general = p.section === null;
        const item = new vscode.TreeItem(p.name, p.archived ? C.Collapsed : C.Expanded);
        item.id = `p:${node.brain.brain.root}:${p.section ?? ''}`;
        item.iconPath = new vscode.ThemeIcon(general ? 'inbox' : p.archived ? 'archive' : 'project');
        item.description = [`${p.tasks.length} open`, `${p.recent.length} recent`, p.archived ? 'archived' : ''].filter(Boolean).join(' · ');
        item.tooltip = general ? 'Tasks and notes that belong to no project' : `${p.name} (sections/${p.section}/)`;
        item.contextValue = general ? 'general' : 'project';
        return item;
      }
      case 'group': {
        const labels = { tasks: 'Open tasks', work: 'Where work lives', recent: 'Recently touched' };
        const icons = { tasks: 'checklist', work: 'location', recent: 'history' };
        const item = new vscode.TreeItem(labels[node.group], node.group === 'recent' ? C.Collapsed : C.Expanded);
        item.id = `g:${node.brain.brain.root}:${node.project.section ?? ''}:${node.group}`;
        item.iconPath = new vscode.ThemeIcon(icons[node.group]);
        if (node.group === 'tasks') item.description = String(node.project.tasks.length);
        if (node.group === 'recent') item.description = String(node.project.recent.length);
        return item;
      }
      case 'task': {
        const t = node.task;
        const today = this.today();
        const overdue = !!t.due && t.due < today;
        const item = new vscode.TreeItem(t.text || '(empty task)', C.None);
        item.iconPath = new vscode.ThemeIcon('circle-large-outline', overdue ? new vscode.ThemeColor('list.errorForeground') : undefined);
        const parts: string[] = [];
        if (t.due) parts.push(overdue ? `overdue ${shortDate(t.due)}` : `due ${shortDate(t.due)}`);
        if (t.since) parts.push(`since ${shortDate(t.since)}`);
        if (t.noteTitle) parts.push(t.noteTitle);
        item.description = parts.join(' · ');
        const tip = new vscode.MarkdownString();
        tip.appendText(t.raw.trim());
        tip.appendMarkdown('\n\n');
        tip.appendText(t.copies.length > 1 ? `In ${t.copies.length} places: ${t.copies.map((c) => c.path).join(', ')}` : t.path);
        item.tooltip = tip;
        item.command = { command: 'dossier.projects.open', title: 'Open', arguments: [t.path, t.line] };
        return item;
      }
      case 'field': {
        const item = new vscode.TreeItem(node.label, C.None);
        item.iconPath = new vscode.ThemeIcon(node.icon, node.value ? undefined : new vscode.ThemeColor('disabledForeground'));
        item.description = node.value ? displayValue(node.label, node.value) : 'not set';
        item.tooltip = node.tooltip;
        if (node.href) item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.parse(node.href)] };
        return item;
      }
      case 'keynote': {
        const item = new vscode.TreeItem(node.target, C.None);
        item.iconPath = new vscode.ThemeIcon('note');
        item.description = 'key note';
        const from = node.from && this.source.uriOf(node.from);
        if (from) item.command = { command: 'dossier.followLink', title: 'Open', arguments: [node.target, null, from.toString()] };
        return item;
      }
      case 'recent': {
        const item = new vscode.TreeItem(node.note.title, C.None);
        item.iconPath = new vscode.ThemeIcon('file');
        item.description = relativeDay(node.note.touched, this.today());
        item.tooltip = node.note.path;
        item.command = { command: 'dossier.projects.open', title: 'Open', arguments: [node.note.path, 0] };
        return item;
      }
      case 'empty': {
        const item = new vscode.TreeItem(node.label, C.None);
        item.description = '';
        return item;
      }
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(date: string): string {
  const [, m, d] = date.split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(d)}`;
}

export function relativeDay(date: string, today: string): string {
  if (date >= today) return 'today';
  if (date === addDays(today, -1)) return 'yesterday';
  const days = Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000);
  return `${days} days ago`;
}

function webUrl(v: string): string | undefined {
  return /^https?:\/\//i.test(v) ? v : undefined;
}

/** A repo URL as given, or owner/name as a GitHub URL. */
export function repoUrl(v: string): string | undefined {
  if (/^https?:\/\//i.test(v)) return v;
  if (/^github\.com\/[\w.-]+\/[\w.-]+$/i.test(v)) return 'https://' + v;
  if (/^[\w.-]+\/[\w.-]+$/.test(v)) return 'https://github.com/' + v;
  return undefined;
}

/** Shorter text for the panel: no scheme or github.com, and "#42" for a pull request. */
export function displayValue(label: string, v: string): string {
  let s = v.replace(/^https?:\/\//i, '').replace(/^(www\.)?github\.com\//i, '').replace(/\.git$/, '');
  if (label === 'PR') s = s.replace(/\/pulls?\/(\d+).*$/, ' #$1');
  return s;
}

/** Open a note at a line (Live Preview takes over where the note was left in it). */
export async function openAt(source: { uriOf(path: string): vscode.Uri | undefined }, path: string, line: number): Promise<void> {
  const uri = source.uriOf(path);
  if (!uri) return;
  const pos = new vscode.Position(Math.max(0, line), 0);
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { preview: false, selection: new vscode.Range(pos, pos) });
}
