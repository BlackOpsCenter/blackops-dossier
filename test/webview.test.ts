// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import type { HostMessage, WebviewMessage } from '../src/core/protocol';
import type { NoteEntry } from '../src/core/resolve';

const sent: WebviewMessage[] = [];
let view: () => EditorView;

const notes: NoteEntry[] = [
  { path: 'people/jane-doe.md', title: 'Jane Doe', aliases: ['Jane'], excerpt: 'Runs the platform team.' },
  { path: 'sections/alpha/project-alpha-overview.md', title: 'Project Alpha overview', aliases: ['Alpha'] },
];

const NOTE = [
  '---',
  'title: Daily note 2026-12-01',
  'tags: [daily]',
  '---',
  '## To-dos',
  '',
  '- [ ] Send the plan to [[Jane Doe]] 📅 2000-01-01',
  '- [x] Book the room ✅ 2026-11-30',
  '- [ ] Ask about [[Hosting choice]]',
  '',
  'Some **bold** and ==marked== text with #alpha and [[Alpha|the project]].',
  '',
  'last line',
].join('\n');

function send(msg: HostMessage) {
  window.dispatchEvent(new MessageEvent('message', { data: msg }));
}

function init(text: string, eol = '\n') {
  send({ type: 'init', text, eol, settings: { addDoneDate: true, readableLineLength: true, colors: 'dossier' }, notes, docPath: 'daily/today.md', css: '', cursor: { line: 12, ch: 0 } });
}

beforeAll(async () => {
  // Layout APIs jsdom doesn't implement.
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 16, right: 100, width: 100, height: 16, toJSON() {} };
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  (globalThis as any).acquireVsCodeApi = () => ({ postMessage: (m: WebviewMessage) => sent.push(m), getState: () => null, setState: () => {} });
  document.body.innerHTML = '<div class="markdown-source-view" id="editor"></div>';
  await import('../src/webview/main');
  view = () => (window as any).dossier.view as EditorView;
});

beforeEach(() => {
  sent.length = 0;
});

describe('live preview webview', () => {
  it('says it is ready, then renders the note', () => {
    init(NOTE);
    expect(view()).toBeTruthy();
    expect(view().state.doc.toString()).toBe(NOTE);
  });

  it('shows frontmatter as Properties', () => {
    const props = document.querySelector('.metadata-container');
    expect(props?.textContent).toContain('Properties');
    expect(props?.querySelector('.multi-select-pill')?.textContent).toBe('daily');
  });

  it('draws task checkboxes with the right state', () => {
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox')];
    expect(boxes.map((b) => b.checked)).toEqual([false, true, false]);
    expect(document.querySelector('.vl-task-done-text')?.textContent).toContain('Book the room');
  });

  it('draws wiki links, marks missing ones and uses the alias text', () => {
    const links = [...document.querySelectorAll<HTMLElement>('.vl-wikilink')];
    expect(links.map((l) => l.textContent)).toEqual(['Jane Doe', 'Hosting choice', 'the project']);
    expect(links.map((l) => l.classList.contains('is-unresolved'))).toEqual([false, true, false]);
    expect(links[0].title).toContain('Runs the platform team');
  });

  it('shows due dates as chips and flags overdue ones', () => {
    const chip = document.querySelector('.vl-date-due');
    expect(chip?.classList.contains('is-overdue')).toBe(true);
  });

  it('renders bold, highlight and tags without their markup', () => {
    expect(document.querySelector('.cm-strong')?.textContent).toBe('bold');
    expect(document.querySelector('.cm-highlight')?.textContent).toBe('marked');
    expect(document.querySelector('.cm-hashtag')?.textContent).toBe('#alpha');
    expect(document.querySelector('.HyperMD-header-2')).toBeTruthy();
  });

  it('ticks a task on click and sends one small edit with the done date', () => {
    const box = document.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox')[0];
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    const edits = sent.filter((m) => m.type === 'edit') as Extract<WebviewMessage, { type: 'edit' }>[];
    expect(edits).toHaveLength(1);
    const line = view().state.doc.line(7).text;
    expect(line).toMatch(/^- \[x\] Send the plan to \[\[Jane Doe\]\] 📅 2000-01-01 ✅ \d{4}-\d{2}-\d{2}$/);
    // The edit touches only line 7 (index 6).
    expect(edits[0].changes.every((c) => c.from.line === 6 && c.to.line === 6)).toBe(true);
  });

  it('opens a wiki link on click', () => {
    const link = document.querySelector<HTMLElement>('.vl-wikilink')!;
    link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    expect(sent).toContainEqual({ type: 'openLink', target: 'Jane Doe', subpath: undefined, side: false });
  });

  it('applies outside changes and ignores stale snapshots', () => {
    const changed = NOTE.replace('last line', 'last line, edited elsewhere');
    send({ type: 'update', text: changed, ackSeq: 0 }); // older than our edit: ignored
    expect(view().state.doc.toString()).not.toContain('edited elsewhere');
    send({ type: 'update', text: changed, ackSeq: 999 });
    expect(view().state.doc.toString()).toContain('edited elsewhere');
    expect(sent.filter((m) => m.type === 'edit')).toHaveLength(0); // no echo
  });

  it('keeps CRLF files as CRLF', () => {
    const crlf = 'a\r\n- [ ] b\r\nc';
    init(crlf, '\r\n');
    sent.length = 0;
    expect(view().state.doc.lines).toBe(3);
    view().dispatch({ changes: { from: 1, insert: '\nnew' } });
    const edit = sent.find((m) => m.type === 'edit') as Extract<WebviewMessage, { type: 'edit' }>;
    expect(edit.changes[0]).toEqual({ from: { line: 0, ch: 1 }, to: { line: 0, ch: 1 }, insert: '\r\nnew' });
  });
  it('puts a copy button on each quote and code block that copies its plain text', () => {
    const doc = ['Intro', '', '> Quoted **words** here', '> and [[Jane Doe|Jane]].', '', '```js', 'const a = 1;', '```', '', 'end'].join('\n');
    init(doc);
    view().dispatch({ selection: { anchor: doc.length } });
    const quoteBtn = document.querySelector<HTMLButtonElement>('.vl-copy-quote')!;
    const codeBtn = document.querySelector<HTMLButtonElement>('.vl-copy-code')!;
    expect(quoteBtn.getAttribute('aria-label')).toBe('Copy quote');
    expect(codeBtn.getAttribute('aria-label')).toBe('Copy code');
    sent.length = 0;
    quoteBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    quoteBtn.click();
    codeBtn.click();
    expect(sent).toEqual([
      { type: 'copy', text: 'Quoted words here\nand Jane.' },
      { type: 'copy', text: 'const a = 1;' },
    ]);
    expect(quoteBtn.classList.contains('is-copied')).toBe(true);
    expect(quoteBtn.textContent).toBe('Copied');
    // The press didn't move the caret into the quote (which would show its Markdown).
    expect(view().state.selection.main.head).toBe(doc.length);
    expect(sent.some((m) => m.type === 'edit')).toBe(false);
  });

  it('gives one button to a quote with a nested quote', () => {
    init('> outer\n> > inner\n\nend');
    expect(document.querySelectorAll('.vl-copy-quote')).toHaveLength(1);
  });
  it('uses the BlackOps Dossier palette unless colors is set to editor', () => {
    init(NOTE);
    expect(document.body.classList.contains('dossier-palette')).toBe(true);
    send({ type: 'settings', settings: { addDoneDate: true, readableLineLength: true, colors: 'editor' } } as HostMessage);
    expect(document.body.classList.contains('dossier-palette')).toBe(false);
    init(NOTE);
    expect(document.body.classList.contains('dossier-palette')).toBe(true);
  });
});
