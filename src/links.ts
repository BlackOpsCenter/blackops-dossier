import * as vscode from 'vscode';
import * as path from 'path';
import { VaultIndex } from './vaultIndex';
import { ModeMemory, VIEW_TYPE } from './modes';
import { slugify } from './core/resolve';
import type { LinePos } from './core/protocol';

const EXCLUDE = '{**/node_modules/**,**/.git/**}';

export interface PreviewOpener {
  showPreview(uri: vscode.Uri, column: vscode.ViewColumn | undefined, cursor?: LinePos): Promise<void>;
}

/** Following links: wiki links, Markdown links and image embeds. Shared by Live Preview and the text editor. */
export class LinkOpener {
  preview!: PreviewOpener;

  constructor(private readonly vault: VaultIndex, private readonly modes: ModeMemory) {}

  async openWikiLink(target: string, subpath: string | undefined, from: vscode.Uri, side: boolean, fromPreview: boolean): Promise<void> {
    await this.vault.whenReady();
    let uri: vscode.Uri | undefined;
    if (!target) {
      uri = from;
    } else {
      const res = this.vault.index.resolve(target, this.vault.pathOf(from));
      uri = res ? this.vault.uriOf(res.note.path) : undefined;
      if (res?.ambiguous) {
        void vscode.window.setStatusBarMessage(`Vaultline: "${target}" matches ${res.candidates.length} notes; opened the nearest (${res.note.path}).`, 6000);
      }
    }
    if (!uri) {
      const choice = await vscode.window.showInformationMessage(`There's no note called "${target}" yet.`, 'Create note');
      if (choice !== 'Create note') return;
      uri = await this.createNote(target, from);
      if (!uri) return;
    }
    await this.openNote(uri, subpath, side, fromPreview);
  }

  async openHref(href: string, from: vscode.Uri, side: boolean, fromPreview: boolean): Promise<void> {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      // Only open what the user clicked; this is the editor's normal link behaviour.
      await vscode.env.openExternal(vscode.Uri.parse(href));
      return;
    }
    const [rawPath, fragment] = href.split('#', 2);
    if (!rawPath) {
      await this.openNote(from, fragment ? decodeURIComponent(fragment) : undefined, side, fromPreview);
      return;
    }
    const decoded = safeDecode(rawPath.replace(/^<|>$/g, ''));
    const base = decoded.startsWith('/') ? vscode.workspace.getWorkspaceFolder(from)?.uri ?? vscode.Uri.joinPath(from, '..') : vscode.Uri.joinPath(from, '..');
    let uri = vscode.Uri.joinPath(base, decoded.replace(/^\//, ''));
    if (!(await exists(uri)) && !/\.[a-z0-9]+$/i.test(decoded) && (await exists(uri.with({ path: uri.path + '.md' })))) uri = uri.with({ path: uri.path + '.md' });
    if (/\.(md|markdown)$/i.test(uri.path)) await this.openNote(uri, fragment ? safeDecode(fragment) : undefined, side, fromPreview);
    else await vscode.commands.executeCommand('vscode.open', uri, side ? vscode.ViewColumn.Beside : undefined);
  }

  async openNote(uri: vscode.Uri, subpath: string | undefined, side: boolean, fromPreview: boolean): Promise<void> {
    const column = side ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    const doc = await vscode.workspace.openTextDocument(uri);
    const line = subpath ? findSubpathLine(doc.getText(), subpath) : undefined;
    const remembered = this.modes.get(uri);
    const preview = remembered ? remembered === 'preview' : fromPreview || this.modes.wantsPreview(doc);
    if (preview) {
      await this.preview.showPreview(uri, column, line !== undefined ? { line, ch: 0 } : undefined);
    } else {
      const pos = new vscode.Position(line ?? 0, 0);
      await vscode.window.showTextDocument(doc, { viewColumn: column, selection: line !== undefined ? new vscode.Range(pos, pos) : undefined });
    }
  }

  async createNote(target: string, from: vscode.Uri): Promise<vscode.Uri | undefined> {
    const where = vscode.workspace.getConfiguration('vaultline').get<string>('newNoteFolder', 'sameAsCurrent');
    const root = vscode.workspace.getWorkspaceFolder(from)?.uri;
    const folder = where === 'workspaceRoot' && root ? root : vscode.Uri.joinPath(from, '..');
    const parts = target.split('/');
    const title = parts.pop()!.trim();
    const dir = parts.length ? vscode.Uri.joinPath(root ?? folder, ...parts) : folder;
    let uri = vscode.Uri.joinPath(dir, `${slugify(title)}.md`);
    for (let n = 2; await exists(uri); n++) uri = vscode.Uri.joinPath(dir, `${slugify(title)}-${n}.md`);
    const body = `---\ntitle: ${yamlString(title)}\n---\n\n# ${title}\n\n`;
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(body));
    return uri;
  }

  async resolveImage(target: string, wiki: boolean, from: vscode.Uri): Promise<vscode.Uri | null> {
    const clean = safeDecode(target.split('#')[0].split('?')[0].replace(/^<|>$/g, ''));
    if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) return null; // remote images are not loaded
    const candidates: vscode.Uri[] = [];
    const dir = vscode.Uri.joinPath(from, '..');
    const root = vscode.workspace.getWorkspaceFolder(from)?.uri;
    candidates.push(vscode.Uri.joinPath(dir, clean));
    if (root) candidates.push(vscode.Uri.joinPath(root, clean.replace(/^\//, '')));
    for (const c of candidates) if (await exists(c)) return c;
    if (wiki || !clean.includes('/')) {
      const name = path.posix.basename(clean).replace(/[[\]{}*?!]/g, '?');
      const found = await vscode.workspace.findFiles(`**/${name}`, EXCLUDE, 5);
      if (found.length) return found[0];
    }
    return null;
  }
}

/** Line number of `# Heading` (case-insensitive) or a `^block-id`. */
export function findSubpathLine(text: string, subpath: string): number | undefined {
  const lines = text.split(/\r?\n/);
  if (subpath.startsWith('^')) {
    const id = subpath.slice(1);
    const i = lines.findIndex((l) => new RegExp(`\\s\\^${escapeRe(id)}\\s*$`).test(l));
    return i >= 0 ? i : undefined;
  }
  const want = subpath.split('#').pop()!.trim().toLowerCase();
  const i = lines.findIndex((l) => {
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l);
    return !!m && m[1].toLowerCase() === want;
  });
  return i >= 0 ? i : undefined;
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function yamlString(s: string): string {
  return /^[\w][\w .,'()-]*$/.test(s) && !/:\s|\s#/.test(s) ? s : JSON.stringify(s);
}

export { VIEW_TYPE };
