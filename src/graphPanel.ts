import * as vscode from 'vscode';
import type { VaultIndex } from './vaultIndex';
import type { LinkOpener } from './links';
import type { BrainView } from './core/dashboard';
import { buildGraph, isGraphNote, type Graph, type GraphNoteInput } from './core/graph';

export interface GraphBrainSource {
  getViews(): BrainView[];
}

/** Host → webview. */
export type GraphHostMessage = { type: 'graph'; graph: Graph; name: string };
/** Webview → host. */
export type GraphViewMessage = { type: 'ready' } | { type: 'open'; path: string };

/**
 * Dossier: Open Brain Graph. One panel per brain, live: it redraws when a note's
 * title, tags or links change, keeping where every node already sits.
 */
export function registerBrainGraph(context: vscode.ExtensionContext, vault: VaultIndex, links: LinkOpener, brains: GraphBrainSource): void {
  const panels = new Map<string, vscode.WebviewPanel>();

  context.subscriptions.push(
    vscode.commands.registerCommand('dossier.openBrainGraph', async () => {
      await vault.whenReady();
      const views = brains.getViews();
      let view = views[0];
      if (views.length > 1) {
        const pick = await vscode.window.showQuickPick(
          views.map((v) => ({ label: v.brain.name, description: v.brain.root || 'workspace root', view: v })),
          { placeHolder: 'Graph which brain?' },
        );
        if (!pick) return;
        view = pick.view;
      }
      if (!view) {
        void vscode.window.showInformationMessage('Open a folder of Markdown notes to see its graph.');
        return;
      }
      const key = view.brain.root;
      const existing = panels.get(key);
      if (existing) {
        existing.reveal();
        return;
      }
      const panel = openPanel(context, vault, links, view);
      panels.set(key, panel);
      panel.onDidDispose(() => panels.delete(key));
    }),
  );
}

function openPanel(context: vscode.ExtensionContext, vault: VaultIndex, links: LinkOpener, view: BrainView): vscode.WebviewPanel {
  const { brain } = view;
  const panel = vscode.window.createWebviewPanel('dossier.brainGraph', `Graph: ${brain.name}`, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist'), vscode.Uri.joinPath(context.extensionUri, 'media')],
  });
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'dossier-dark.svg');
  panel.webview.html = html(panel.webview, context.extensionUri);

  let lastKey = '';
  let ready = false;
  const send = (force = false) => {
    if (!ready) return;
    const graph = graphOf(vault, brain.root, brain.hasConfig);
    const key = JSON.stringify(graph);
    if (!force && key === lastKey) return;
    lastKey = key;
    void panel.webview.postMessage({ type: 'graph', graph, name: brain.name } satisfies GraphHostMessage);
  };

  const disposables = [
    vault.onDidChange(() => send()),
    panel.webview.onDidReceiveMessage(async (msg: GraphViewMessage) => {
      if (msg.type === 'ready') {
        ready = true;
        send(true);
      } else if (msg.type === 'open') {
        const uri = vault.uriOf(msg.path);
        // Beside the graph, so the graph stays in view.
        if (uri) await links.openNote(uri, undefined, true, false);
      }
    }),
  ];
  panel.onDidDispose(() => disposables.forEach((d) => d.dispose()));
  return panel;
}

/** The graph of the notes under a brain's folder. */
export function graphOf(vault: VaultIndex, root: string, hasConfig: boolean): Graph {
  const prefix = root ? root + '/' : '';
  const notes: GraphNoteInput[] = [];
  for (const entry of vault.notes()) {
    if (!entry.path.startsWith(prefix)) continue;
    if (!isGraphNote(entry.path.slice(prefix.length), hasConfig)) continue;
    const facts = vault.graphFacts.get(entry.path);
    notes.push({ path: entry.path, title: entry.title, tags: facts?.tags ?? [], links: facts?.links ?? [], excerpt: entry.excerpt });
  }
  return buildGraph(notes, (target, from) => vault.index.resolve(target, from)?.note.path ?? null);
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = makeNonce();
  const script = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'graph.js'));
  // No network: the script is ours and everything is drawn locally.
  const csp = ["default-src 'none'", `img-src ${webview.cspSource} data:`, "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Brain Graph</title>
<style>${GRAPH_CSS}</style>
</head>
<body>
${GRAPH_BODY}<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

/** The panel's markup, shared with the tests. */
export const GRAPH_BODY = `<div id="stage"></div>
<div id="bar">
  <span id="count">Building the graph…</span>
  <span class="spacer"></span>
  <button id="fit" type="button" title="Frame the whole graph">Fit</button>
  <button id="cinematic" type="button" title="Hide the controls and slowly rotate (Esc to leave)">Cinematic</button>
</div>
<aside id="panel" hidden>
  <div class="head"><h3 id="p-title"></h3><button id="p-close" type="button" aria-label="Close">×</button></div>
  <p id="p-meta"></p>
  <p id="p-excerpt"></p>
  <button id="p-open" type="button" class="primary">Open note</button>
  <div id="p-neighbors"></div>
</aside>
<button id="exit" type="button" hidden>Exit</button>
<div id="empty" hidden>No notes here yet. Notes and their links show up as you add them.</div>
`;

/** The panel's styles, shared with the tests. */
export const GRAPH_CSS = `
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; overflow: hidden; background: #060912; color: #e2e8f0; font: 13px/1.4 var(--vscode-font-family, system-ui, sans-serif); }
#stage { position: absolute; inset: 0; }
#bar { position: absolute; left: 10px; right: 10px; top: 10px; display: flex; gap: 8px; align-items: center; pointer-events: none; }
#bar > * { pointer-events: auto; }
#count { color: #94a3b8; }
.spacer { flex: 1; }
button { font: inherit; color: #e2e8f0; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
button:hover { background: rgba(30, 41, 59, 0.95); }
button.primary { background: #e2e8f0; color: #0f172a; border-color: transparent; }
#panel { position: absolute; right: 10px; top: 48px; width: 300px; max-height: calc(100% - 60px); overflow-y: auto; box-sizing: border-box; padding: 14px; background: rgba(2, 6, 23, 0.92); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; }
#panel .head { display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; }
#panel h3 { margin: 0; font-size: 15px; line-height: 1.3; word-break: break-word; }
#p-close { border: none; background: none; font-size: 18px; line-height: 1; padding: 0 4px; color: #94a3b8; }
#p-meta { margin: 4px 0 0; color: #94a3b8; font-size: 12px; }
#p-excerpt { margin: 10px 0 0; color: #cbd5e1; }
#p-open { margin-top: 10px; }
#p-neighbors { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 6px; }
#p-neighbors button { font-size: 12px; padding: 2px 8px; max-width: 13rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#exit { position: absolute; right: 14px; top: 14px; }
#empty { position: absolute; inset: 0; align-items: center; justify-content: center; padding: 24px; text-align: center; color: #94a3b8; }
#empty:not([hidden]) { display: flex; }
body.cinematic #bar, body.cinematic #panel { display: none; }
@media (max-width: 640px) { #panel { left: 8px; right: 8px; top: auto; bottom: 8px; width: auto; max-height: 45%; } }
`;

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}
