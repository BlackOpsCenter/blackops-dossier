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

/** Above this many line pairs the changed stretch is replaced as one piece. */
const MAX_PAIRS = 4_000_000;

/** The replacements that turn `a` into `b`, line by line, each trimmed to what differs. */
export function diffLines(a: string, b: string): TextChange[] {
  if (a === b) return [];
  const A = a.split(/(?<=\n)/);
  const B = b.split(/(?<=\n)/);
  let top = 0;
  while (top < A.length && top < B.length && A[top] === B[top]) top++;
  let endA = A.length;
  let endB = B.length;
  while (endA > top && endB > top && A[endA - 1] === B[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - top;
  const m = endB - top;
  const out: TextChange[] = [];
  const push = (from: number, oldText: string, newText: string) => {
    const d = diffText(oldText, newText);
    if (d) out.push({ from: from + d.from, to: from + d.to, insert: d.insert });
  };
  let pos = A.slice(0, top).join('').length;
  if (n * m > MAX_PAIRS) {
    push(pos, A.slice(top, endA).join(''), B.slice(top, endB).join(''));
    return out;
  }
  // Longest common subsequence of the lines between, from the end so the walk below runs forward.
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = A[top + i] === B[top + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    let oldText = '';
    let newText = '';
    while ((i < n || j < m) && !(i < n && j < m && A[top + i] === B[top + j])) {
      if (j >= m || (i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) oldText += A[top + i++];
      else newText += B[top + j++];
    }
    push(pos, oldText, newText);
    pos += oldText.length;
    while (i < n && j < m && A[top + i] === B[top + j]) {
      pos += A[top + i].length;
      i++;
      j++;
    }
  }
  return out;
}

/**
 * Moves an edit made on the old text onto the text `changes` produced from it.
 * What the changes inserted always stays: an edit only removes text that was there when it was made.
 */
export function rebaseEdit(edit: TextChange, changes: TextChange[]): TextChange[] {
  const map = (p: number, after: boolean) => {
    let delta = 0;
    for (const c of changes) {
      if (after ? p < c.to || p < c.from : p <= c.from) break;
      if (p < c.to) return c.from + delta + c.insert.length;
      delta += c.insert.length - (c.to - c.from);
    }
    return p + delta;
  };
  const out: TextChange[] = [{ from: map(edit.from, false), to: 0, insert: edit.insert }];
  out[0].to = out[0].from;
  let pos = edit.from;
  const remove = (from: number, to: number) => {
    if (from < to) out.push({ from: map(from, true), to: map(to, false), insert: '' });
  };
  for (const c of changes) {
    if (c.to < edit.from || c.from > edit.to) continue;
    remove(pos, Math.min(c.from, edit.to));
    pos = Math.max(pos, c.to);
  }
  remove(pos, edit.to);
  return out;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
