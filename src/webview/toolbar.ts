/** The row of buttons Obsidian puts above a phone keyboard. */
import type { EditorView } from '@codemirror/view';
import { toolbarCommands } from './formatting';
import { icon } from './icons';

export function mobileToolbar(view: () => EditorView | null): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'mobile-toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Formatting');
  const list = document.createElement('div');
  list.className = 'mobile-toolbar-options-list';
  const button = (name: string, label: string, onPress: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mobile-toolbar-option clickable-icon';
    b.setAttribute('aria-label', label);
    b.appendChild(icon(name, 20));
    // Pressing must not take focus from the note, or the keyboard would close.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', onPress);
    return b;
  };
  for (const c of toolbarCommands) {
    list.appendChild(
      button(c.icon, c.label, () => {
        const v = view();
        if (!v) return;
        c.run(v);
        v.focus();
      }),
    );
  }
  bar.append(list, button('keyboard', 'Close the keyboard', () => (document.activeElement as HTMLElement | null)?.blur()));
  return bar;
}
