import * as vscode from 'vscode';

export const VIEW_TYPE = 'vaultline.preview';
type Mode = 'preview' | 'source';
const KEY = 'vaultline.modes';

/** Remembers, per note, whether it was last left in Live Preview or in the text editor. */
export class ModeMemory {
  constructor(private readonly state: vscode.Memento) {}

  get(uri: vscode.Uri): Mode | undefined {
    return this.state.get<Record<string, Mode>>(KEY, {})[uri.toString()];
  }

  async set(uri: vscode.Uri, mode: Mode): Promise<void> {
    const all = { ...this.state.get<Record<string, Mode>>(KEY, {}) };
    all[uri.toString()] = mode;
    // Keep the map from growing forever.
    const keys = Object.keys(all);
    if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete all[k];
    await this.state.update(KEY, all);
  }

  /** Should this note open in Live Preview? Per-note memory first, then the folder globs. */
  wantsPreview(doc: vscode.TextDocument): boolean {
    const m = this.get(doc.uri);
    if (m) return m === 'preview';
    const globs = vscode.workspace.getConfiguration('vaultline').get<string[]>('previewFolders', []);
    return globs.some((pattern) => vscode.languages.match({ pattern }, doc) > 0);
  }
}
