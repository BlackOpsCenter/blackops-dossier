import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gitTouched } from '../src/gitActivity';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });

describe('gitTouched', () => {
  it('dates committed notes by their last commit and uncommitted ones as today', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dossier-git-'));
    git(dir, 'init', '-q');
    mkdirSync(join(dir, 'sections'));
    writeFileSync(join(dir, 'sections', 'a.md'), 'a');
    writeFileSync(join(dir, 'sections', 'b.md'), 'b');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'notes', '--date', '2026-12-01T10:00:00');
    writeFileSync(join(dir, 'sections', 'b.md'), 'changed');
    writeFileSync(join(dir, 'sections', 'c.md'), 'new');
    const map = await gitTouched(dir, 7, '2099-01-01');
    expect(map).not.toBeNull();
    // The commit's committer date is now, so it is within 7 days.
    expect(map!.get(join(dir, 'sections', 'a.md'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(map!.get(join(dir, 'sections', 'b.md'))).toBe('2099-01-01');
    expect(map!.get(join(dir, 'sections', 'c.md'))).toBe('2099-01-01');
  });

  it('returns null outside a git repo', async () => {
    expect(await gitTouched(mkdtempSync(join(tmpdir(), 'dossier-nogit-')), 7, '2026-12-03')).toBeNull();
  });
});

describe('gitTouched in a subfolder', () => {
  it('maps paths onto the brain folder inside a bigger repo', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'dossier-git-'));
    git(repo, 'init', '-q');
    const brain = join(repo, 'brains', 'work');
    mkdirSync(join(brain, 'sections'), { recursive: true });
    writeFileSync(join(brain, 'sections', 'a.md'), 'a');
    writeFileSync(join(repo, 'outside.md'), 'x');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'notes');
    const map = await gitTouched(brain, 7, '2099-01-01');
    expect([...map!.keys()]).toEqual([join(brain, 'sections', 'a.md')]);
  });
});
