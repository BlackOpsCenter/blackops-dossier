/** Small line icons, drawn here so the editor needs no icon font and no network. */
const PATHS: Record<string, string> = {
  note: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5M12 8h.01',
  todo: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8.5 12l2.5 2.5 4.5-5',
  tip: 'M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-1.8.8-3 1.7-4 .4 1.3 1 2 1.8 2.3C10.2 8.4 11 5 12 3Z',
  success: 'M5 12.5l4.5 4.5L19 7.5',
  question: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.5h.01',
  warning: 'M12 4 2.8 20h18.4ZM12 10v4M12 17h.01',
  failure: 'M6 6l12 12M18 6 6 18',
  danger: 'M13 2 4 14h7l-1 8 9-12h-7Z',
  bug: 'M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0ZM4 13h4M16 13h4M5 7l3 2M19 7l-3 2M5 19l3-2M19 19l-3-2M12 9v10',
  example: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  quote: 'M10 7H5v6h5V7c0 5-1.5 8-4 10M20 7h-5v6h5V7c0 5-1.5 8-4 10',
  abstract: 'M8 4h8v3H8ZM8 5H5v16h14V5h-3M9 12h6M9 16h6',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7ZM7 12h7a3.5 3.5 0 0 1 0 7H7Z',
  italic: 'M10 5h8M6 19h8M14.5 5l-5 14',
  link: 'M9 7H7a5 5 0 0 0 0 10h2M15 7h2a5 5 0 0 1 0 10h-2M8.5 12h7',
  brackets: 'M8 4H4v16h4M16 4h4v16h-4',
  tag: 'M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16',
  heading: 'M6 5v14M18 5v14M6 12h12',
  check: 'M4 4h16v16H4ZM8.5 12l2.5 2.5 4.5-5',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  indent: 'M4 6h16M11 12h9M11 18h9M4 10l3.5 3.5L4 17',
  outdent: 'M4 6h16M11 12h9M11 18h9M7.5 10 4 13.5 7.5 17',
  undo: 'M8 5 4 9l4 4M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm16 5 4 4-4 4M20 9H10a6 6 0 0 0 0 12h3',
  keyboard: 'M3 6h18v10H3ZM7 13h10M7 10h.01M11 10h.01M15 10h.01M9 20l3-2 3 2',
  text: 'M5 6h14M5 11h14M5 16h9',
  chevron: 'm6 9 6 6 6-6',
  close: 'M7 7l10 10M17 7 7 17',
};
const ALIAS: Record<string, string> = {
  hint: 'tip', important: 'tip', check: 'success', done: 'success', help: 'question', faq: 'question', caution: 'warning', attention: 'warning',
  fail: 'failure', missing: 'failure', error: 'danger', cite: 'quote', summary: 'abstract', tldr: 'abstract',
};

export function icon(name: string, size = 18): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  svg.classList.add('svg-icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', PATHS[name] ?? PATHS.note);
  svg.appendChild(path);
  return svg;
}

export function calloutIcon(type: string): SVGSVGElement {
  return icon(ALIAS[type] ?? type);
}
