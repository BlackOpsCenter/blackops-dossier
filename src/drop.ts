import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseFrontmatter } from './core/frontmatter';
import {
  DROP_TOKEN_SECRET_KEY,
  buildDropPayload,
  envGitWarning,
  parseEnvToken,
  parseTags,
  payloadTooLarge,
  pickDropToken,
  postDrop,
  previewSnippet,
  sizeSummary,
  tooLargeMessage,
  type FetchLike,
} from './core/drop';
import { envFileGitState } from './dropGit';
import { isMarkdown } from './vaultIndex';
import type { LivePreviewProvider } from './previewProvider';
import type { ProjectsModel } from './projectsView';

export interface DropHost {
  secrets: vscode.SecretStorage;
  preview?: LivePreviewProvider;
  projects?: ProjectsModel;
  fetchFn?: FetchLike;
}

interface NoteSource {
  text: string;
  title?: string;
  tags?: string[];
  roots: string[];
}

/** Register the drop commands: set/clear the token, and the pre-send review that posts. */
export function registerDrop(context: vscode.ExtensionContext, host: Omit<DropHost, 'secrets'> = {}): void {
  const dropHost: DropHost = { secrets: context.secrets, ...host };
  context.subscriptions.push(
    vscode.commands.registerCommand('dossier.setBlackOpsDropToken', () => setDropToken(dropHost)),
    vscode.commands.registerCommand('dossier.clearBlackOpsDropToken', () => clearDropToken(dropHost)),
    vscode.commands.registerCommand('dossier.dropToBlackOps', () => dropToBlackOps(dropHost)),
  );
}

export async function setDropToken(host: DropHost): Promise<void> {
  const value = await vscode.window.showInputBox({
    title: 'BlackOps drop token',
    prompt: 'Paste a write-only BlackOps drop token. It is stored in VS Code SecretStorage, never in settings.json or brain.json.',
    password: true,
    ignoreFocusOut: true,
    placeHolder: 'drop token',
  });
  if (value === undefined) return;
  const token = value.trim();
  if (!token) {
    void vscode.window.showErrorMessage('No token entered. The stored drop token was left as it was.');
    return;
  }
  await host.secrets.store(DROP_TOKEN_SECRET_KEY, token);
  void vscode.window.showInformationMessage('Saved the BlackOps drop token in SecretStorage.');
}

export async function clearDropToken(host: DropHost): Promise<void> {
  await host.secrets.delete(DROP_TOKEN_SECRET_KEY);
  void vscode.window.showInformationMessage('Cleared the BlackOps drop token from SecretStorage.');
}

export async function dropToBlackOps(host: DropHost): Promise<void> {
  const source = await readNoteSource(host);
  if (!source) return;
  if (!source.text.trim()) {
    void vscode.window.showErrorMessage('Nothing to drop. Select some text or open a note first.');
    return;
  }
  const early = buildDropPayload({ text: source.text, idempotencyKey: 'size-check' });
  if (payloadTooLarge(early)) {
    void vscode.window.showErrorMessage(tooLargeMessage(early));
    return;
  }

  const title = await vscode.window.showInputBox({
    title: 'Drop to BlackOps',
    prompt: 'Optional title. Leave blank to let BlackOps stamp the time.',
    value: source.title ?? '',
    ignoreFocusOut: true,
  });
  if (title === undefined) return;

  const tagsRaw = await vscode.window.showInputBox({
    title: 'Drop to BlackOps',
    prompt: 'Optional tags, comma-separated.',
    value: (source.tags ?? []).join(', '),
    ignoreFocusOut: true,
  });
  if (tagsRaw === undefined) return;

  const payload = buildDropPayload({
    text: source.text,
    title,
    tags: parseTags(tagsRaw),
    idempotencyKey: crypto.randomUUID(),
  });

  const review = [
    sizeSummary(source.text, payload),
    payload.title ? `Title: ${payload.title}` : 'Title: (none)',
    payload.tags?.length ? `Tags: ${payload.tags.join(', ')}` : 'Tags: (none)',
    '',
    previewSnippet(source.text),
    '',
    'This sends one HTTPS POST to BlackOps. Nothing is read back.',
  ].join('\n');

  const confirmed = await vscode.window.showWarningMessage(review, { modal: true }, 'Drop to BlackOps');
  if (confirmed !== 'Drop to BlackOps') return;

  const resolved = await resolveToken(host, source.roots);
  if (!resolved) return;

  const result = await postDrop({ token: resolved.token, payload, fetchFn: host.fetchFn });
  if (result.ok) {
    void vscode.window.showInformationMessage('Dropped to BlackOps.');
    return;
  }
  void vscode.window.showErrorMessage(result.message);
}

async function resolveToken(host: DropHost, roots: string[]): Promise<{ token: string } | undefined> {
  const secret = await host.secrets.get(DROP_TOKEN_SECRET_KEY);
  const envHit = secret?.trim() ? undefined : readEnvToken(roots);
  const picked = pickDropToken(secret, envHit?.token);
  if (!picked) {
    const choice = await vscode.window.showErrorMessage(
      'No BlackOps drop token. Run Dossier: Set BlackOps Drop Token, or put BLACKOPS_DROP_TOKEN in a gitignored .env at the brain root.',
      'Set Token',
    );
    if (choice === 'Set Token') await setDropToken(host);
    return undefined;
  }
  if (picked.from === 'env' && envHit) {
    const state = await envFileGitState(envHit.root);
    const warning = envGitWarning(state);
    if (warning) {
      const go = await vscode.window.showWarningMessage(warning, { modal: true }, 'Use .env token');
      if (go !== 'Use .env token') return undefined;
    }
  }
  return { token: picked.token };
}

function readEnvToken(roots: string[]): { token: string; root: string } | undefined {
  const seen = new Set<string>();
  for (const root of roots) {
    const dir = path.resolve(root);
    if (seen.has(dir)) continue;
    seen.add(dir);
    const file = path.join(dir, '.env');
    try {
      const token = parseEnvToken(fs.readFileSync(file, 'utf8'));
      if (token) return { token, root: dir };
    } catch {
      // No .env here.
    }
  }
  return undefined;
}

async function readNoteSource(host: DropHost): Promise<NoteSource | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (editor && isMarkdown(editor.document.uri)) {
    const selected = editor.document.getText(editor.selection);
    const text = selected.trim() ? selected : editor.document.getText();
    return withMeta(text, editor.document.getText(), editor.document.uri, host);
  }
  const preview = host.preview?.active?.document;
  if (preview && isMarkdown(preview.uri)) {
    const text = preview.getText();
    return withMeta(text, text, preview.uri, host);
  }
  void vscode.window.showErrorMessage('Open a Markdown note, or select text in one, then drop it.');
  return undefined;
}

function withMeta(text: string, full: string, uri: vscode.Uri, host: DropHost): NoteSource {
  const fm = parseFrontmatter(full);
  return { text, title: fm.title, tags: fm.tags, roots: tokenRoots(uri, host) };
}

function tokenRoots(uri: vscode.Uri, host: DropHost): string[] {
  const roots: string[] = [];
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (host.projects) {
    for (const view of host.projects.getViews()) {
      const folder = host.projects.folderOf(view.brain);
      if (folder?.scheme === 'file') roots.push(folder.fsPath);
    }
  }
  const owning = vscode.workspace.getWorkspaceFolder(uri);
  if (owning?.uri.scheme === 'file') roots.push(owning.uri.fsPath);
  for (const f of folders) if (f.uri.scheme === 'file') roots.push(f.uri.fsPath);
  if (uri.scheme === 'file') roots.push(path.dirname(uri.fsPath));
  return roots;
}
