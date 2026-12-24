/** A property's value as the Properties panels draw it. */
import type { Property } from '../core/properties';

export function drawProperty(value: HTMLElement, p: Property) {
  if (p.kind === 'list') {
    for (const v of p.values) {
      const pill = document.createElement('span');
      pill.className = 'multi-select-pill';
      pill.textContent = v;
      value.appendChild(pill);
    }
    return;
  }
  const text = document.createElement('div');
  text.className = p.kind === 'source' ? 'vl-property-text vl-property-source' : 'vl-property-text';
  text.textContent = p.text;
  value.appendChild(text);
}
