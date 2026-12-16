import * as vscode from 'vscode';
import { VaultIndex } from './vaultIndex';
import { loadUserCss } from './theme';
import type { HostMessage, WebviewMessage, PreviewSettings, LinePos, EditChange } from './core/protocol';
import type { LinkOpener } from './links';

interface Session {
  panel: vscode.WebviewPanel;
  document: vscode.TextDocument;
  cursor?: LinePos;
}

/** The Live Preview editor: a CodeMirror webview bound to the real TextDocument. */
export class LivePreviewProvider implements vscode.CustomTextEditorProvider {
  private sessions = new Set<Session>();
  private css = '';
  /** Where to put the caret the next time a note opens in preview (set by the toggle). */
  readonly pendingCursor = new Map<string, LinePos>();
  active: Session | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly vault: VaultIndex,
    private readonly links: LinkOpener,
  ) {
    context.subscriptions.push(
      vault.onDidChange(() => this.broadcast({ type: 'notes', notes: vault.notes() })),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('dossier.themeFile') || e.affectsConfiguration('dossier.cssSnippets')) void this.reloadCss();
        if (e.affectsConfiguration('dossier')) this.broadcast({ type: 'settings', settings: settings() });
      }),
    );
    void this.reloadCss();
  }

  async reloadCss(): Promise<void> {
    this.css = await loadUserCss();
    this.broadcast({ type: 'css', css: this.css });
  }

  activeCursor(): LinePos | undefined {
    return this.active?.cursor;
  }

  async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): Promise<void> {
    const session: Session = { panel, document };
    this.sessions.add(session);
    const webview = panel.webview;
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri);
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist'), vscode.Uri.joinPath(this.context.extensionUri, 'media'), ...folders, vscode.Uri.joinPath(document.uri, '..')],
    };
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.context.extensionUri, 'media', 'dossier-light.svg'),
      dark: vscode.Uri.joinPath(this.context.extensionUri, 'media', 'dossier-dark.svg'),
    };
    webview.html = this.html(webview);

    const post = (m: HostMessage) => void webview.postMessage(m);
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';

    // Edits from the webview are applied in order. While any are queued, document
    // changes are ours (or race with ours), so the webview is resynced afterwards.
    let queue: Promise<void> = Promise.resolve();
    let inFlight = 0;
    let lastSeq = 0;
    let externalWhileBusy = false;
    let saveTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleSave = () => {
      const cfg = vscode.workspace.getConfiguration('dossier');
      if (!cfg.get<boolean>('autoSave', true)) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (document.isDirty && !document.isClosed) void document.save();
      }, cfg.get<number>('autoSaveDelay', 400));
    };

    const applyEdit = async (seq: number, changes: EditChange[]) => {
      const edit = new vscode.WorkspaceEdit();
      for (const c of changes) {
        const range = new vscode.Range(clampPos(document, c.from), clampPos(document, c.to));
        edit.replace(document.uri, range, c.insert);
      }
      const ok = await vscode.workspace.applyEdit(edit);
      lastSeq = seq;
      if (!ok) externalWhileBusy = true; // force a resync so the webview matches the file
    };

    const disposables: vscode.Disposable[] = [
      webview.onDidReceiveMessage((msg: WebviewMessage) => {
        switch (msg.type) {
          case 'ready':
            post({
              type: 'init',
              text: document.getText(),
              eol,
              settings: settings(),
              notes: this.vault.notes(),
              docPath: this.vault.pathOf(document.uri),
              css: this.css,
              cursor: this.pendingCursor.get(document.uri.toString()),
            });
            this.pendingCursor.delete(document.uri.toString());
            break;
          case 'edit':
            inFlight++;
            queue = queue
              .then(() => applyEdit(msg.seq, msg.changes))
              .catch(() => {
                externalWhileBusy = true;
              })
              .finally(() => {
                inFlight--;
                if (inFlight === 0) {
                  if (externalWhileBusy) {
                    externalWhileBusy = false;
                    post({ type: 'update', text: document.getText(), ackSeq: lastSeq });
                  }
                  scheduleSave();
                }
              });
            break;
          case 'cursor':
            session.cursor = msg.pos;
            break;
          case 'openLink':
            void this.links.openWikiLink(msg.target, msg.subpath, document.uri, msg.side, true);
            break;
          case 'openHref':
            void this.links.openHref(msg.href, document.uri, msg.side, true);
            break;
          case 'resolveImage':
            void this.links.resolveImage(msg.target, msg.wiki, document.uri).then((uri) => post({ type: 'image', id: msg.id, src: uri ? webview.asWebviewUri(uri).toString() : null }));
            break;
          case 'copy':
            void vscode.env.clipboard.writeText(msg.text);
            break;
          case 'switchToSource':
            void vscode.commands.executeCommand('dossier.openSource', document.uri);
            break;
        }
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.toString() !== document.uri.toString() || e.contentChanges.length === 0) return;
        if (inFlight > 0) {
          externalWhileBusy = true;
          return;
        }
        post({ type: 'update', text: document.getText(), ackSeq: lastSeq });
      }),
      panel.onDidChangeViewState(() => {
        if (panel.active) this.active = session;
        else if (this.active === session) this.active = undefined;
      }),
    ];
    if (panel.active) this.active = session;

    panel.onDidDispose(() => {
      clearTimeout(saveTimer);
      if (document.isDirty && vscode.workspace.getConfiguration('dossier').get<boolean>('autoSave', true)) void document.save();
      this.sessions.delete(session);
      if (this.active === session) this.active = undefined;
      for (const d of disposables) d.dispose();
    });
  }

  private broadcast(m: HostMessage): void {
    for (const s of this.sessions) void s.panel.webview.postMessage(m);
  }

  private html(webview: vscode.Webview): string {
    const nonce = makeNonce();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'dossier.css'));
    // No network: scripts are ours, images and fonts come from the workspace or data: URIs.
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource} data:`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${style}" rel="stylesheet">
<title>Live Preview</title>
</head>
<body class="dossier${settings().colors === 'editor' ? '' : ' dossier-palette'}">
<div class="workspace-leaf-content" data-type="markdown">
  <div class="view-content">
    <div class="markdown-source-view mod-cm6 is-live-preview is-readable-line-width" id="editor"></div>
  </div>
</div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

export function settings(): PreviewSettings {
  const cfg = vscode.workspace.getConfiguration('dossier');
  return {
    addDoneDate: cfg.get<boolean>('tasks.addDoneDate', true),
    readableLineLength: cfg.get<boolean>('readableLineLength', true),
    colors: cfg.get<string>('colors', 'dossier') === 'editor' ? 'editor' : 'dossier',
  };
}

function clampPos(doc: vscode.TextDocument, p: LinePos): vscode.Position {
  return doc.validatePosition(new vscode.Position(p.line, p.ch));
}

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}
