/**
 * Clicks land on the line they were made on. That depends on what a stylesheet does to the height of a
 * block, which jsdom can't say, so the built editor runs in a real Chrome. Set CHROME to its path when it
 * isn't found; without one these are skipped, but never in CI.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));

const TALL = '---\nseason: spring\n---\nAbove.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nBelow the table.\n\n![[Seeds]]\n\nBelow the embed.\n\n---\n\nBelow the rule.\n\n> [!tip] Water early\n> Before noon.\n\n| C | D |\n|---|---|\n| 3 | 4 |\n\n```js\ncode\n```\n\n## Heading\n\nBelow it all.';
const SHORT = 'Above.\n\n![[pic.png]]\n\nBelow the picture.';
/** What a theme may do to every block there is. */
const MARGINS =
  '.cm-line{margin:7px 0}.cm-embed-block,.vl-embed{margin:40px 0 !important}.vl-table,.cm-table-widget{margin:30px 0}.vl-table table{margin:25px 0}.metadata-container{margin:20px 0 45px}.inline-title{margin:30px 0}hr{margin:50px 0}.image-embed{margin:20px 0;display:block}';

/** Runs in the page: clicks the middle of every line and says where the caret went. */
async function clickEveryLine(web: boolean, note: string, css: string) {
  const w = window as any;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const send = (m: object) => window.postMessage(m, '*');
  const settings = { addDoneDate: false, readableLineLength: true, colors: 'editor', ...(web ? { web: { dark: true, mode: 'live', managedKeys: [] } } : {}) };
  const meta = web ? { title: 'Plan', properties: [{ key: 'tags', label: 'Tags', type: 'tags', value: '', values: ['garden'] }] } : undefined;
  const picture = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="300" height="140"/>'], { type: 'image/svg+xml' });
  w.host = (m: any) => {
    if (m.type === 'getNote') setTimeout(() => send({ type: 'noteContent', id: m.id, note: { title: 'Seeds', markdown: '# Seeds\n\nBeans in May.' } }), 50);
    if (m.type === 'resolveImage') setTimeout(() => send({ type: 'image', id: m.id, src: null, blob: picture }), 400);
  };
  send({ type: 'init', text: note, eol: '\n', settings, notes: [], docPath: '', css, meta });
  await wait(900);
  const view = w.dossier.view;
  const lines = () => [...view.contentDOM.children].filter((el: Element) => el.classList.contains('cm-line')) as HTMLElement[];
  const numberOf = (pos: number) => view.state.doc.lineAt(pos).number;
  const wrong: string[] = [];
  const first = numberOf(note.indexOf('Above'));
  let clicked = 0;
  // Without a selection change in between: that measures the lines again, and would hide a late picture.
  for (let i = 0; i < lines().length; i++) {
    const el = lines()[i];
    if (el.querySelector('.vl-embed, .vl-image')) continue;
    const text = document.createRange();
    text.selectNodeContents(el);
    const box = [...text.getClientRects()].filter((r) => r.width > 2).at(-1) ?? el.getBoundingClientRect();
    const want = numberOf(view.posAtDOM(el));
    const at = view.posAtCoords({ x: box.left + 3, y: (box.top + box.bottom) / 2 }, false);
    clicked++;
    if (numberOf(at) !== want) wrong.push(`line ${want} went to ${numberOf(at)}`);
  }
  // The arrow keys use the same measurements. They pass a drawn table, and never go back up.
  let head = note.indexOf('Above');
  const passed = [first];
  for (let i = 0; i < 80; i++) {
    const next = view.moveVertically({ head, anchor: head, empty: true, assoc: 0 }, true).head;
    if (next === head) break;
    head = next;
    if (passed.at(-1) !== numberOf(head)) passed.push(numberOf(head));
  }
  return { clicked, wrong, passed };
}

type Result = { clicked: number; wrong: string[]; passed: number[] };
let browser: ChildProcess;
let socket: WebSocket;
const dir = mkdtempSync(join(tmpdir(), 'dossier-layout-'));
const waiting = new Map<number, (r: any) => void>();
let calls = 0;
/** One DevTools call. */
const call = (method: string, params: object = {}, sessionId?: string) =>
  new Promise<any>((resolve, reject) => {
    const id = ++calls;
    waiting.set(id, (r) => (r.error ? reject(new Error(`${method}: ${r.error.message}`)) : resolve(r.result)));
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
async function startChrome() {
  browser = spawn(chrome!, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${dir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise<string>((resolve, reject) => {
    let said = '';
    browser.stderr!.on('data', (d) => {
      said += d;
      const found = /DevTools listening on (ws:\S+)/.exec(said);
      if (found) resolve(found[1]);
    });
    browser.on('exit', () => reject(new Error(`Chrome stopped: ${said.slice(-500)}`)));
  });
  socket = new WebSocket(url);
  socket.onmessage = (e) => {
    const r = JSON.parse(String(e.data));
    waiting.get(r.id)?.(r);
    waiting.delete(r.id);
  };
  await new Promise((r) => (socket.onopen = r));
}

async function run(web: boolean, note: string, css: string, width: number): Promise<Result> {
  const js = readFileSync(join(root, web ? 'dist/web-editor.js' : 'dist/webview.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
  const sheet = readFileSync(join(root, web ? 'dist/web-editor.css' : 'media/dossier.css'), 'utf8');
  const file = join(dir, `page-${++calls}.html`);
  writeFileSync(
    file,
    `<!doctype html><meta charset="utf-8"><style>${sheet}</style><body class="dossier theme-dark ${web ? 'dossier-web' : 'vscode-dark'}">
<div class="workspace-leaf-content"><div class="view-content"><div class="markdown-source-view cm-s-obsidian mod-cm6 is-live-preview" id="editor"></div></div></div>
<script>window.host = () => {};
window.acquireVsCodeApi = () => ({ postMessage: (m) => window.host(m), getState: () => null, setState() {} });
addEventListener('message', (e) => { if (e.data.dossier) { e.stopImmediatePropagation(); window.host(e.data.m); } });</script>
<script>${js}</script>`,
  );
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  await call('Emulation.setDeviceMetricsOverride', { width, height: 1800, deviceScaleFactor: 1, mobile: false }, sessionId);
  await call('Page.enable', {}, sessionId);
  await call('Page.navigate', { url: pathToFileURL(file).href }, sessionId);
  for (let i = 0; i < 100; i++) {
    const { result } = await call('Runtime.evaluate', { expression: "document.readyState === 'complete' && 'dossier' in window" }, sessionId);
    if (result.value) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const { result, exceptionDetails } = await call(
    'Runtime.evaluate',
    { expression: `(${clickEveryLine.toString()})(...${JSON.stringify([web, note, css])})`, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  await call('Target.closeTarget', { targetId });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

it('has a Chrome to run in when it matters', () => {
  if (process.env.CI) expect(chrome).toBeTruthy();
});

describe.skipIf(!chrome)('every line is where the editor thinks it is', () => {
  beforeAll(async () => {
    execFileSync('node', ['scripts/build-web.mjs'], { cwd: root, stdio: 'ignore' });
    execFileSync('node', ['scripts/build.mjs'], { cwd: root, stdio: 'ignore' });
    await startChrome();
  }, 60_000);
  afterAll(() => void browser?.kill());

  for (const host of ['web', 'vscode'])
    for (const [theme, css] of [['no theme', ''], ['a theme with margins on every block', MARGINS]])
      for (const width of [1100, 500])
        it(`${host}, ${theme}, ${width}px wide`, async () => {
          const tall = await run(host === 'web', TALL, css, width);
          expect(tall).toMatchObject({ wrong: [] });
          expect(tall.clicked).toBeGreaterThan(15);
          // Down passes every line in turn, except the lines of the two drawn tables.
          expect(tall.passed.slice(1).filter((n, i) => n - tall.passed[i] !== 1)).toEqual([9, 26]);
          expect(await run(host === 'web', SHORT, css, width)).toMatchObject({ clicked: 4, wrong: [] });
        }, 60_000);
});
