// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GRAPH_BODY, GRAPH_CSS, type GraphViewMessage } from '../src/graphPanel';
import type { Graph } from '../src/core/graph';

const sent: GraphViewMessage[] = [];
const calls: { select: (string | null)[]; data: number; cinematic: boolean[]; fit: number } = { select: [], data: 0, cinematic: [], fit: 0 };
let onSelect: ((node: { id: string } | null) => void) | undefined;

// WebGL isn't in jsdom: stand in for the renderer and record what the page asks of it.
vi.mock('../src/webview/graphRenderer', () => ({
  BrainGraphRenderer: class {
    constructor(_el: HTMLElement, opts: { onSelect?: (n: { id: string } | null) => void }) {
      onSelect = opts.onSelect;
    }
    setData() {
      calls.data += 1;
    }
    select(id: string | null) {
      calls.select.push(id);
    }
    setCinematic(on: boolean) {
      calls.cinematic.push(on);
    }
    fit() {
      calls.fit += 1;
    }
  },
}));

const graph: Graph = {
  clustered: false,
  noteCount: 2,
  nodes: [
    { id: 'sections/a.md', kind: 'note', label: 'Alpha', degree: 1, size: 1, noteId: 'sections/a.md', excerpt: 'About alpha.' },
    { id: 'sections/b.md', kind: 'note', label: 'Beta', degree: 1, size: 1, noteId: 'sections/b.md' },
  ],
  links: [{ source: 'sections/a.md', target: 'sections/b.md', kind: 'wikilink', weight: 1 }],
};

const $ = (id: string) => document.getElementById(id)!;
const send = (g: Graph) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'graph', graph: g, name: 'Movies' } }));

beforeAll(async () => {
  document.head.innerHTML = `<style>${GRAPH_CSS}</style>`;
  document.body.innerHTML = GRAPH_BODY;
  (globalThis as any).acquireVsCodeApi = () => ({ postMessage: (m: GraphViewMessage) => sent.push(m) });
  await import('../src/webview/graph');
});

describe('brain graph webview', () => {
  it('asks for the graph, then shows its counts', () => {
    expect(sent[0]).toEqual({ type: 'ready' });
    // Until the graph arrives only "Building the graph…" shows, not the empty-brain message.
    expect(getComputedStyle($('empty')).display).toBe('none');
    expect(getComputedStyle($('panel')).display).toBe('none');
    send(graph);
    expect($('count').textContent).toBe('Movies: 2 notes, 1 link');
    expect($('empty').hidden).toBe(true);
    expect(calls.data).toBe(1);
  });

  it('opens the panel on a click, walks to a neighbor, and opens the note', () => {
    onSelect!({ id: 'sections/a.md' });
    expect($('panel').hidden).toBe(false);
    expect($('p-title').textContent).toBe('Alpha');
    expect($('p-meta').textContent).toBe('Note · 1 connection');
    expect($('p-excerpt').textContent).toBe('About alpha.');
    ($('p-neighbors').querySelector('button') as HTMLButtonElement).click();
    expect(calls.select.at(-1)).toBe('sections/b.md');
    expect($('p-title').textContent).toBe('Beta');
    ($('p-open') as HTMLButtonElement).click();
    expect(sent.at(-1)).toEqual({ type: 'open', path: 'sections/b.md' });
  });

  it('closes the panel when a live update removes the note', () => {
    send({ ...graph, noteCount: 1, nodes: [graph.nodes[0]], links: [] });
    expect($('panel').hidden).toBe(true);
  });

  it('cinematic hides the controls, and Esc brings them back', () => {
    ($('cinematic') as HTMLButtonElement).click();
    expect(document.body.classList.contains('cinematic')).toBe(true);
    expect(calls.cinematic.at(-1)).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.body.classList.contains('cinematic')).toBe(false);
    expect(calls.cinematic.at(-1)).toBe(false);
    ($('fit') as HTMLButtonElement).click();
    expect(calls.fit).toBe(1);
  });

  it('shows the empty state for a brain with no notes', () => {
    send({ nodes: [], links: [], clustered: false, noteCount: 0 });
    expect($('empty').hidden).toBe(false);
  });
});
