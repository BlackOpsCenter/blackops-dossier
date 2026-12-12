import * as vscode from 'vscode';
import { NoteIndex, NoteEntry, makeExcerpt } from './core/resolve';
import { parseFrontmatter } from './core/frontmatter';
import { extractFacts, type NoteFacts } from './core/dashboard';
import { findWikiLinks, isImageTarget } from './core/wikilinks';
import { inScope } from './core/workspace';

const GLOB = '**/*.{md,markdown}';
export const EXCLUDE = '{**/node_modules/**,**/.git/**,**/.obsidian/**,**/.trash/**}';

/** Keeps a NoteIndex of every Markdown file in the workspace, by workspace-relative path. */
export class VaultIndex implements vscode.Disposable {
  readonly index = new NoteIndex();
  /** What the Projects panel needs from each note (tasks, dates, where work lives), by path. */
  readonly facts = new Map<string, NoteFacts>();
  private factKeys = new Map<string, string>();
  /** What the Brain Graph needs from each note: its tags and the notes it links to, by path. */
  readonly graphFacts = new Map<string, { tags: string[]; links: string[] }>();
  private graphKeys = new Map<string, string>();
  private uris = new Map<string, vscode.Uri>();
  private disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private fireTimer: ReturnType<typeof setTimeout> | undefined;
  private ready: Promise<void>;
  /**
   * In work repo mode, the brain folders (as URI strings) whose notes are
   * indexed, so repo READMEs and templates stay out. Null indexes everything.
   */
  private scope: string[] | null = null;

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher(GLOB);
    const brains = vscode.workspace.createFileSystemWatcher('**/brain.json');
    const rescope = () => {
      if (workRepoMode()) void this.rebuild();
    };
    this.disposables.push(
      watcher,
      watcher.onDidCreate((u) => this.readFile(u)),
      watcher.onDidChange((u) => this.readFile(u)),
      watcher.onDidDelete((u) => this.drop(u)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (isMarkdown(e.document.uri)) this.indexText(e.document.uri, e.document.getText());
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.rebuild()),
      brains,
      brains.onDidCreate(rescope),
      brains.onDidDelete(rescope),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('dossier.workspace.enabled') || e.affectsConfiguration('dossier.workspace.indexRepoDocs')) void this.rebuild();
      }),
      this.changed,
    );
    this.ready = this.rebuild();
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  async rebuild(): Promise<void> {
    this.scope = await this.readScope();
    const scope = this.scope;
    const files = (await vscode.workspace.findFiles(GLOB, EXCLUDE)).filter((u) => !scope || inScope(u.toString(), scope));
    for (const p of [...this.uris.keys()]) this.index.remove(p);
    this.uris.clear();
    this.facts.clear();
    this.factKeys.clear();
    this.graphFacts.clear();
    this.graphKeys.clear();
    await Promise.all(files.map((u) => this.readFile(u, false)));
    this.fire();
  }

  /** The brain folders to index in work repo mode, or null for every folder. */
  private async readScope(): Promise<string[] | null> {
    if (!workRepoMode() || vscode.workspace.getConfiguration('dossier.workspace').get<boolean>('indexRepoDocs', false)) return null;
    const brains = await vscode.workspace.findFiles('**/brain.json', EXCLUDE);
    if (!brains.length) return null;
    return brains.map((u) => {
      const s = u.toString();
      return s.slice(0, s.lastIndexOf('/'));
    });
  }

  /** False for a note outside the brains in work repo mode. */
  covers(uri: vscode.Uri): boolean {
    return !this.scope || inScope(uri.toString(), this.scope);
  }

  pathOf(uri: vscode.Uri): string {
    return vscode.workspace.asRelativePath(uri, (vscode.workspace.workspaceFolders?.length ?? 0) > 1).replace(/\\/g, '/');
  }

  uriOf(path: string): vscode.Uri | undefined {
    return this.uris.get(path);
  }

  notes(): NoteEntry[] {
    return this.index.all();
  }

  private async readFile(uri: vscode.Uri, fire = true): Promise<void> {
    try {
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      const text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      this.indexText(uri, text, fire);
    } catch {
      // Unreadable file: leave it out.
    }
  }

  private indexText(uri: vscode.Uri, text: string, fire = true): void {
    if (vscode.workspace.getWorkspaceFolder(uri) === undefined || !this.covers(uri)) return;
    const path = this.pathOf(uri);
    const fm = parseFrontmatter(text);
    const prev = this.index.get(path);
    const entry: NoteEntry = { path, title: fm.title, aliases: fm.aliases, excerpt: makeExcerpt(text, fm.end) };
    this.uris.set(path, uri);
    // Both run: either changing is news for whoever listens.
    const graphChanged = this.setGraphFacts(path, text, fm.tags);
    const factsChanged = this.setFacts(path, text) || graphChanged;
    if (prev && prev.title === entry.title && prev.excerpt === entry.excerpt && prev.aliases.join('\u0000') === entry.aliases.join('\u0000')) {
      if (factsChanged && fire) this.fire();
      return;
    }
    this.index.upsert(entry);
    if (fire) this.fire();
  }

  /** Store a note's facts; true when they changed. */
  private setFacts(path: string, text: string): boolean {
    const facts = extractFacts(path, text);
    const key = JSON.stringify(facts);
    if (this.factKeys.get(path) === key) return false;
    this.facts.set(path, facts);
    this.factKeys.set(path, key);
    return true;
  }

  /** Store a note's tags and outbound links; true when they changed. */
  private setGraphFacts(path: string, text: string, tags: string[]): boolean {
    const links = [...new Set(findWikiLinks(text).filter((l) => !l.embed && l.target && !isImageTarget(l.target)).map((l) => l.target))];
    const key = JSON.stringify([tags, links]);
    if (this.graphKeys.get(path) === key) return false;
    this.graphFacts.set(path, { tags, links });
    this.graphKeys.set(path, key);
    return true;
  }

  private drop(uri: vscode.Uri): void {
    const path = this.pathOf(uri);
    this.graphFacts.delete(path);
    this.graphKeys.delete(path);
    this.index.remove(path);
    this.facts.delete(path);
    this.factKeys.delete(path);
    this.uris.delete(path);
    this.fire();
  }

  private fire(): void {
    clearTimeout(this.fireTimer);
    this.fireTimer = setTimeout(() => this.changed.fire(), 250);
  }

  dispose(): void {
    clearTimeout(this.fireTimer);
    for (const d of this.disposables) d.dispose();
  }
}

/** True when `dossier.workspace.enabled` is on in this window. */
export function workRepoMode(): boolean {
  return vscode.workspace.getConfiguration('dossier.workspace').get<boolean>('enabled', false);
}

export function isMarkdown(uri: vscode.Uri): boolean {
  return /\.(md|markdown)$/i.test(uri.path);
}
