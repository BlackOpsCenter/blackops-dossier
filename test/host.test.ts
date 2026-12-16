import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { FakeDocument, docs, editDocument, EndOfLine } from './mocks/vscode';
import { LivePreviewProvider } from '../src/previewProvider';
import type { HostMessage, WebviewMessage } from '../src/core/protocol';

function setup(text: string, eol = EndOfLine.LF) {
  const uri = vscode.Uri.file('/vault/daily/today.md');
  const doc = new FakeDocument(uri, text, eol);
  docs.set(uri.toString(), doc);
  const fromWebview = new vscode.EventEmitter<WebviewMessage>();
  const posted: HostMessage[] = [];
  const panel: any = {
    active: true,
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-resource:',
      asWebviewUri: (u: vscode.Uri) => u,
      postMessage: async (m: HostMessage) => posted.push(m),
      onDidReceiveMessage: fromWebview.event,
    },
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: () => ({ dispose() {} }),
  };
  const vault = { onDidChange: () => ({ dispose() {} }), notes: () => [], pathOf: () => 'daily/today.md' };
  const context = { extensionUri: vscode.Uri.file('/ext'), subscriptions: [] as unknown[] };
  const provider = new LivePreviewProvider(context as any, vault as any, {} as any);
  void provider.resolveCustomTextEditor(doc as any, panel as any);
  const send = (m: WebviewMessage) => fromWebview.fire(m);
  return { doc, posted, send, provider, panel };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

describe('Live Preview host', () => {
  it('sends the note on ready, with a strict CSP and no network sources', async () => {
    const { posted, send, provider } = setup('# Hi\n');
    send({ type: 'ready' });
    expect(posted[0]).toMatchObject({ type: 'init', text: '# Hi\n', eol: '\n', docPath: 'daily/today.md' });
    const html = (provider as any).html({ cspSource: 'vscode-resource:', asWebviewUri: (u: unknown) => u });
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:/);
    expect(html).toContain('dossier-palette');
  });

  it('puts copied text on the clipboard', () => {
    const { send } = setup('> quote\n');
    const write = vi.spyOn(vscode.env.clipboard, 'writeText');
    send({ type: 'copy', text: 'quote' });
    expect(write).toHaveBeenCalledWith('quote');
    write.mockRestore();
  });

  it('shows the BlackOps mark on the preview tab', () => {
    const { panel } = setup('# Hi\n');
    expect(String(panel.iconPath.dark)).toContain('media/dossier-dark.svg');
    expect(String(panel.iconPath.light)).toContain('media/dossier-light.svg');
  });

  it('writes an edit to the file and saves it', async () => {
    const { doc, send } = setup('- [ ] task\nnext\n');
    send({ type: 'ready' });
    send({ type: 'edit', seq: 1, changes: [{ from: { line: 0, ch: 3 }, to: { line: 0, ch: 4 }, insert: 'x' }] });
    await settle();
    expect(doc.getText()).toBe('- [x] task\nnext\n');
    expect(doc.saves).toBe(1);
    expect(doc.isDirty).toBe(false);
  });

  it('applies edits in order', async () => {
    const { doc, send } = setup('abc');
    send({ type: 'ready' });
    send({ type: 'edit', seq: 1, changes: [{ from: { line: 0, ch: 3 }, to: { line: 0, ch: 3 }, insert: 'd' }] });
    send({ type: 'edit', seq: 2, changes: [{ from: { line: 0, ch: 4 }, to: { line: 0, ch: 4 }, insert: 'e' }] });
    await settle();
    expect(doc.getText()).toBe('abcde');
  });

  it('keeps CRLF line endings', async () => {
    const { doc, send, posted } = setup('a\r\nb', EndOfLine.CRLF);
    send({ type: 'ready' });
    expect(posted[0]).toMatchObject({ eol: '\r\n' });
    send({ type: 'edit', seq: 1, changes: [{ from: { line: 1, ch: 1 }, to: { line: 1, ch: 1 }, insert: '\r\nc' }] });
    await settle();
    expect(doc.getText()).toBe('a\r\nb\r\nc');
  });

  it('passes changes made elsewhere back to the preview', async () => {
    const { doc, send, posted } = setup('one\n');
    send({ type: 'ready' });
    posted.length = 0;
    editDocument(doc, new vscode.Range(new vscode.Position(0, 3), new vscode.Position(0, 3)), ' two');
    expect(posted).toEqual([{ type: 'update', text: 'one two\n', ackSeq: 0 }]);
  });

  it('resyncs after a change lands while its own edits are in flight', async () => {
    const { doc, send, posted } = setup('x\n');
    send({ type: 'ready' });
    posted.length = 0;
    send({ type: 'edit', seq: 1, changes: [{ from: { line: 0, ch: 1 }, to: { line: 0, ch: 1 }, insert: 'y' }] });
    editDocument(doc, new vscode.Range(new vscode.Position(1, 0), new vscode.Position(1, 0)), 'z');
    await settle();
    expect(doc.getText()).toBe('xy\nz');
    expect(posted.at(-1)).toEqual({ type: 'update', text: 'xy\nz', ackSeq: 1 });
  });
});
