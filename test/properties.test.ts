import { describe, expect, it } from 'vitest';
import { holdsNestedValue, parseFrontmatter, readFields, setField } from '../src/core/frontmatter';
import { readProperties } from '../src/core/properties';

const only = (yaml: string) => {
  const all = readProperties(yaml + '\nafter: x');
  expect(all.map((p) => p.key)).toEqual(['k', 'after']);
  return all[0];
};

describe('readProperties', () => {
  // The expected texts are js-yaml's, less the line breaks at the end.
  it.each([
    ['k: >\n  One\n  two\n\n  three\n    four\n  five', 'One two\nthree\n  four\nfive'],
    ['k: >-\n  One: two # three', 'One: two # three'],
    ['k: >+\n  One\n\n\n', 'One'],
    ['k: |\n  One\n  - two\n\n  key: three', 'One\n- two\n\nkey: three'],
    ['k: |-\n  One', 'One'],
    ['k: |+\n  One\n\n', 'One'],
    ['k: |2-\n    One\n  two', '  One\ntwo'],
    ['k: >- # why\n  One', 'One'],
    ['k: "One\n  two\n\n  three \\\n  \\"four\\"\\n\\u00e9"', 'One two\nthree "four"\né'],
    ["k: 'One\n  it''s two'", "One it's two"],
    ['k: One\n  two # why\n\n  three', 'One two\nthree'],
    ['k:\n  One\n  two', 'One two'],
    ["k: it's # why", "it's"],
    ['k: https://example.com/#a', 'https://example.com/#a'],
    ['k:', ''],
  ])('%j', (yaml, text) => {
    expect(only(yaml)).toMatchObject({ kind: 'text', text });
  });

  it.each([
    ['k:\n  - One\n  - "two\n    three"\n  - >-\n    four\n    five', ['One', 'two three', 'four five']],
    ['k:\n- One\n# why\n- two', ['One', 'two']],
    ['k:\n  - |2-\n      One\n    two', ['  One\ntwo']],
    ['k: [One,\n  "two, three", # why\n  four\n]', ['One', 'two, three', 'four']],
    ['k: []', []],
  ])('%j', (yaml, values) => {
    expect(only(yaml)).toMatchObject({ kind: 'list', values });
  });

  it.each([
    ['k:\n  why: >-\n    One\n  who:\n    - two', 'why: >-\n  One\nwho:\n  - two'],
    ['k:\n  - name: One\n    note: two', '- name: One\n  note: two'],
    ['k: {a: 1,\n  b: 2}', '{a: 1,\nb: 2}'],
    ['k: [[One]]', '[[One]]'],
    ['k: "never closed', '"never closed'],
  ])('shows %j as it is written', (yaml, text) => {
    expect(only(yaml)).toMatchObject({ kind: 'source', text });
  });

  it('says which lines are its own', () => {
    expect(readProperties('# top\na: >-\n  One\n\n  two\n\n# next\nb: 1').map((p) => [p.key, p.from, p.to])).toEqual([['a', 1, 4], ['b', 7, 7]]);
  });
});

describe('frontmatter over several lines', () => {
  it('reads titles, aliases and links', () => {
    const fm = parseFrontmatter('---\ntitle: >-\n  A long\n  title\naliases:\n  - >-\n    Other\n    name\n---\n');
    expect(fm).toMatchObject({ title: 'A long title', aliases: ['Other name'] });
    expect(readFields('---\nkey_notes: [[[One]], [[Two]]]\n---\n', ['key_notes'])).toEqual({ key_notes: ['[[One]]', '[[Two]]'] });
  });
  it('replaces or removes the whole value, and no other line', () => {
    const note = '---\ngoal: |\n  One\n\n  two\npr: >-\n  https://x.io/a/b/pull/1\nafter: >-\n  Three\n  four\n---\nBody';
    expect(setField(note, 'pr', ['https://x.io/a/b/pull/2'])).toBe(note.replace('>-\n  https://x.io/a/b/pull/1', 'https://x.io/a/b/pull/2'));
    expect(setField(note, 'pr', [])).toBe(note.replace('pr: >-\n  https://x.io/a/b/pull/1\n', ''));
    expect(setField(note, 'repo', ['a/b'])).toBe(note.replace('  four\n', '  four\nrepo: a/b\n'));
  });
  it('knows a value it can only show', () => {
    const note = '---\nrepo:\n  - url: a/b\n    branch: main\npr: a\nkey_notes: [[[One]]]\n---\n';
    expect(['repo', 'pr', 'key_notes', 'branch'].map((k) => holdsNestedValue(note, k))).toEqual([true, false, false, false]);
  });
});
