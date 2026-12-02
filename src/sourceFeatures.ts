import * as vscode from 'vscode';
import { VaultIndex } from './vaultIndex';
import { findWikiLinks } from './core/wikilinks';

const SELECTOR: vscode.DocumentSelector = [{ language: 'markdown' }];

/** Wiki link features for the plain text editor, so nothing breaks when Live Preview is off. */
export function registerSourceFeatures(context: vscode.ExtensionContext, vault: VaultIndex): void {
  context.subscriptions.push(
    vscode.languages.registerDocumentLinkProvider(SELECTOR, {
      provideDocumentLinks(doc) {
        const links: vscode.DocumentLink[] = [];
        const text = doc.getText();
        for (const l of findWikiLinks(text)) {
          const start = l.from + (l.embed ? 3 : 2);
          const end = start + (l.target.length ? text.slice(start, l.to - 2).indexOf(l.target) + l.target.length : 0);
          const range = new vscode.Range(doc.positionAt(start), doc.positionAt(Math.max(end, start + 1)));
          const args = encodeURIComponent(JSON.stringify([l.target, l.subpath ?? null, doc.uri.toString()]));
          const link = new vscode.DocumentLink(range, vscode.Uri.parse(`command:vaultline.followLink?${args}`));
          const res = l.target ? vault.index.resolve(l.target, vault.pathOf(doc.uri)) : null;
          link.tooltip = res ? `Open ${res.note.path}` : l.target ? `Create "${l.target}"` : 'Go to heading';
          links.push(link);
        }
        return links;
      },
    }),
    vscode.languages.registerCompletionItemProvider(
      SELECTOR,
      {
        provideCompletionItems(doc, pos) {
          const prefix = doc.lineAt(pos.line).text.slice(0, pos.character);
          const m = /\[\[([^\[\]|#]*)$/.exec(prefix);
          if (!m) return undefined;
          const range = new vscode.Range(pos.line, pos.character - m[1].length, pos.line, pos.character);
          const after = doc.lineAt(pos.line).text.slice(pos.character, pos.character + 2);
          const seen = new Set<string>();
          return vault.index
            .completionNames()
            .filter((n) => !seen.has(n.label.toLowerCase()) && seen.add(n.label.toLowerCase()))
            .map((n) => {
              const item = new vscode.CompletionItem(n.label, n.kind === 'alias' ? vscode.CompletionItemKind.Reference : vscode.CompletionItemKind.File);
              item.detail = n.detail;
              item.range = range;
              item.insertText = n.label + (after === ']]' ? '' : ']]');
              return item;
            });
        },
      },
      '[',
    ),
    vscode.languages.registerHoverProvider(SELECTOR, {
      provideHover(doc, pos) {
        const line = doc.lineAt(pos.line);
        const offset = doc.offsetAt(line.range.start);
        const hit = findWikiLinks(line.text, offset).find((l) => {
          const o = doc.offsetAt(pos);
          return o >= l.from && o <= l.to;
        });
        if (!hit || !hit.target) return undefined;
        const res = vault.index.resolve(hit.target, vault.pathOf(doc.uri));
        const md = new vscode.MarkdownString();
        if (!res) md.appendMarkdown(`No note named **${escapeMd(hit.target)}** yet. Click the link to create it.`);
        else {
          md.appendMarkdown(`**${escapeMd(res.note.title ?? res.note.path)}**  \n`);
          md.appendMarkdown(`\`${res.note.path}\`${res.ambiguous ? ` · ${res.candidates.length} notes match, nearest shown` : ''}\n\n`);
          if (res.note.excerpt) md.appendText(res.note.excerpt);
        }
        return new vscode.Hover(md, new vscode.Range(doc.positionAt(hit.from), doc.positionAt(hit.to)));
      },
    }),
  );
}

function escapeMd(s: string): string {
  return s.replace(/[\\`*_{}[\]()#+\-.!|]/g, '\\$&');
}
