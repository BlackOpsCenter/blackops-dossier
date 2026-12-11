import { BrainGraphRenderer, type GraphNodeInput } from './graphRenderer';
import type { Graph, GraphNode } from '../core/graph';
import type { GraphHostMessage, GraphViewMessage } from '../graphPanel';

declare function acquireVsCodeApi(): { postMessage(msg: GraphViewMessage): void };

const vscode = acquireVsCodeApi();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const stage = $('stage');
const count = $('count');
const panel = $('panel');
const exit = $<HTMLButtonElement>('exit');
const empty = $('empty');

let graph: Graph | null = null;
let selected: GraphNode | null = null;
let cinematic = false;
let exitTimer: ReturnType<typeof setTimeout> | undefined;

const KIND_LABEL: Record<string, string> = { note: 'Note', tag: 'Tag', cluster: 'Cluster', agent: 'Agent' };

/** Null when this machine's VS Code can't draw WebGL: the page then says so instead of hanging. */
let renderer: BrainGraphRenderer | null = null;
try {
  renderer = new BrainGraphRenderer(stage, {
    onSelect: (node) => show(node ? byId(node.id) : null),
  });
} catch {
  renderer = null;
}

function byId(id: string): GraphNode | null {
  return graph?.nodes.find((n) => n.id === id) ?? null;
}

function neighbors(id: string): GraphNode[] {
  if (!graph) return [];
  const ids = new Set<string>();
  for (const l of graph.links) {
    if (l.source === id) ids.add(l.target);
    else if (l.target === id) ids.add(l.source);
  }
  return graph.nodes.filter((n) => ids.has(n.id)).sort((a, b) => b.degree - a.degree);
}

function show(node: GraphNode | null): void {
  selected = node;
  panel.hidden = !node;
  if (!node) return;
  const near = neighbors(node.id);
  $('p-title').textContent = node.label;
  $('p-meta').textContent = `${KIND_LABEL[node.kind] ?? 'Note'}${node.kind === 'cluster' ? ` of ${node.size} notes` : ''} · ${near.length} ${near.length === 1 ? 'connection' : 'connections'}`;
  $('p-excerpt').textContent = node.excerpt ?? '';
  $('p-open').hidden = !node.noteId;
  const list = $('p-neighbors');
  list.replaceChildren(
    ...near.slice(0, 24).map((n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = n.label;
      b.title = n.label;
      b.onclick = () => {
        renderer?.select(n.id);
        show(n);
      };
      return b;
    }),
  );
}

function setCinematic(on: boolean): void {
  cinematic = on;
  document.body.classList.toggle('cinematic', on);
  exit.hidden = true;
  if (on) show(null);
  renderer?.setCinematic(on);
}

$('fit').onclick = () => renderer?.fit();
$('cinematic').onclick = () => setCinematic(true);
$('p-close').onclick = () => {
  renderer?.select(null);
  show(null);
};
$('p-open').onclick = () => {
  if (selected?.noteId) vscode.postMessage({ type: 'open', path: selected.noteId });
};
exit.onclick = (e) => {
  e.stopPropagation();
  setCinematic(false);
};
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && cinematic) setCinematic(false);
});
stage.addEventListener('pointerup', () => {
  if (!cinematic) return;
  exit.hidden = false;
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => (exit.hidden = true), 3000);
});

window.addEventListener('message', (event: MessageEvent<GraphHostMessage>) => {
  const msg = event.data;
  if (msg?.type !== 'graph') return;
  graph = msg.graph;
  const wiki = graph.links.filter((l) => l.kind === 'wikilink').length;
  count.textContent = graph.clustered
    ? `${msg.name}: ${graph.noteCount} notes, grouped by tag`
    : `${msg.name}: ${graph.noteCount} ${graph.noteCount === 1 ? 'note' : 'notes'}, ${wiki} ${wiki === 1 ? 'link' : 'links'}`;
  if (!renderer) {
    count.textContent = `${count.textContent}. This VS Code can't draw 3D here (WebGL is off), so the graph can't be shown.`;
    empty.hidden = true;
    return;
  }
  empty.hidden = graph.noteCount > 0;
  renderer.setData(graph as { nodes: GraphNodeInput[]; links: Graph['links'] });
  // Keep the panel on the selected note if it is still there; close it if not.
  show(selected ? byId(selected.id) : null);
});

vscode.postMessage({ type: 'ready' });
