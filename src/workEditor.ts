import * as vscode from 'vscode';
import * as path from 'path';
import { holdsNestedValue, setFieldEdit } from './core/frontmatter';
import { titleOf, type BrainView, type ProjectView, type WorkField } from './core/dashboard';
import { repoKey, repoWebUrl, shortRepoText } from './core/gitRemote';
import { isoDate } from './core/tasks';
import { expandHome, findRepos, localBranches, remoteBranches, type LocalRepo } from './gitRepos';
import type { ProjectsModel, Node } from './projectsView';
import type { VaultIndex } from './vaultIndex';

/**
 * Editing "Where work lives" from the Projects panel: repo, branch, PR and key
 * notes, written to the frontmatter of the project's overview note. Repos and
 * branches are offered from local clones and the server (by git, with the
 * machine's own login); anything can be typed instead.
 */

type FieldNode = Extract<Node, { kind: 'field' }>;
type KeyNoteNode = Extract<Node, { kind: 'keynote' }>;
type EditNode = FieldNode | KeyNoteNode;

const LABELS: Record<WorkField, string> = { repo: 'repo', branch: 'branch', pr: 'PR', key_notes: 'key note' };

export function registerWorkEditing(context: vscode.ExtensionContext, model: ProjectsModel, vault: VaultIndex): void {
  const editor = new WorkEditor(model, vault);
  context.subscriptions.push(
    vscode.commands.registerCommand('dossier.work.edit', (node: EditNode) => editor.edit(node)),
    vscode.commands.registerCommand('dossier.work.addKeyNote', (node: EditNode | Extract<Node, { kind: 'group' }>) => editor.add(node.kind === 'field' && node.field !== 'key_notes' ? { ...node, field: 'key_notes' } : node)),
    vscode.commands.registerCommand('dossier.work.addAnother', (node: EditNode) => editor.add(node)),
    vscode.commands.registerCommand('dossier.work.remove', (node: EditNode) => editor.remove(node)),
  );
}

export class WorkEditor {
  constructor(private readonly model: ProjectsModel, private readonly vault: VaultIndex) {}

  private get host(): string {
    return this.model.settings.gitHost;
  }

  /** Change one value: the row's own, or set it when it's "not set". */
  async edit(node: EditNode): Promise<void> {
    if (!node) return;
    const field: WorkField = node.kind === 'keynote' ? 'key_notes' : node.field;
    const values = this.values(node.project, field);
    const current = node.kind === 'keynote' ? node.raw : node.value;
    const picked = await this.pick(field, node.brain, node.project, current, node.index);
    if (picked === undefined || picked === current) return;
    const next = [...values];
    if (current !== undefined && node.index < next.length) next[node.index] = picked;
    else next.push(picked);
    await this.write(node.brain, node.project, field, dedupe(next));
  }

  /** Add another value: a key note from the group or a key note row, another repo, branch or PR from its row. */
  async add(node: EditNode | Extract<Node, { kind: 'group' }>): Promise<void> {
    if (!node) return;
    const field: WorkField = node.kind === 'field' ? node.field : 'key_notes';
    const picked = await this.pick(field, node.brain, node.project, undefined, this.values(node.project, field).length);
    if (picked === undefined) return;
    await this.write(node.brain, node.project, field, dedupe([...this.values(node.project, field), picked]));
  }

  /** Remove one value, with an Undo button. */
  async remove(node: EditNode): Promise<void> {
    if (!node) return;
    const field: WorkField = node.kind === 'keynote' ? 'key_notes' : node.field;
    const values = this.values(node.project, field);
    const current = node.kind === 'keynote' ? node.raw : node.value;
    if (current === undefined) return;
    const next = values.filter((v, i) => !(i === node.index && v === current));
    const where = await this.write(node.brain, node.project, field, next);
    if (!where) return;
    const shown = node.kind === 'keynote' ? node.text ?? node.target : shortRepoText(node.label, current, this.host);
    const undo = await vscode.window.showInformationMessage(`Removed ${LABELS[field]} ${shown} from ${where}.`, 'Undo');
    if (undo === 'Undo') await this.write(node.brain, node.project, field, values);
  }

  private values(project: ProjectView, field: WorkField): string[] {
    const w = project.work;
    if (!w) return [];
    return [...(field === 'key_notes' ? w.keyNotes : w[field])];
  }

  private pick(field: WorkField, brain: BrainView, project: ProjectView, current: string | undefined, index: number): Promise<string | undefined> {
    switch (field) {
      case 'repo':
        return this.pickRepo(project, current);
      case 'branch':
        return this.pickBranch(project, current, index);
      case 'pr':
        return this.askPr(project, current);
      case 'key_notes':
        return this.pickKeyNote(brain, project, current);
    }
  }

  // --- Repo ----------------------------------------------------------------

  /** Folders to look for clones in: the workspace's, then dossier.projects.repoFolders. */
  private searchFolders(): string[] {
    const ws = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
    const base = ws[0];
    const extra = this.model.settings.repoFolders.map((f) => {
      const p = expandHome(f);
      return path.isAbsolute(p) || !base ? p : path.join(base, p);
    });
    return [...new Set([...ws, ...extra])];
  }

  private async pickRepo(project: ProjectView, current: string | undefined): Promise<string | undefined> {
    const host = this.host;
    const currentKey = current ? repoKey(current, host) : undefined;
    const items = findRepos(this.searchFolders(), host).then((repos) =>
      repos
        .filter((r) => r.url)
        .map<ValueItem>((r) => ({
          label: `$(repo) ${shortRepoText('Repo', r.url!, host)}`,
          description: [repoKey(r.url!, host) === currentKey ? 'current' : '', r.branch ? `on ${r.branch}` : '', hostName(r.url!)].filter(Boolean).join(' · '),
          detail: r.dir,
          value: r.url!,
        })),
    );
    const typed = await pickOrType({
      title: `Repo for ${project.name}`,
      placeholder: 'Pick a local clone, or type a repo name or URL (group/repo works too)',
      items,
      empty: 'No clones found. Type a name, or add a folder to dossier.projects.repoFolders.',
    });
    if (typed === undefined) return undefined;
    // Never write a login or token from a pasted URL into a note.
    return /:\/\/|@/.test(typed) ? repoWebUrl(typed, host) ?? stripLogin(typed) : typed.trim();
  }

  // --- Branch --------------------------------------------------------------

  private async pickBranch(project: ProjectView, current: string | undefined, index: number): Promise<string | undefined> {
    const host = this.host;
    const repos = this.values(project, 'repo');
    const repo = repos[index] ?? repos[0];
    const items = this.branchItems(repo, current);
    return pickOrType({
      title: repo ? `Branch of ${shortRepoText('Repo', repo, host)}` : `Branch for ${project.name}`,
      placeholder: repo ? 'Pick a branch, or type one' : 'Type a branch (set the repo first to list its branches)',
      items,
      empty: repo ? 'No branches found. Type one.' : 'Type a branch name.',
    });
  }

  private async branchItems(repo: string | undefined, current: string | undefined): Promise<ValueItem[]> {
    if (!repo) return [];
    const host = this.host;
    const key = repoKey(repo, host);
    const clone: LocalRepo | undefined = key ? (await findRepos(this.searchFolders(), host)).find((r) => r.url && repoKey(r.url, host) === key) : undefined;
    const remote = clone?.remote ?? repoWebUrl(repo, host);
    const [local, server] = await Promise.all([clone ? localBranches(clone.dir) : Promise.resolve({ local: [], tracked: [] }), remote ? remoteBranches(remote, clone?.dir) : Promise.resolve(null)]);
    const seen = new Set<string>();
    const out: ValueItem[] = [];
    const add = (name: string, description: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      const tags = [name === current ? 'current' : '', description].filter(Boolean).join(' · ');
      out.push({ label: `$(git-branch) ${name}`, description: tags, value: name });
    };
    if (clone?.branch) add(clone.branch, 'checked out');
    for (const b of local.local) add(b, 'local');
    for (const b of server ?? []) add(b, 'on the server');
    for (const b of local.tracked) add(b, 'last fetched');
    if (server === null && remote) out.push({ label: "$(warning) Couldn't reach the server", description: 'showing local branches only', value: '', disabled: true });
    return out;
  }

  // --- PR ------------------------------------------------------------------

  private async askPr(project: ProjectView, current: string | undefined): Promise<string | undefined> {
    const v = await vscode.window.showInputBox({
      title: `Pull or merge request for ${project.name}`,
      prompt: 'Paste the pull request or merge request URL.',
      value: current ?? '',
      ignoreFocusOut: true,
    });
    if (v === undefined || !v.trim()) return undefined;
    return stripLogin(v.trim());
  }

  // --- Key note ------------------------------------------------------------

  private async pickKeyNote(brain: BrainView, project: ProjectView, current: string | undefined): Promise<string | undefined> {
    const prefix = brain.brain.root ? brain.brain.root + '/' : '';
    const inProject = project.section ? `${prefix}sections/${project.section}/` : undefined;
    const have = new Set(this.values(project, 'key_notes').map((k) => linkTarget(k).toLowerCase()));
    const notes = [...this.vault.facts.values()]
      .filter((f) => f.path.startsWith(prefix) && canBeKeyNote(f.path.slice(prefix.length)))
      .filter((f) => f.path !== project.work?.notePath)
      .map((f) => ({ facts: f, stem: stemOf(f.path), title: titleOf(f) }))
      .filter((n) => !have.has(n.stem.toLowerCase()) || (current && linkTarget(current).toLowerCase() === n.stem.toLowerCase()))
      // This project's notes first, then the rest of the brain, each by title.
      .sort((a, b) => Number(!!inProject && !a.facts.path.startsWith(inProject)) - Number(!!inProject && !b.facts.path.startsWith(inProject)) || a.title.localeCompare(b.title));
    const items = notes.map<NoteItem>((n) => ({
      label: `$(note) ${n.title}`,
      description: n.facts.path.slice(prefix.length, n.facts.path.lastIndexOf('/')),
      link: n.title.toLowerCase() === n.stem.toLowerCase() ? `[[${n.stem}]]` : `[[${n.stem}|${n.title}]]`,
    }));
    const picked = await vscode.window.showQuickPick<NoteItem>(items, {
      title: `Key note for ${project.name}`,
      placeHolder: items.length ? 'Pick a note' : 'No other notes in this brain yet',
      matchOnDescription: true,
    });
    return picked?.link;
  }

  // --- Writing -------------------------------------------------------------

  /** Write the field to the overview note (made when missing). Returns the note's name, or undefined when it couldn't. */
  async write(brain: BrainView, project: ProjectView, field: WorkField, values: string[]): Promise<string | undefined> {
    if (!project.section) return undefined;
    const uri = project.work?.notePath ? this.model.uriOf(project.work.notePath) : await this.makeOverview(brain, project);
    if (!uri) {
      void vscode.window.showWarningMessage(`Couldn't find where to save the ${LABELS[field]} for ${project.name}.`);
      return undefined;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    if (holdsNestedValue(doc.getText(), field)) {
      void vscode.window.showWarningMessage(`${path.basename(uri.path)} keeps more than names under ${field}, so change it in the note itself.`);
      return undefined;
    }
    const wasDirty = doc.isDirty;
    const e = setFieldEdit(doc.getText(), field, values, { list: field === 'key_notes' });
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(doc.positionAt(e.start), doc.positionAt(e.end)), e.insert);
    if (!(await vscode.workspace.applyEdit(edit))) {
      void vscode.window.showWarningMessage(`Couldn't save the ${LABELS[field]} to ${path.basename(uri.path)}.`);
      return undefined;
    }
    // Save unless the note already had unsaved changes of its own.
    if (!wasDirty) await doc.save();
    const name = path.basename(uri.path);
    vscode.window.setStatusBarMessage(`Dossier: saved ${LABELS[field]} to ${name}`, 4000);
    return name;
  }

  /** sections/<project>/<project>-overview.md with the brain format's frontmatter, unless it already exists. */
  private async makeOverview(brain: BrainView, project: ProjectView): Promise<vscode.Uri | undefined> {
    const folder = this.model.folderOf(brain.brain);
    if (!folder || !project.section) return undefined;
    const uri = vscode.Uri.joinPath(folder, 'sections', project.section, `${project.section}-overview.md`);
    try {
      await vscode.workspace.fs.stat(uri);
      return uri;
    } catch {
      // Not there yet.
    }
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(overviewTemplate(project.name, project.section, isoDate(new Date()))));
    return uri;
  }
}

export function overviewTemplate(name: string, section: string, today: string): string {
  return ['---', `title: ${name} overview`, `section: ${section}`, 'tags: [project, overview]', `created: ${today}`, `updated: ${today}`, '---', '', `# ${name} overview`, ''].join('\n');
}

// ---------------------------------------------------------------------------

interface NoteItem extends vscode.QuickPickItem {
  link: string;
}

interface ValueItem extends vscode.QuickPickItem {
  value: string;
  disabled?: boolean;
}

/**
 * A QuickPick that lists `items` (loading in the background) and also takes
 * whatever is typed: the first row becomes `Use "<typed>"`.
 */
function pickOrType(opts: { title: string; placeholder: string; items: Promise<ValueItem[]>; empty: string }): Promise<string | undefined> {
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick<ValueItem>();
    qp.title = opts.title;
    qp.placeholder = opts.placeholder;
    qp.matchOnDescription = true;
    qp.ignoreFocusOut = true;
    qp.busy = true;
    let loaded: ValueItem[] = [];
    let done = false;
    const render = () => {
      const typed = qp.value.trim();
      const use: ValueItem[] = typed && !loaded.some((i) => i.value === typed) ? [{ label: `$(edit) Use "${typed}"`, value: typed, alwaysShow: true }] : [];
      const none: ValueItem[] = !qp.busy && !loaded.length && !typed ? [{ label: opts.empty, value: '', disabled: true }] : [];
      qp.items = [...use, ...loaded, ...none];
    };
    opts.items
      .then((items) => (loaded = items))
      .catch(() => (loaded = []))
      .finally(() => {
        qp.busy = false;
        if (!done) render();
      });
    qp.onDidChangeValue(render);
    qp.onDidAccept(() => {
      const item = qp.selectedItems[0];
      const value = item && !item.disabled ? item.value : qp.value.trim();
      if (!value) return;
      done = true;
      resolve(value);
      qp.hide();
    });
    qp.onDidHide(() => {
      if (!done) resolve(undefined);
      done = true;
      qp.dispose();
    });
    render();
    qp.show();
  });
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((v) => {
    const k = v.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function hostName(url: string): string {
  return url.replace(/^https?:\/\//i, '').split('/')[0];
}

/** A URL with any `user:token@` taken out. */
export function stripLogin(v: string): string {
  return v.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/\s]+@/i, '$1');
}

function stemOf(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1).replace(/\.(md|markdown)$/i, '');
}

/** `[[file|Title]]` → `file`. */
export function linkTarget(raw: string): string {
  const inner = raw.trim().replace(/^\[\[/, '').replace(/\]\]$/, '');
  return inner.split('|')[0].split('#')[0].trim();
}

/**
 * Whether a brain-relative path can be offered as a key note: not the brain's
 * own files (TASKS.md, INDEX.md, AGENTS.md...), not a daily note, and not a
 * generated section index under `index/`.
 */
export function canBeKeyNote(rel: string): boolean {
  if (/(^|\/)(TASKS|INDEX|AGENTS|CLAUDE|README)\.md$/i.test(rel)) return false;
  return !rel.startsWith('daily/') && !rel.startsWith('index/');
}
