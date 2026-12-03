import { execFile } from 'child_process';
import * as path from 'path';

/**
 * When each file under a folder last changed, by git: the newest commit that
 * touched it in the last `days` days, or `today` when it has changes that
 * aren't committed yet. Returns null when the folder isn't in a git repo or
 * git can't run (no git installed, a virtual workspace), so the caller can
 * fall back to file dates. Runs two git commands per folder, whatever its size.
 */
export async function gitTouched(dir: string, days: number, today: string): Promise<Map<string, string> | null> {
  const top = (await git(dir, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) return null;
  // Paths come back relative to the repo's top. Map them onto `dir` by its prefix in the repo,
  // so a symlinked folder (macOS /tmp, a linked vault) still lines up with the workspace's paths.
  const prefix = (await git(dir, ['rev-parse', '--show-prefix']))?.trim() ?? '';
  const toAbs = (file: string) => (file.startsWith(prefix) ? path.join(dir, file.slice(prefix.length)) : path.join(top, file));
  const out = new Map<string, string>();
  const log = await git(dir, ['-c', 'core.quotePath=false', 'log', `--since=${days + 1} days ago`, '--name-only', '--format=%x1e%cs', '--', '.']);
  if (log === null) return null;
  for (const record of log.split('\x1e')) {
    const lines = record.split('\n').map((l) => l.trim()).filter(Boolean);
    const date = lines.shift();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    for (const file of lines) {
      const abs = toAbs(file);
      const prev = out.get(abs);
      if (!prev || date > prev) out.set(abs, date);
    }
  }
  const status = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']);
  if (status) {
    const parts = status.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      out.set(toAbs(entry.slice(3)), today);
      // A rename or copy is followed by its old path.
      if (code[0] === 'R' || code[0] === 'C') i++;
    }
  }
  return out;
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, { cwd, timeout: 10_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
    } catch {
      resolve(null);
    }
  });
}
