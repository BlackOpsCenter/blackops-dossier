import { execFile } from 'child_process';

export interface EnvGitState {
  inRepo: boolean;
  tracked: boolean;
  ignored: boolean;
}

/** Whether `.env` in `root` is tracked by git, ignored, or sitting in a non-repo folder. */
export async function envFileGitState(root: string): Promise<EnvGitState> {
  const inside = (await git(root, ['rev-parse', '--is-inside-work-tree']))?.trim();
  if (inside !== 'true') return { inRepo: false, tracked: false, ignored: true };
  const tracked = (await git(root, ['ls-files', '--error-unmatch', '--', '.env'])) !== null;
  const ignored = (await gitExit(root, ['check-ignore', '-q', '--', '.env'])) === 0;
  return { inRepo: true, tracked, ignored };
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, { cwd, timeout: 10_000, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
    } catch {
      resolve(null);
    }
  });
}

function gitExit(cwd: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, { cwd, timeout: 10_000, windowsHide: true }, (err) => {
        if (!err) return resolve(0);
        const code = (err as NodeJS.ErrnoException & { code?: number | string }).code;
        resolve(typeof code === 'number' ? code : 1);
      });
    } catch {
      resolve(1);
    }
  });
}
