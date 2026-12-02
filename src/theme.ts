import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';

/** Read the configured Obsidian theme.css and CSS snippets from local files. Never fetches anything. */
export async function loadUserCss(): Promise<string> {
  const cfg = vscode.workspace.getConfiguration('vaultline');
  const files = [cfg.get<string>('themeFile', ''), ...cfg.get<string[]>('cssSnippets', [])].filter((f) => f && f.trim());
  const parts: string[] = [];
  for (const f of files) {
    const uri = resolvePath(f.trim());
    if (!uri) continue;
    try {
      const css = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      parts.push(`/* ${path.basename(uri.fsPath)} */\n${stripRemoteImports(css)}`);
    } catch {
      void vscode.window.showWarningMessage(`Vaultline couldn't read the CSS file ${f}.`);
    }
  }
  return parts.join('\n\n');
}

function resolvePath(p: string): vscode.Uri | undefined {
  if (p.startsWith('~/') || p === '~') return vscode.Uri.file(path.join(os.homedir(), p.slice(1)));
  if (path.isAbsolute(p)) return vscode.Uri.file(p);
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? vscode.Uri.joinPath(folder.uri, p) : undefined;
}

/** Themes sometimes @import web fonts. The preview makes no network calls, so drop those. */
export function stripRemoteImports(css: string): string {
  return css.replace(/@import\s+(url\()?\s*["']?https?:[^;]*;/gi, '/* remote @import removed */');
}
