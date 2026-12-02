/** Smallest single replacement that turns `a` into `b`, by common prefix and suffix. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export function diffText(a: string, b: string): TextChange | null {
  if (a === b) return null;
  let start = 0;
  const min = Math.min(a.length, b.length);
  while (start < min && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  // Don't split a surrogate pair or a CRLF.
  if (start > 0 && isLowSurrogate(a.charCodeAt(start))) start--;
  if (start > 0 && a[start] === '\n' && a[start - 1] === '\r') start--;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  if (endA < a.length && isLowSurrogate(a.charCodeAt(endA))) {
    endA++;
    endB++;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

export function applyChanges(text: string, changes: TextChange[]): string {
  // Changes are given in the coordinates of the original text, ascending, not overlapping.
  let out = '';
  let pos = 0;
  for (const c of changes) {
    out += text.slice(pos, c.from) + c.insert;
    pos = c.to;
  }
  return out + text.slice(pos);
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
