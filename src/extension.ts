import * as vscode from 'vscode';
import { VaultIndex, isMarkdown } from './vaultIndex';
import { ModeMemory, VIEW_TYPE } from './modes';
import { LivePreviewProvider } from './previewProvider';
import { LinkOpener } from './links';
import { registerSourceFeatures } from './sourceFeatures';
import { ProjectsModel, ProjectsTree, PROJECTS_VIEW, openAt } from './projectsView';
import { registerSkillButtons } from './skillButtons';
import { registerWorkEditing } from './workEditor';
import { registerBrainGraph } from './graphPanel';
import { registerWorkRepos } from './workRepos';
import { registerDeadDrop } from './deadDrop';
import type { LinePos } from './core/protocol';

const SCHEMES = new Set(['file', 'vscode-remote', 'vscode-vfs', 'untitled']);

export function activate(context: vscode.ExtensionContext): void {
  const vault = new VaultIndex();
  const modes = new ModeMemory(context.workspaceState);
  const links = new LinkOpener(vault, modes);
  const provider = new LivePreviewProvider(context, vault, links);
  const switching = new Set<string>();

  const findTab = (uri: vscode.Uri, kind: 'text' | 'preview'): vscode.Tab | undefined => {
    for (const g of vscode.window.tabGroups.all) {
      for (const tab of g.tabs) {
        const input = tab.input;
        if (kind === 'text' && input instanceof vscode.TabInputText && input.uri.toString() === uri.toString()) return tab;
        if (kind === 'preview' && input instanceof vscode.TabInputCustom && input.viewType === VIEW_TYPE && input.uri.toString() === uri.toString()) return tab;
      }
    }
    return undefined;
  };

  const showPreview = async (uri: vscode.Uri, column: vscode.ViewColumn | undefined, cursor?: LinePos) => {
    if (cursor) provider.pendingCursor.set(uri.toString(), cursor);
    await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, { viewColumn: column ?? vscode.ViewColumn.Active, preview: false });
  };
  links.preview = { showPreview };

  /** Swap a note's text tab for Live Preview in the same spot. */
  const toPreview = async (uri: vscode.Uri, cursor?: LinePos) => {
    const key = uri.toString();
    if (switching.has(key)) return;
    switching.add(key);
    try {
      await modes.set(uri, 'preview');
      const textTab = findTab(uri, 'text');
      await showPreview(uri, textTab?.group.viewColumn, cursor);
      if (textTab) await vscode.window.tabGroups.close(textTab, true);
    } finally {
      switching.delete(key);
    }
  };

  /** Swap Live Preview back to the text editor, keeping the caret. */
  const toSource = async (uri: vscode.Uri) => {
    const key = uri.toString();
    switching.add(key);
    try {
      await modes.set(uri, 'source');
      const previewTab = findTab(uri, 'preview');
      const cursor = provider.active?.document.uri.toString() === key ? provider.activeCursor() : undefined;
      const pos = cursor ? new vscode.Position(cursor.line, cursor.ch) : undefined;
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { viewColumn: previewTab?.group.viewColumn ?? vscode.ViewColumn.Active, preview: false, selection: pos ? new vscode.Range(pos, pos) : undefined });
      if (previewTab) await vscode.window.tabGroups.close(previewTab, true);
    } finally {
      switching.delete(key);
    }
  };

  context.subscriptions.push(
    vault,
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('dossier.openPreview', async (arg?: vscode.Uri) => {
      const editor = vscode.window.activeTextEditor;
      const uri = arg instanceof vscode.Uri ? arg : editor?.document.uri;
      if (!uri || !isMarkdown(uri)) return;
      const sel = editor && editor.document.uri.toString() === uri.toString() ? editor.selection.active : undefined;
      await toPreview(uri, sel ? { line: sel.line, ch: sel.character } : undefined);
    }),
    vscode.commands.registerCommand('dossier.openSource', async (arg?: vscode.Uri) => {
      const uri = arg instanceof vscode.Uri ? arg : provider.active?.document.uri;
      if (uri) await toSource(uri);
    }),
    vscode.commands.registerCommand('dossier.followLink', async (target: string, subpath: string | null, from: string) => {
      await links.openWikiLink(target, subpath ?? undefined, vscode.Uri.parse(from), false, false);
    }),
    vscode.commands.registerCommand('dossier.reloadTheme', () => provider.reloadCss()),
    vscode.commands.registerCommand('dossier.reindex', () => vault.rebuild()),
    // A note left in Live Preview reopens in Live Preview. Diffs, Git history and
    // other read-only views are never swapped.
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return;
      const doc = editor.document;
      if (!isMarkdown(doc.uri) || !SCHEMES.has(doc.uri.scheme) || doc.uri.scheme === 'untitled') return;
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      if (!(tab?.input instanceof vscode.TabInputText) || tab.input.uri.toString() !== doc.uri.toString()) return;
      if (switching.has(doc.uri.toString())) return;
      if (modes.wantsPreview(doc)) void toPreview(doc.uri, { line: editor.selection.active.line, ch: editor.selection.active.character });
    }),
  );

  registerSourceFeatures(context, vault);

  // The Projects panel: open tasks, where work lives and recent notes, per project.
  const projects = new ProjectsModel(vault);
  const tree = new ProjectsTree(projects);
  context.subscriptions.push(
    projects,
    vscode.window.createTreeView(PROJECTS_VIEW, { treeDataProvider: tree, showCollapseAll: true }),
    vscode.commands.registerCommand('dossier.projects.refresh', () => projects.refresh()),
    vscode.commands.registerCommand('dossier.projects.open', (path: string, line: number) => openAt(projects, path, line)),
  );

  // Edit repo, branch, PR and key notes from the panel.
  registerWorkEditing(context, projects, vault);

  // Skill buttons: start a brain skill in chat from the Projects panel.
  registerSkillButtons(context, projects);

  // Brain Graph: a live 3D graph of a brain's notes and links.
  registerBrainGraph(context, vault, links, projects);

  // Work repos (opt-in): the repos a brain's work happens in, opened beside it.
  registerWorkRepos(context, projects);

  // Dead Drop: pull what waits in BlackOps, send picked notes to a brain.
  registerDeadDrop(context, { vault, projects, openNote: () => provider.active?.document.uri });
}

export function deactivate(): void {}
