/** Page preview: rest the pointer on a wiki link and the note opens in a card beside it. */
import type { EditorView } from '@codemirror/view';
import { noteSection, renderNote } from './render';
import type { LinkHandlers, PreviewContext } from './livePreview';

const OPEN_AFTER = 350;
const CLOSE_AFTER = 250;

export function hoverCards(root: HTMLElement, ctx: () => PreviewContext, handlers: LinkHandlers): () => void {
  let card: { el: HTMLElement; view: EditorView | null; key: string } | null = null;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    card?.view?.destroy();
    card?.el.remove();
    card = null;
  };

  const open = async (link: HTMLElement) => {
    const target = link.dataset.target ?? '';
    const subpath = link.dataset.subpath;
    const context = ctx();
    if (!target || !context.getNote) return;
    const key = `${target}#${subpath ?? ''}`;
    if (card?.key === key) return;
    close();
    const el = document.createElement('div');
    el.className = 'popover hover-popover';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', `Preview of ${target}`);
    const mine = { el, view: null as EditorView | null, key };
    card = mine;
    const note = await context.getNote(target);
    // The pointer moved on, or the link was edited away, while the note loaded.
    if (card !== mine || !link.isConnected) {
      if (card === mine) card = null;
      return;
    }
    const inner = document.createElement('div');
    inner.className = 'markdown-embed';
    const title = document.createElement('div');
    title.className = 'embed-title markdown-embed-title';
    title.textContent = note?.title ?? target;
    title.addEventListener('mousedown', (e) => {
      e.preventDefault();
      close();
      handlers.openLink(target, subpath, e.metaKey || e.ctrlKey);
    });
    const body = document.createElement('div');
    body.className = 'markdown-embed-content';
    if (note) {
      const view = renderNote(noteSection(note.markdown, subpath) || 'This note is empty.', { ...context, getNote: undefined }, handlers);
      mine.view = view;
      body.appendChild(view.dom);
    } else {
      body.textContent = `There's no note called "${target}" yet.`;
      body.classList.add('is-unresolved');
    }
    inner.append(title, body);
    el.appendChild(inner);
    el.addEventListener('mouseenter', () => clearTimeout(closeTimer));
    el.addEventListener('mouseleave', () => (closeTimer = setTimeout(close, CLOSE_AFTER)));
    document.body.appendChild(el);
    place(el, link.getBoundingClientRect());
  };

  const over = (e: Event) => {
    const link = (e.target as HTMLElement).closest<HTMLElement>('.vl-wikilink, .vl-wikilink-source');
    if (!link || link.closest('.hover-popover')) return;
    clearTimeout(closeTimer);
    clearTimeout(openTimer);
    openTimer = setTimeout(() => void open(link), OPEN_AFTER);
  };
  const out = (e: Event) => {
    if (!(e.target as HTMLElement).closest('.vl-wikilink, .vl-wikilink-source')) return;
    clearTimeout(openTimer);
    closeTimer = setTimeout(close, CLOSE_AFTER);
  };
  // Touch has no hover; a tap opens the note.
  if (matchMedia('(hover: hover)').matches) {
    root.addEventListener('mouseover', over);
    root.addEventListener('mouseout', out);
  }
  root.addEventListener('mousedown', close);
  root.addEventListener('keydown', close);
  return close;
}

function place(el: HTMLElement, at: DOMRect) {
  const gap = 8;
  const { width, height } = el.getBoundingClientRect();
  const left = Math.max(gap, Math.min(at.left, innerWidth - width - gap));
  const below = at.bottom + 4;
  const top = below + height + gap <= innerHeight ? below : Math.max(gap, at.top - height - 4);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}
