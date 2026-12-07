import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseLsRemoteHeads, repoWebUrl } from './core/gitRemote';

/**
 * Local clones and branches for the Projects panel's pickers, read with the
 * git command line. No extension and no token: listing a remote's branches
 * uses the git login the machine already has.
 */

export interface LocalRepo {
  /** The clone's folder. */
  dir: string;
  /** The remote as configured (ssh or https). */
  remote?: string;
  /** The repo's web page, when the remote has one. */
  url?: string;
  /** The branch checked out. */
  branch?: string;
}

/** `~/code` and `$HOME/code` as an absolute path. */
export function expandHome(p: string): string {
  const t = p.trim();
  if (t === '~') return os.homedir();
  if (t.startsWith('~/') || t.startsWith('~\\')) return path.join(os.homedir(), t.slice(2));
  return t.replace(/^\$HOME(?=[\\/]|$)/, os.homedir());
}

/**
 * Clones in or just under each folder: a folder that is in a repo counts as
 * that repo, and each subfolder with a .git is one more.
 */
export async function findRepos(folders: string[], host?: string): Promise<LocalRepo[]> {
  const dirs = new Set<string>();
  for (const f of folders) {
    const top = (await git(f, ['rev-parse', '--show-toplevel']))?.trim();
    if (top) dirs.add(path.normalize(top));
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(f, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const sub = path.join(f, e.name);
      if (fs.existsSync(path.join(sub, '.git'))) dirs.add(path.normalize(sub));
    }
  }
  const repos = await Promise.all([...dirs].map((dir) => describeRepo(dir, host)));
  return repos.sort((a, b) => (a.url ?? a.dir).localeCompare(b.url ?? b.dir));
}

async function describeRepo(dir: string, host?: string): Promise<LocalRepo> {
  let remote = (await git(dir, ['remote', 'get-url', 'origin']))?.trim();
  if (!remote) {
    const first = (await git(dir, ['remote']))?.split('\n')[0]?.trim();
    if (first) remote = (await git(dir, ['remote', 'get-url', first]))?.trim();
  }
  const branch = (await git(dir, ['branch', '--show-current']))?.trim() || undefined;
  return { dir, remote: remote || undefined, url: remote ? repoWebUrl(remote, host) : undefined, branch };
}

/** Branches a clone knows: its own, then origin's as last fetched. */
export async function localBranches(dir: string): Promise<{ local: string[]; tracked: string[] }> {
  const out = await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  const local: string[] = [];
  const tracked: string[] = [];
  for (const ref of (out ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (ref.startsWith('refs/heads/')) local.push(ref.slice('refs/heads/'.length));
    else {
      const m = /^refs\/remotes\/[^/]+\/(.+)$/.exec(ref);
      if (m && m[1] !== 'HEAD') tracked.push(m[1]);
    }
  }
  return { local, tracked };
}

/**
 * The branches on the server, by `git ls-remote --heads`. Uses the machine's
 * git login and never prompts; null when it can't reach the server in time.
 */
export async function remoteBranches(remote: string, cwd?: string): Promise<string[] | null> {
  const out = await git(cwd ?? os.homedir(), ['ls-remote', '--heads', remote], 15_000);
  return out === null ? null : parseLsRemoteHeads(out);
}

function git(cwd: string, args: string[], timeout = 10_000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        args,
        { cwd, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } },
        (err, stdout) => resolve(err ? null : stdout),
      );
    } catch {
      resolve(null);
    }
  });
}
