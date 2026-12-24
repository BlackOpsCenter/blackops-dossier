/** Obsidian's editing shortcuts. VS Code has its own, so only the web host turns these on. */
import { indentLess, indentMore, redo, undo } from '@codemirror/commands';
import { EditorSelection, type ChangeSpec, type EditorState, type StateCommand } from '@codemirror/state';
import type { Command, EditorView, KeyBinding } from '@codemirror/view';
import { parseTaskLine } from '../core/tasks';

/** Bold, italic and the like: wrap the selection (or the word at the caret), or take the marks off again. */
export function toggleWrap(mark: string): StateCommand {
  return ({ state, dispatch }) => {
    const n = mark.length;
    const spec = state.changeByRange((range) => {
      let { from, to } = range;
      if (range.empty) {
        const word = state.wordAt(from);
        if (word) ({ from, to } = word);
      }
      const inside = state.sliceDoc(from, to);
      const has = (a: number, b: number) => state.sliceDoc(a, b) === mark;
      // A single * next to another * is bold, not italic.
      const alone = (a: number, b: number) => mark !== '*' || (state.sliceDoc(a - 1, a) !== '*' && state.sliceDoc(b, b + 1) !== '*') || (state.sliceDoc(a - 2, a) === '**' && state.sliceDoc(b, b + 2) === '**');
      if (has(from - n, from) && has(to, to + n) && alone(from - n, to + n)) {
        return { changes: [{ from: from - n, to: from }, { from: to, to: to + n }], range: EditorSelection.range(range.anchor - n, range.head - n) };
      }
      if (inside.length >= 2 * n && inside.startsWith(mark) && inside.endsWith(mark) && (mark !== '*' || !inside.startsWith('**'))) {
        return { changes: [{ from, to: from + n }, { from: to - n, to }], range: EditorSelection.range(from, to - 2 * n) };
      }
      return { changes: [{ from, insert: mark }, { from: to, insert: mark }], range: EditorSelection.range(range.anchor + n, range.head + n) };
    });
    dispatch(state.update(spec, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  };
}

/** `[text](|)` with the caret where the address goes. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  const spec = state.changeByRange((r) => {
    const text = state.sliceDoc(r.from, r.to);
    const isUrl = /^https?:\/\/\S+$/.test(text);
    const insert = isUrl ? `[](${text})` : `[${text}]()`;
    return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.cursor(r.from + (isUrl || !text ? 1 : insert.length - 1)) };
  });
  dispatch(state.update(spec, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

export const insertWikiLink: StateCommand = ({ state, dispatch }) => {
  const spec = state.changeByRange((r) => {
    const text = state.sliceDoc(r.from, r.to);
    return { changes: { from: r.from, to: r.to, insert: `[[${text}]]` }, range: EditorSelection.cursor(r.from + 2 + text.length) };
  });
  dispatch(state.update(spec, { scrollIntoView: true, userEvent: 'input.type' }));
  return true;
};

function changeLines(state: EditorState, fn: (text: string) => string | null): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = state.doc.line(n);
      const next = fn(line.text);
      if (next !== null && next !== line.text) {
        // Only the differing start of the line changes, so the caret stays in the text.
        let end = 0;
        while (end < line.text.length && end < next.length && line.text[line.text.length - 1 - end] === next[next.length - 1 - end]) end++;
        changes.push({ from: line.from, to: line.to - end, insert: next.slice(0, next.length - end) });
      }
    }
  }
  return changes;
}

const lineCommand = (fn: (text: string) => string | null): StateCommand => ({ state, dispatch }) => {
  const changes = changeLines(state, fn);
  if (changes.length) {
    const set = state.changes(changes);
    // A caret at the line's start goes after the new marker, ready to type.
    dispatch(state.update({ changes: set, selection: state.selection.map(set, 1), scrollIntoView: true, userEvent: 'input' }));
  }
  return true;
};

/** Text to `- [ ]`, then done, then open again, as Obsidian's Toggle checkbox status does. */
export const toggleCheckbox: StateCommand = lineCommand((text) => {
  const task = parseTaskLine(text);
  if (task) return text.slice(0, task.statusOffset) + (task.checked ? ' ' : 'x') + text.slice(task.statusOffset + 1);
  const list = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(text);
  if (list) return `${list[1]}[ ] ${list[2]}`;
  const plain = /^(\s*)(.*)$/.exec(text)!;
  return `${plain[1]}- [ ] ${plain[2]}`;
});

export const toggleBullet: StateCommand = lineCommand((text) => {
  const m = /^(\s*)[-*+]\s+(?!\[.\]\s)(.*)$/.exec(text);
  if (m) return m[1] + m[2];
  const plain = /^(\s*)(?:\d+[.)]\s+)?(.*)$/.exec(text)!;
  return `${plain[1]}- ${plain[2]}`;
});

/** Heading 1 to 3, then back to text. */
export const cycleHeading: StateCommand = lineCommand((text) => {
  const m = /^(#{1,6})\s+(.*)$/.exec(text);
  if (!m) return `# ${text}`;
  return m[1].length >= 3 ? m[2] : `#${m[1]} ${m[2]}`;
});

const run = (c: StateCommand): Command => (view: EditorView) => (view.state.readOnly ? false : c(view));

export const obsidianKeymap: KeyBinding[] = [
  { key: 'Mod-b', run: run(toggleWrap('**')), preventDefault: true },
  { key: 'Mod-i', run: run(toggleWrap('*')), preventDefault: true },
  { key: 'Mod-k', run: run(insertLink), preventDefault: true },
  { key: 'Mod-l', run: run(toggleCheckbox), preventDefault: true },
  { key: 'Mod-/', run: run(toggleWrap('%%')), preventDefault: true },
  { key: 'Mod-]', run: indentMore, preventDefault: true },
  { key: 'Mod-[', run: indentLess, preventDefault: true },
];

/** Buttons above the phone keyboard. */
export const toolbarCommands: { icon: string; label: string; run: Command }[] = [
  { icon: 'undo', label: 'Undo', run: undo },
  { icon: 'redo', label: 'Redo', run: redo },
  { icon: 'brackets', label: 'Link to a note', run: run(insertWikiLink) },
  { icon: 'check', label: 'Checkbox', run: run(toggleCheckbox) },
  { icon: 'list', label: 'List', run: run(toggleBullet) },
  { icon: 'heading', label: 'Heading', run: run(cycleHeading) },
  { icon: 'bold', label: 'Bold', run: run(toggleWrap('**')) },
  { icon: 'italic', label: 'Italic', run: run(toggleWrap('*')) },
  { icon: 'link', label: 'Web link', run: run(insertLink) },
  { icon: 'outdent', label: 'Move left', run: indentLess },
  { icon: 'indent', label: 'Move right', run: indentMore },
];
