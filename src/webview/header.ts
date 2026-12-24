/** Title and properties above the note, for hosts that keep them outside the Markdown. */
import { EditorView, WidgetType } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { splitFrontmatter } from '../core/frontmatter';
import type { HostProperty, NoteMeta, WebviewMessage } from '../core/protocol';
import { icon } from './icons';

/** One frontmatter key as Properties shows it. `list` values draw as pills. */
export interface YamlRow {
  key: string;
  values: string[];
  list: boolean;
}

const unquote = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, '$2');

export function yamlRows(yaml: string): YamlRow[] {
  const rows: YamlRow[] = [];
  for (const raw of yaml.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-][^:]*):\s*(.*)$/.exec(raw);
    const item = /^\s*-\s+(.*)$/.exec(raw);
    if (kv) {
      const inline = /^\[(.*)\]$/.exec(kv[2].trim());
      rows.push(inline ? { key: kv[1], values: inline[1].split(',').map(unquote).filter(Boolean), list: true } : { key: kv[1], values: [unquote(kv[2])].filter(Boolean), list: false });
    } else if (item && rows.length) {
      const last = rows[rows.length - 1];
      last.values.push(unquote(item[1]));
      last.list = true;
    }
  }
  return rows;
}

export class NoteHeader extends WidgetType {
  private readonly dom = document.createElement('div');
  private readonly title = document.createElement('textarea');
  private readonly container = document.createElement('div');
  private readonly rows = document.createElement('div');
  private meta: NoteMeta | null = null;
  private yaml: string | null = null;
  private drawn = '';
  private showManaged = false;
  private collapsed = false;

  constructor(
    private readonly post: (m: WebviewMessage) => void,
    private readonly opts: { managedKeys: () => string[]; readOnly: () => boolean; view: () => EditorView | null; /** Remembered per frame. */ collapsed: boolean },
  ) {
    super();
    this.collapsed = opts.collapsed;
    this.dom.className = 'vl-note-header';
    this.title.className = 'inline-title';
    this.title.rows = 1;
    this.title.spellcheck = true;
    this.title.maxLength = 200;
    this.title.setAttribute('aria-label', 'Note title');
    this.title.addEventListener('input', () => {
      // A title is one line, also when it was pasted.
      if (/[\r\n]/.test(this.title.value)) this.title.value = this.title.value.replace(/\s*[\r\n]+\s*/g, ' ');
      this.fit();
      this.post({ type: 'title', value: this.title.value });
    });
    this.title.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        this.focusBody();
      }
    });
    this.container.className = 'metadata-container';
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'metadata-properties-heading';
    const label = document.createElement('span');
    label.className = 'metadata-properties-title';
    label.textContent = 'Properties';
    const fold = document.createElement('span');
    fold.className = 'collapse-indicator collapse-icon';
    fold.appendChild(icon('chevron', 14));
    heading.append(fold, label);
    heading.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.syncCollapsed(heading);
    });
    this.rows.className = 'metadata-properties';
    // Once the focus has moved on: anything that changed while a field was in use shows now.
    this.rows.addEventListener('focusout', () => setTimeout(() => this.draw()));
    const content = document.createElement('div');
    content.className = 'metadata-content';
    content.appendChild(this.rows);
    this.container.append(heading, content);
    this.dom.append(this.title, this.container);
    this.syncCollapsed(heading);
    if (typeof ResizeObserver !== 'undefined') {
      let width = 0;
      new ResizeObserver(([e]) => {
        if (Math.abs(e.contentRect.width - width) < 1) return;
        width = e.contentRect.width;
        this.fit();
      }).observe(this.dom);
    }
  }

  /** One header per editor, drawn once and updated in place, so typing in the title never loses focus. */
  eq(o: WidgetType): boolean {
    return o === this;
  }
  toDOM() {
    requestAnimationFrame(() => this.fit());
    return this.dom;
  }
  ignoreEvent() {
    return true;
  }

  setMeta(meta: NoteMeta) {
    this.meta = meta;
    if (this.title.value !== meta.title && document.activeElement !== this.title) this.title.value = meta.title;
    this.draw();
    this.fit();
  }

  sync(state: EditorState) {
    const split = splitFrontmatter(state.doc.sliceString(0, Math.min(state.doc.length, 20_000)));
    const yaml = split ? split.yaml : null;
    if (yaml === this.yaml) return;
    this.yaml = yaml;
    this.draw();
  }

  private syncCollapsed(heading: HTMLElement) {
    this.container.classList.toggle('is-collapsed', this.collapsed);
    heading.setAttribute('aria-expanded', String(!this.collapsed));
    this.opts.view()?.requestMeasure();
  }

  /** After the mode or the managed keys changed. */
  refresh() {
    this.draw();
  }

  /** After a theme or the window changed the title's size. */
  remeasure() {
    this.fit();
  }

  private fit() {
    this.title.style.height = 'auto';
    if (this.title.scrollHeight) this.title.style.height = `${this.title.scrollHeight}px`;
    this.opts.view()?.requestMeasure();
  }

  private focusBody() {
    const view = this.opts.view();
    if (!view) return;
    view.dispatch({ selection: { anchor: bodyStart(view.state) }, scrollIntoView: true });
    view.focus();
  }

  private draw() {
    if (!this.meta) return;
    const managed = new Set(this.opts.managedKeys());
    const yaml = yamlRows(this.yaml ?? '');
    const own = yaml.filter((r) => !managed.has(r.key));
    const hidden = yaml.filter((r) => managed.has(r.key));
    const readOnly = this.opts.readOnly();
    const key = JSON.stringify([this.meta.properties, own, hidden, this.showManaged, readOnly]);
    this.title.readOnly = readOnly;
    if (key === this.drawn) return;
    // Don't redraw a field out from under someone typing in it; the next change after blur does.
    const at = document.activeElement;
    if (this.rows.contains(at) && (at!.matches('textarea, select') || (at instanceof HTMLInputElement && at.value))) return;
    this.drawn = key;
    this.rows.replaceChildren(
      ...this.meta.properties.map((p) => this.hostRow(p, readOnly)),
      ...own.map((r) => this.yamlRow(r)),
      ...(this.showManaged ? hidden.map((r) => this.yamlRow(r)) : []),
      ...(hidden.length ? [this.moreRow(hidden.length)] : []),
    );
    this.opts.view()?.requestMeasure();
  }

  private row(key: string, label: string, type: string): { row: HTMLElement; value: HTMLElement } {
    const row = document.createElement('div');
    row.className = 'metadata-property';
    row.dataset.propertyKey = key;
    row.dataset.propertyType = type;
    const k = document.createElement('div');
    k.className = 'metadata-property-key';
    k.title = label;
    k.textContent = label;
    const value = document.createElement('div');
    value.className = 'metadata-property-value';
    row.append(k, value);
    return { row, value };
  }

  private hostRow(p: HostProperty, readOnly: boolean): HTMLElement {
    const { row, value } = this.row(p.key, p.label, p.type === 'tags' ? 'multitext' : 'text');
    if (p.type === 'select') {
      const sel = document.createElement('select');
      sel.className = 'metadata-input dropdown';
      sel.setAttribute('aria-label', p.label);
      sel.disabled = readOnly;
      for (const o of p.options ?? []) sel.add(new Option(o.label, o.value, false, o.value === p.value));
      sel.addEventListener('change', () => this.post({ type: 'property', key: p.key, value: sel.value }));
      value.appendChild(sel);
    } else if (p.type === 'tags') {
      this.tagsInput(value, p, readOnly);
    } else {
      const input = document.createElement('textarea');
      input.className = 'metadata-input metadata-input-longtext';
      input.rows = 1;
      input.value = p.value;
      input.placeholder = p.placeholder ?? 'Empty';
      input.readOnly = readOnly;
      input.setAttribute('aria-label', p.label);
      const fit = () => {
        input.style.height = 'auto';
        if (input.scrollHeight) input.style.height = `${input.scrollHeight}px`;
        this.opts.view()?.requestMeasure();
      };
      input.addEventListener('input', () => {
        fit();
        this.post({ type: 'property', key: p.key, value: input.value });
      });
      requestAnimationFrame(fit);
      value.appendChild(input);
    }
    return row;
  }

  private tagsInput(value: HTMLElement, p: HostProperty, readOnly: boolean) {
    const values = p.values ?? [];
    const send = (next: string[]) => this.post({ type: 'property', key: p.key, value: next.join(', '), values: next });
    const box = document.createElement('div');
    box.className = 'multi-select-container';
    for (const v of values) {
      const pill = document.createElement('div');
      pill.className = 'multi-select-pill';
      const text = document.createElement('span');
      text.className = 'multi-select-pill-content';
      text.textContent = v;
      pill.appendChild(text);
      if (!readOnly) {
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'multi-select-pill-remove-button';
        x.setAttribute('aria-label', `Remove ${v}`);
        x.appendChild(icon('close', 12));
        x.addEventListener('click', () => send(values.filter((o) => o !== v)));
        pill.appendChild(x);
      }
      box.appendChild(pill);
    }
    if (!readOnly) {
      const input = document.createElement('input');
      input.className = 'multi-select-input';
      input.dataset.redraw = '';
      input.placeholder = values.length ? '' : (p.placeholder ?? 'Add');
      input.setAttribute('aria-label', `Add to ${p.label}`);
      const add = () => {
        const v = input.value.trim().replace(/^#/, '');
        input.value = '';
        if (v && !values.includes(v)) {
          send([...values, v]);
          requestAnimationFrame(() => this.rows.querySelector<HTMLInputElement>(`[data-property-key="${CSS.escape(p.key)}"] input`)?.focus());
        }
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          add();
        } else if (e.key === 'Backspace' && !input.value && values.length) {
          send(values.slice(0, -1));
        }
      });
      input.addEventListener('blur', add);
      box.appendChild(input);
    }
    value.appendChild(box);
  }

  /** Frontmatter stays YAML. Clicking a value puts the caret on its line. */
  private yamlRow(r: YamlRow): HTMLElement {
    const { row, value } = this.row(r.key, r.key, r.list ? 'multitext' : 'text');
    if (r.list) {
      for (const v of r.values) {
        const pill = document.createElement('span');
        pill.className = 'multi-select-pill';
        pill.textContent = v;
        value.appendChild(pill);
      }
    } else {
      value.textContent = r.values[0] ?? '';
    }
    value.classList.add('vl-yaml-value');
    value.addEventListener('click', () => {
      const view = this.opts.view();
      if (!view || view.state.readOnly) return;
      const end = bodyStart(view.state);
      for (let n = 2; n <= view.state.doc.lines; n++) {
        const line = view.state.doc.line(n);
        if (line.from >= end) break;
        if (line.text.startsWith(`${r.key}:`)) {
          view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
          view.focus();
          return;
        }
      }
    });
    return row;
  }

  private moreRow(count: number): HTMLElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'metadata-add-button text-icon-button vl-more-properties';
    b.textContent = this.showManaged ? 'Show fewer' : `Show ${count} more`;
    b.addEventListener('click', () => {
      this.showManaged = !this.showManaged;
      b.blur();
      this.draw();
    });
    return b;
  }
}

/** The first position after the frontmatter, on a line that can be typed on. */
export function bodyStart(state: EditorState): number {
  const split = splitFrontmatter(state.doc.sliceString(0, Math.min(state.doc.length, 20_000)));
  if (!split) return 0;
  return Math.min(split.end, state.doc.length);
}
