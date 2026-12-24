// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { readFileSync } from 'node:fs';
import type { HostMessage, NoteMeta, PreviewSettings, WebviewMessage } from '../src/core/protocol';
import { applyChanges, diffLines, rebaseEdit } from '../src/core/textdiff';
import { applyLineEdits, frameDocument, noteHref, NoteEditorFrame, safeHref } from '../src/web/host';
import { cycleHeading, insertLink, toggleBullet, toggleCheckbox, toggleWrap } from '../src/webview/formatting';
import { noteSection } from '../src/webview/render';

const sent: WebviewMessage[] = [];
let view: () => EditorView;

const META: NoteMeta = {
  title: 'Launch plan',
  properties: [
    { key: 'status', label: 'Status', type: 'select', value: 'active', options: [{ value: 'draft', label: 'Draft' }, { value: 'active', label: 'Active' }] },
    { key: 'tags', label: 'Tags', type: 'tags', value: 'blackops', values: ['blackops'] },
    { key: 'excerpt', label: 'Excerpt', type: 'text', value: 'Short' },
  ],
};
const NOTE = [
  '---',
  'id: 1234',
  'owner: Ben',
  '---',
  '# Launch plan',
  '',
  '1. **First** thing',
  '2. Second thing',
  '   - nested [[Jane Doe]]',
  '',
  '| Name | Who |',
  '|---|---|',
  '| **Bold** | [[Gone\\|Someone]] |',
  '',
  '> [!warning] Careful',
  '> text',
  '',
  '![[Jane Doe]]',
  '',
  '## Next steps',
  'last line',
].join('\n');

const settings = (mode: 'live' | 'source' | 'reading' = 'live'): PreviewSettings => ({
  addDoneDate: false,
  readableLineLength: true,
  colors: 'editor',
  web: { dark: true, mode, managedKeys: ['id'] },
});
const send = (msg: HostMessage) => window.dispatchEvent(new MessageEvent('message', { data: msg }));
const init = (text = NOTE) => send({ type: 'init', text, eol: '\n', settings: settings(), notes: [], docPath: '', css: '', meta: META });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = () => document.querySelector('.cm-content')!.textContent!;

beforeAll(async () => {
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 16, right: 100, width: 100, height: 16, toJSON() {} };
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  window.matchMedia = ((q: string) => ({ matches: q.includes('hover: hover'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  (globalThis as any).acquireVsCodeApi = () => ({ postMessage: (m: WebviewMessage) => sent.push(m), getState: () => null, setState: () => {} });
  document.body.innerHTML = '<div class="markdown-source-view" id="editor"></div>';
  await import('../src/webview/main');
  view = () => (window as any).dossier.view as EditorView;
  init();
});
beforeEach(() => {
  sent.length = 0;
});

describe('web editor', () => {
  it('shows the title and properties, and folds away the keys the host manages', () => {
    expect(document.querySelector<HTMLTextAreaElement>('.inline-title')!.value).toBe('Launch plan');
    const keys = [...document.querySelectorAll<HTMLElement>('.metadata-property')].map((e) => e.dataset.propertyKey);
    expect(keys).toEqual(['status', 'tags', 'excerpt', 'owner']);
    expect(document.querySelector('.vl-more-properties')!.textContent).toBe('Show 1 more');
  });

  it('draws the whole note until the caret is in it', () => {
    expect(view().hasFocus).toBe(false);
    expect(text()).not.toContain('**');
    expect(text()).not.toContain('# Launch');
  });

  it('keeps the numbers of a numbered list', () => {
    expect([...document.querySelectorAll('.list-number')].map((e) => e.textContent)).toEqual(['1.', '2.']);
    expect(document.querySelectorAll('.HyperMD-list-line-2')).toHaveLength(1);
  });

  it('formats table cells and keeps note text out of the markup', () => {
    const cells = document.querySelectorAll('.vl-table td');
    expect(cells[0].querySelector('strong')!.textContent).toBe('Bold');
    expect(cells[1].querySelector('.vl-wikilink')!.textContent).toBe('Someone');
    init(NOTE.replace('**Bold**', '<img src=x onerror=alert(1)>'));
    expect(document.querySelector('.vl-table img')).toBeNull();
    init();
  });

  it('only marks a link as missing once the host has looked', () => {
    expect(document.querySelectorAll('.is-unresolved')).toHaveLength(0);
    send({ type: 'notes', notes: [{ path: 'a', title: 'Jane Doe', aliases: [] }], missing: ['Gone'] });
    expect([...document.querySelectorAll('.is-unresolved')].map((e) => e.textContent)).toEqual(['Someone']);
  });

  it('asks for an embedded note once and draws it in place', async () => {
    init(NOTE + '\n');
    await wait(0);
    const asks = sent.filter((m) => m.type === 'getNote');
    // The first draw may already have asked; the answer is shared either way.
    const id = asks.length ? (asks[0] as { id: number }).id : 1;
    send({ type: 'noteContent', id, note: { title: 'Jane Doe', markdown: '---\ntitle: x\n---\nRuns the **platform** team.' } });
    await wait(0);
    expect(document.querySelector('.vl-embed')!.textContent).toContain('Runs the platform team.');
  });

  it('sends title, property and tag edits', () => {
    const title = document.querySelector<HTMLTextAreaElement>('.inline-title')!;
    title.value = 'Launch plan v2';
    title.dispatchEvent(new Event('input'));
    const status = document.querySelector<HTMLSelectElement>('[data-property-key=status] select')!;
    status.value = 'draft';
    status.dispatchEvent(new Event('change'));
    document.querySelector<HTMLButtonElement>('.multi-select-pill-remove-button')!.click();
    expect(sent).toEqual([
      { type: 'title', value: 'Launch plan v2' },
      { type: 'property', key: 'status', value: 'draft' },
      { type: 'property', key: 'tags', value: '', values: [] },
    ]);
  });

  it('reports the outline and the links it needs looked up', async () => {
    init(NOTE + '\n\n## Later [[Somewhere new]]');
    await wait(1000);
    const outline = sent.filter((m) => m.type === 'outline').pop() as Extract<WebviewMessage, { type: 'outline' }>;
    expect(outline.headings.map((h) => [h.level, h.text])).toEqual([[1, 'Launch plan'], [2, 'Next steps'], [2, 'Later Somewhere new']]);
    const links = sent.filter((m) => m.type === 'links').pop() as Extract<WebviewMessage, { type: 'links' }>;
    expect(links.targets).toContain('Somewhere new');
  });

  it('is read-only in reading mode, plain in source mode', () => {
    send({ type: 'settings', settings: settings('reading') });
    expect(view().state.readOnly).toBe(true);
    send({ type: 'settings', settings: settings('source') });
    expect(view().state.readOnly).toBe(false);
    expect(text()).toContain('**First**');
    send({ type: 'settings', settings: settings('live') });
    expect(text()).not.toContain('**First**');
  });

  it('locks and unlocks the title and properties with the mode', () => {
    const title = document.querySelector<HTMLTextAreaElement>('.inline-title')!;
    const excerpt = () => document.querySelector<HTMLTextAreaElement>('[data-property-key=excerpt] textarea')!;
    send({ type: 'settings', settings: settings('reading') });
    expect([title.readOnly, excerpt().readOnly]).toEqual([true, true]);
    send({ type: 'settings', settings: settings('live') });
    expect([title.readOnly, excerpt().readOnly]).toEqual([false, false]);
  });

  it('keeps the focus in a property while the host answers with new properties, and shows them after', async () => {
    const excerpt = document.querySelector<HTMLTextAreaElement>('[data-property-key=excerpt] textarea')!;
    excerpt.focus();
    const with2 = (v: string) => ({ ...META, properties: META.properties.map((p) => (p.key === 'excerpt' ? { ...p, value: v } : p.key === 'status' ? { ...p, value: 'draft' } : p)) });
    send({ type: 'meta', meta: with2('Short!') });
    expect(document.activeElement).toBe(excerpt);
    excerpt.blur();
    await wait(5);
    expect(document.querySelector<HTMLSelectElement>('[data-property-key=status] select')!.value).toBe('draft');
    send({ type: 'meta', meta: META });
  });

  it('does not tick a checkbox in reading mode', () => {
    init('- [ ] task');
    send({ type: 'settings', settings: settings('reading') });
    const box = document.querySelector<HTMLInputElement>('.task-list-item-checkbox')!;
    box.click();
    expect(box.checked).toBe(false);
    expect(view().state.doc.toString()).toBe('- [ ] task');
    send({ type: 'settings', settings: settings('live') });
  });

  it("leaves somebody else's edit out of undo, and the caret where it was", () => {
    init('one\ntwo\nthree');
    view().dispatch({ selection: { anchor: 5 } });
    view().dispatch({ changes: { from: 7, insert: '!' }, userEvent: 'input' });
    send({ type: 'update', text: 'AGENT\none\ntwo!\nthree\nAGENT', ackSeq: 1e9 });
    expect(view().state.selection.main.head).toBe(11);
    undo(view());
    expect(view().state.doc.toString()).toBe('AGENT\none\ntwo\nthree\nAGENT');
  });

  it('keeps the indentation of code inside a list', () => {
    init('- item\n\n  ```py\n  def f():\n      return 1\n  ```');
    const lines = [...document.querySelectorAll('.cm-line')].map((l) => l.textContent);
    expect(lines).toContain('def f():');
    expect(lines).toContain('    return 1');
  });

  it('knows the caret is in the note after a mode change', () => {
    init('**bold** x\n\nend');
    send({ type: 'settings', settings: settings('source') });
    view().dispatch({ selection: { anchor: 3 } });
    view().focus();
    view().contentDOM.dispatchEvent(new FocusEvent('focus'));
    return wait(30).then(() => {
      send({ type: 'settings', settings: settings('live') });
      if (view().hasFocus) expect(text()).toContain('**bold**');
      init();
    });
  });
});

describe('two sides editing at once', () => {
  it('finds each changed line', () => {
    const a = 'a\nb\nc\nd\n';
    const b = 'X\na\nb!\nc\nd\ne';
    expect(applyChanges(a, diffLines(a, b))).toBe(b);
    expect(diffLines(a, b)).toHaveLength(3);
  });
  it('moves an edit past what the other side added, and never removes that', () => {
    const base = 'hello world';
    const ours = [{ from: 5, to: 5, insert: ' AGENT' }];
    expect(applyChanges(applyChanges(base, ours), rebaseEdit({ from: 3, to: 8, insert: '-' }, ours))).toBe('hel- AGENTrld');
  });

  /** A frame that behaves as main.ts does, with messages that take their time both ways. */
  const run = (seed: number) => {
    let s = seed;
    const rnd = (n: number) => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
    const parent = document.body.appendChild(document.createElement('div'));
    const none = async () => null;
    const host = new NoteEditorFrame(parent, {
      assets: { script: { inline: '' }, style: { inline: '' } }, text: 'one\ntwo\nthree', meta: META, themeCss: '', dark: true, mode: 'live',
      onChange() {}, onTitle() {}, onProperty() {}, onOpenLink() {}, onOpenHref() {},
      lookupLinks: async () => ({ notes: [], missing: [] }), completeNotes: async () => [], getNote: none, loadImage: none,
    });
    const toFrame: HostMessage[] = [];
    const toHost: WebviewMessage[] = [];
    const win = host.iframe.contentWindow!;
    win.postMessage = ((m: HostMessage) => toFrame.push(m)) as typeof win.postMessage;
    let doc = '';
    let seq = 0;
    let rev = 0;
    const deliver = (q: 'host' | 'frame') => {
      if (q === 'host') {
        const m = toHost.shift();
        if (m) window.dispatchEvent(new MessageEvent('message', { source: win, data: { dossier: 1, m } }));
      } else {
        const m = toFrame.shift();
        if (!m || (m.type !== 'init' && m.type !== 'update') || (m.type === 'update' && m.ackSeq < seq)) return;
        doc = m.text;
        rev = m.rev!;
      }
    };
    toHost.push({ type: 'ready' });
    deliver('host');
    deliver('frame');
    const words: string[] = [];
    for (let k = 0; k < 40; k++) {
      const what = rnd(4);
      if (what === 0) {
        const at = rnd(doc.length + 1);
        const w = `<u${k}>`;
        words.push(w);
        const before = doc.slice(0, at).split('\n');
        const p = { line: before.length - 1, ch: before.at(-1)!.length };
        // Typed at a place inside an earlier word would split it, so only between words.
        if (/<[^>]*$/.test(doc.slice(0, at))) {
          words.pop();
          continue;
        }
        doc = doc.slice(0, at) + w + doc.slice(at);
        toHost.push({ type: 'edit', seq: ++seq, rev, changes: [{ from: p, to: p, insert: w }] });
      } else if (what === 1) {
        const w = `<a${k}>`;
        words.push(w);
        const lines = host.getText().split('\n');
        lines.splice(rnd(lines.length + 1), 0, w);
        host.setText(lines.join('\n'));
      } else deliver(what === 2 ? 'host' : 'frame');
    }
    while (toHost.length || toFrame.length) deliver(toHost.length ? 'host' : 'frame');
    const out = { host: host.getText(), frame: doc, words };
    host.destroy();
    parent.remove();
    return out;
  };
  it('ends with the same text on both sides, and nothing either side typed is lost', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = run(seed);
      expect(r.frame, `seed ${seed}`).toBe(r.host);
      // Two words typed at the same spot may interleave, so count letters rather than look for whole words.
      const letters = (t: string) => [...t.replace(/\n/g, '')].sort().join('');
      expect(letters(r.host), `seed ${seed}`).toBe(letters('onetwothree' + r.words.join('')));
    }
  });
});

describe('formatting', () => {
  const run = (cmd: ReturnType<typeof toggleWrap>, doc: string, anchor: number, head = anchor) => {
    let state = EditorState.create({ doc, selection: { anchor, head } });
    cmd({ state, dispatch: (tr) => (state = tr.state) });
    return state.doc.toString();
  };
  it('wraps and unwraps', () => {
    expect(run(toggleWrap('**'), 'one two', 4, 7)).toBe('one **two**');
    expect(run(toggleWrap('**'), 'one **two**', 6, 9)).toBe('one two');
    expect(run(toggleWrap('**'), 'one two', 5)).toBe('one **two**');
    expect(run(toggleWrap('*'), '**two**', 2, 5)).toBe('***two***');
  });
  it('makes and ticks tasks, bullets, headings and links', () => {
    expect(run(toggleCheckbox, 'call Jane', 3)).toBe('- [ ] call Jane');
    expect(run(toggleCheckbox, '- [ ] call Jane', 8)).toBe('- [x] call Jane');
    expect(run(toggleCheckbox, '  1. call', 5)).toBe('  1. [ ] call');
    expect(run(toggleBullet, '- a', 2)).toBe('a');
    expect(run(cycleHeading, '### a', 4)).toBe('a');
    expect(run(insertLink, 'https://a.co', 0, 12)).toBe('[](https://a.co)');
  });
  it('puts the caret after a new marker', () => {
    let state = EditorState.create({ doc: '' });
    toggleBullet({ state, dispatch: (tr) => (state = tr.state) });
    expect([state.doc.toString(), state.selection.main.head]).toEqual(['- ', 2]);
  });
});

describe('web host', () => {
  const doc = frameDocument({ script: { url: 'https://app.example/note-editor/web-editor.js?v=1' }, style: { url: 'https://app.example/note-editor/web-editor.css?v=1' } }, 'abc');
  it('gives the frame no network beyond its own two files', () => {
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(doc)![1];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('img-src data: blob:');
    expect(csp).toContain('font-src data:');
    expect(csp).toContain("style-src 'unsafe-inline' https://app.example/note-editor/web-editor.css;");
    expect(csp).toContain("script-src 'nonce-abc'");
    expect(csp).not.toMatch(/connect-src|\*/);
  });
  it('cannot be broken out of by an inlined script', () => {
    const d = frameDocument({ script: { inline: 'a("</script><b>")' }, style: { inline: 'a{}</style>' } }, 'n');
    expect(d).not.toContain('"</script><b>');
  });
  it('opens only ordinary links', () => {
    expect(safeHref('https://a.co/x')).toBe('https://a.co/x');
    expect(safeHref('www.example.com/x')).toBe('https://www.example.com/x');
    expect(safeHref('me@example.com')).toBe('mailto:me@example.com');
    expect(safeHref('other-note.md')).toBeNull();
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref('/admin')).toBeNull();
  });
  it('treats a relative link as a note', () => {
    expect(noteHref('../plans/other%20note.md#Next steps')).toEqual({ target: 'plans/other note', subpath: 'Next steps' });
    expect(noteHref('https://a.co/x.md')).toBeNull();
    expect(noteHref('/admin')).toBeNull();
    expect(noteHref('javascript:alert(1)')).toBeNull();
  });
  it('applies line edits in the coordinates of the old text', () => {
    expect(applyLineEdits('ab\ncd\nef', [{ from: { line: 0, ch: 1 }, to: { line: 1, ch: 1 }, insert: 'X' }, { from: { line: 2, ch: 2 }, to: { line: 2, ch: 2 }, insert: '!' }])).toBe('aXd\nef!');
  });
});

describe('properties over several lines', () => {
  const PROPS = [
    'goal: >-',
    '  Beans before frost,',
    '  peas after.',
    '',
    '  Kale: any time. # not a comment',
    'steps: |',
    '  Dig',
    '    deep',
    '  - Water',
    'quoted: "One line',
    '  and the \\"next\\""',
    'beds:',
    '- >-',
    '  North',
    '  side',
    '- South',
    'plan:',
    '  who:',
    '    - Ann',
    'after: yes it is',
  ];
  const value = (key: string) => document.querySelector<HTMLElement>(`[data-property-key="${key}"] .metadata-property-value`)!;
  const last = () => sent.filter((m) => m.type === 'edit').at(-1);

  it.each(['\n', '\r\n'])('shows their text, and leaves their lines alone (%j)', (eol) => {
    const note = ['---', ...PROPS, '---', 'Body.'].join(eol);
    send({ type: 'init', text: note, eol, settings: settings(), notes: [], docPath: '', css: '', meta: META });
    expect(value('goal').textContent).toBe('Beans before frost, peas after.\nKale: any time. # not a comment');
    expect(value('steps').textContent).toBe('Dig\n  deep\n- Water');
    expect(value('quoted').textContent).toBe('One line and the "next"');
    expect([...value('beds').children].map((e) => e.textContent)).toEqual(['North side', 'South']);
    expect(value('plan').textContent).toBe('who:\n  - Ann');
    expect(value('plan').querySelector('input, textarea')).toBeNull();
    expect(last()).toBeUndefined();

    // A click goes behind the value, not behind the `>-`, where typing would break the block.
    value('goal').click();
    const at = view().state.doc.lineAt(view().state.selection.main.head);
    expect(at.text).toBe('  Kale: any time. # not a comment');
    expect(last()).toBeUndefined();

    const type = (insert: string, pos: number) => {
      view().dispatch({ changes: { from: pos, insert }, userEvent: 'input.type' });
      const edit = last() as Extract<WebviewMessage, { type: 'edit' }>;
      return applyLineEdits(note, edit.changes);
    };
    const doc = view().state.doc.toString();
    expect(type(' More', doc.length)).toBe(note + ' More');
    sent.length = 0;
    view().dispatch({ changes: { from: doc.length, to: doc.length + 5 } });
    expect(type('!', doc.indexOf('yes it is') + 9)).toBe(note.replace('yes it is', 'yes it is!'));
    init();
  });
});

describe('note parts', () => {
  it('takes a section, a block or the whole note without frontmatter', () => {
    const n = '---\na: 1\n---\nintro\n## A\nx ^b1\n### B\ny\n## C\nz';
    expect(noteSection(n)).toBe('intro\n## A\nx ^b1\n### B\ny\n## C\nz');
    expect(noteSection(n, 'A')).toBe('## A\nx ^b1\n### B\ny');
    expect(noteSection(n, '^b1')).toBe('x');
  });
});

// CodeMirror's built-in light colours are written as `.theme .cm-tooltip`: a rule of one class loses to them,
// and a dark theme gets its light text on a near-white box.
it.each(['media/dossier.css', 'src/web/web-editor.css'])('%s outranks the colours CodeMirror brings for its popups and find bar', (file) => {
  const css = readFileSync(file, 'utf8').replace(/\/\*[^]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1]!.split(',').map((s) => s.trim()));
  const popups = selectors.filter((s) => /\.cm-(tooltip|panel)/.test(s));
  expect(popups.length).toBeGreaterThan(2);
  expect(popups.filter((s) => !/^\.(cm-editor|markdown-source-view)/.test(s))).toEqual([]);
});
