/** Just enough of the VS Code API to drive LivePreviewProvider in tests. */
type Listener<T> = (e: T) => void;

export class EventEmitter<T> {
  private listeners = new Set<Listener<T>>();
  event = (l: Listener<T>) => {
    this.listeners.add(l);
    return { dispose: () => this.listeners.delete(l) };
  };
  fire(e: T) {
    for (const l of [...this.listeners]) l(e);
  }
  dispose() {
    this.listeners.clear();
  }
}

export class Disposable {
  constructor(private fn: () => void) {}
  dispose() {
    this.fn();
  }
}

export class Uri {
  constructor(readonly scheme: string, readonly path: string) {}
  static file(p: string) {
    return new Uri('file', p);
  }
  static parse(s: string) {
    return new Uri('file', s.replace(/^file:\/\//, ''));
  }
  static joinPath(base: Uri, ...parts: string[]) {
    const segs = base.path.split('/');
    for (const p of parts) for (const s of p.split('/')) s === '..' ? segs.pop() : s && s !== '.' && segs.push(s);
    return new Uri(base.scheme, segs.join('/') || '/');
  }
  get fsPath() {
    return this.path;
  }
  with(c: { path?: string }) {
    return new Uri(this.scheme, c.path ?? this.path);
  }
  toString() {
    return `${this.scheme}://${this.path}`;
  }
}

export class Position {
  constructor(readonly line: number, readonly character: number) {}
}
export class Range {
  constructor(readonly start: Position, readonly end: Position) {}
}

export enum EndOfLine {
  LF = 1,
  CRLF = 2,
}

export class WorkspaceEdit {
  edits: { uri: Uri; range: Range; text: string }[] = [];
  replace(uri: Uri, range: Range, text: string) {
    this.edits.push({ uri, range, text });
  }
}

/** An in-memory TextDocument with VS Code's line/position rules. */
export class FakeDocument {
  version = 1;
  isDirty = false;
  isClosed = false;
  saves = 0;
  constructor(readonly uri: Uri, public text: string, readonly eol = EndOfLine.LF) {}
  getText() {
    return this.text;
  }
  private lines() {
    return this.text.split(this.eol === EndOfLine.CRLF ? '\r\n' : '\n');
  }
  offsetAt(p: Position) {
    const sep = this.eol === EndOfLine.CRLF ? 2 : 1;
    const lines = this.lines();
    let o = 0;
    for (let i = 0; i < p.line; i++) o += lines[i].length + sep;
    return o + p.character;
  }
  positionAt(offset: number) {
    const sep = this.eol === EndOfLine.CRLF ? 2 : 1;
    const lines = this.lines();
    let o = 0;
    for (let i = 0; i < lines.length; i++) {
      if (offset <= o + lines[i].length) return new Position(i, offset - o);
      o += lines[i].length + sep;
    }
    return new Position(lines.length - 1, lines[lines.length - 1].length);
  }
  validatePosition(p: Position) {
    const lines = this.lines();
    const line = Math.min(Math.max(p.line, 0), lines.length - 1);
    return new Position(line, Math.min(Math.max(p.character, 0), lines[line].length));
  }
  async save() {
    this.isDirty = false;
    this.saves++;
    return true;
  }
}

export const config: Record<string, unknown> = { autoSave: true, autoSaveDelay: 5 };
export const changeEmitter = new EventEmitter<{ document: FakeDocument; contentChanges: unknown[] }>();

export function editDocument(doc: FakeDocument, range: Range, text: string) {
  const a = doc.offsetAt(doc.validatePosition(range.start));
  const b = doc.offsetAt(doc.validatePosition(range.end));
  doc.text = doc.text.slice(0, a) + text + doc.text.slice(b);
  doc.version++;
  doc.isDirty = true;
  changeEmitter.fire({ document: doc, contentChanges: [{ range, text }] });
}

export const docs = new Map<string, FakeDocument>();

export const workspace = {
  workspaceFolders: [{ uri: Uri.file('/vault') }],
  getConfiguration: () => ({ get: <T>(k: string, d: T) => (k in config ? (config[k] as T) : d) }),
  onDidChangeConfiguration: () => new Disposable(() => {}),
  onDidChangeTextDocument: changeEmitter.event,
  async applyEdit(edit: WorkspaceEdit) {
    await Promise.resolve();
    // VS Code applies all ranges against the document as it was; apply from the end.
    const sorted = [...edit.edits].sort((x, y) => y.range.start.line - x.range.start.line || y.range.start.character - x.range.start.character);
    for (const e of sorted) editDocument(docs.get(e.uri.toString())!, e.range, e.text);
    return true;
  },
  fs: {
    readFile: async (_u: Uri): Promise<Uint8Array> => new Uint8Array(),
    writeFile: async (_u: Uri, _content: Uint8Array): Promise<void> => undefined,
  },
  async openTextDocument(uri: Uri) {
    return docs.get(uri.toString())!;
  },
  asRelativePath: (u: Uri) => u.path.replace(/^\/vault\//, ''),
  getWorkspaceFolder: (u: Uri) => workspace.workspaceFolders.find((f) => u.path === f.uri.path || u.path.startsWith(f.uri.path + '/')),
};

export const window = {
  activeTextEditor: undefined as unknown,
  showWarningMessage: async (..._a: unknown[]): Promise<unknown> => undefined,
  showInformationMessage: async (..._a: unknown[]): Promise<unknown> => undefined,
  showErrorMessage: async (..._a: unknown[]): Promise<unknown> => undefined,
  showInputBox: async (..._a: unknown[]): Promise<unknown> => undefined,
  showQuickPick: async (..._a: unknown[]): Promise<unknown> => undefined,
  withProgress: async (_o: unknown, run: (progress: unknown, token: { isCancellationRequested: boolean }) => Promise<unknown>): Promise<unknown> => run({}, { isCancellationRequested: false }),
  showTextDocument: async (..._a: unknown[]): Promise<unknown> => undefined,
  createTreeView: (_id: string, _o: unknown): Record<string, unknown> => ({ dispose() {} }),
  setStatusBarMessage: (..._a: unknown[]) => new Disposable(() => {}),
};
export const commands = {
  executeCommand: async (..._a: unknown[]): Promise<unknown> => undefined,
  getCommands: async (_filter?: boolean): Promise<string[]> => [],
  registerCommand: (_id: string, _fn: (...a: any[]) => unknown) => new Disposable(() => {}),
};
export const languages = {};
export const env = {
  clipboard: { writeText: async (_t: string): Promise<void> => undefined },
  openExternal: async (_u: unknown): Promise<boolean> => true,
};
export const ProgressLocation = { Notification: 15 };
export class FileSystemError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export const ViewColumn = { Active: -1, Beside: -2 };

// Tree view pieces, for the Projects panel.
export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}
export class ThemeColor {
  constructor(readonly id: string) {}
}
export class ThemeIcon {
  constructor(readonly id: string, readonly color?: ThemeColor) {}
}
export class MarkdownString {
  value = '';
  appendText(t: string) {
    this.value += t;
    return this;
  }
  appendMarkdown(t: string) {
    this.value += t;
    return this;
  }
}
export class TreeItem {
  id?: string;
  description?: string;
  tooltip?: unknown;
  iconPath?: ThemeIcon;
  command?: { command: string; title: string; arguments?: unknown[] };
  contextValue?: string;
  constructor(readonly label: string, readonly collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None) {}
}
