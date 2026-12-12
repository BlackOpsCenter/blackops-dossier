/**
 * Work repo mode: the `dossier.workspace.json` file in a brain that lists the
 * repos worked on beside it, free of the VS Code API. The file travels with
 * the brain; where each clone sits on this machine comes from settings.
 */
import * as path from 'path';

export const CONFIG_FILE = 'dossier.workspace.json';

export interface WorkRepo {
  /** Short name, unique in the file: letters, digits, `.`, `_`, `-`. */
  id: string;
  /** The remote to clone from, with no login in it. */
  url?: string;
  /** Folder of the clone, under the clone root unless absolute. Defaults to the id. */
  path?: string;
  /** The branch this repo should be on now. */
  branch?: string;
  /** The branch new work starts from. */
  baseBranch?: string;
  /** Branches Dossier never commits to or opens a pull request from. */
  protected: string[];
  /** The brain project (section slug) this repo belongs to. */
  project?: string;
  /** The pull request template, relative to the repo. */
  prTemplate?: string;
  /** Where docs go in the repo, relative to the repo. */
  docsFolder?: string;
  pullStrategy: 'ff-only';
}

export interface SyncSettings {
  /** When the morning sync runs on its own. */
  onOpen: 'firstOpenOfDay' | 'manual';
  /** What to do when a clean repo is on another branch. */
  switchBranch: 'ask' | 'auto';
  /** Write the sync's summary to today's daily note. */
  writeToDailyNote: boolean;
}

export interface WorkspaceConfig {
  version: 1;
  /** The folder that holds the clones; relative paths are from the brain. */
  cloneRoot?: string;
  repos: WorkRepo[];
  sync: SyncSettings;
}

export interface ParsedConfig {
  /** Null when the file can't be used at all. */
  config: WorkspaceConfig | null;
  /** What's wrong, in plain words, one line each. */
  problems: string[];
}

const ID = /^[A-Za-z0-9._-]+$/;
const DEFAULT_SYNC: SyncSettings = { onOpen: 'firstOpenOfDay', switchBranch: 'ask', writeToDailyNote: true };

/** True for a name git would take as a branch (or a `release/*` pattern when `glob` is set). */
export function isBranchName(name: string, glob = false): boolean {
  if (!name || name !== name.trim() || /\s/.test(name)) return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false;
  if (name.includes('..') || name.includes('//') || name.includes('@{') || name === '@') return false;
  return !(glob ? /[~^:?[\\\x00-\x1f\x7f]/ : /[~^:?*[\\\x00-\x1f\x7f]/).test(name);
}

/** True when a URL carries a password or token (`https://user:secret@host/...`). */
export function hasLogin(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*:[^/@\s]*@/i.test(url.trim()) || /^https?:\/\/[^/@\s]+@/i.test(url.trim());
}

/** Read `dossier.workspace.json`. Unknown keys are left alone. */
export function parseWorkspaceConfig(text: string): ParsedConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { config: null, problems: [`The file isn't valid JSON: ${(e as Error).message}`] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { config: null, problems: ['The file should hold one JSON object.'] };
  const r = raw as Record<string, unknown>;
  const problems: string[] = [];

  if (r.version !== undefined && r.version !== 1) problems.push(`"version" is ${JSON.stringify(r.version)}; this Dossier reads version 1.`);

  let cloneRoot: string | undefined;
  if (r.cloneRoot !== undefined) {
    if (typeof r.cloneRoot === 'string' && r.cloneRoot.trim()) cloneRoot = r.cloneRoot.trim();
    else problems.push('"cloneRoot" should be a folder path.');
  }

  const repos: WorkRepo[] = [];
  const seen = new Set<string>();
  const list = r.repos === undefined ? [] : r.repos;
  if (!Array.isArray(list)) problems.push('"repos" should be a list.');
  else {
    list.forEach((item, i) => {
      const where = `Repo ${i + 1}`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        problems.push(`${where} should be an object.`);
        return;
      }
      const repo = readRepo(item as Record<string, unknown>, where, problems);
      if (!repo) return;
      if (seen.has(repo.id.toLowerCase())) {
        problems.push(`Two repos are called "${repo.id}"; each id must be different.`);
        return;
      }
      seen.add(repo.id.toLowerCase());
      repos.push(repo);
    });
  }

  const sync = readSync(r.sync, problems);
  return { config: { version: 1, cloneRoot, repos, sync }, problems };
}

function readRepo(o: Record<string, unknown>, where: string, problems: string[]): WorkRepo | null {
  const str = (key: string): string | undefined => {
    const v = o[key];
    if (v === undefined) return undefined;
    if (typeof v === 'string' && v.trim()) return v.trim();
    problems.push(`${where}: "${key}" should be text.`);
    return undefined;
  };
  const id = str('id');
  if (!id) {
    if (o.id === undefined) problems.push(`${where} has no "id".`);
    return null;
  }
  if (!ID.test(id)) {
    problems.push(`${where}: the id "${id}" may use only letters, digits, ".", "_" and "-".`);
    return null;
  }
  const name = `"${id}"`;
  let url = str('url');
  if (url && hasLogin(url)) {
    problems.push(`${name}: take the login or token out of "url"; git uses the one your machine already has.`);
    url = undefined;
  }
  const branchField = (key: string): string | undefined => {
    const v = str(key);
    if (v && !isBranchName(v)) {
      problems.push(`${name}: "${v}" isn't a branch name git accepts ("${key}").`);
      return undefined;
    }
    return v;
  };
  const branch = branchField('branch');
  const baseBranch = branchField('baseBranch');
  const prot: string[] = [];
  if (o.protected !== undefined) {
    if (!Array.isArray(o.protected)) problems.push(`${name}: "protected" should be a list of branches.`);
    else
      for (const b of o.protected) {
        if (typeof b === 'string' && isBranchName(b.trim(), true)) prot.push(b.trim());
        else problems.push(`${name}: ${JSON.stringify(b)} in "protected" isn't a branch name.`);
      }
  }
  if (o.pullStrategy !== undefined && o.pullStrategy !== 'ff-only') problems.push(`${name}: "pullStrategy" can only be "ff-only"; Dossier never merges or rebases on a pull.`);
  const rel = (key: string): string | undefined => {
    const v = str(key);
    if (v && (path.isAbsolute(v) || v.split(/[\\/]/).includes('..'))) {
      problems.push(`${name}: "${key}" should be a path inside the repo.`);
      return undefined;
    }
    return v;
  };
  return {
    id,
    url,
    path: str('path'),
    branch,
    baseBranch,
    protected: prot,
    project: str('project'),
    prTemplate: rel('prTemplate'),
    docsFolder: rel('docsFolder'),
    pullStrategy: 'ff-only',
  };
}

function readSync(v: unknown, problems: string[]): SyncSettings {
  const sync = { ...DEFAULT_SYNC };
  if (v === undefined) return sync;
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    problems.push('"sync" should be an object.');
    return sync;
  }
  const s = v as Record<string, unknown>;
  if (s.onOpen !== undefined) {
    if (s.onOpen === 'firstOpenOfDay' || s.onOpen === 'manual') sync.onOpen = s.onOpen;
    else problems.push('"sync.onOpen" should be "firstOpenOfDay" or "manual".');
  }
  if (s.switchBranch !== undefined) {
    if (s.switchBranch === 'ask' || s.switchBranch === 'auto') sync.switchBranch = s.switchBranch;
    else problems.push('"sync.switchBranch" should be "ask" or "auto".');
  }
  if (s.writeToDailyNote !== undefined) {
    if (typeof s.writeToDailyNote === 'boolean') sync.writeToDailyNote = s.writeToDailyNote;
    else problems.push('"sync.writeToDailyNote" should be true or false.');
  }
  return sync;
}

export interface PathContext {
  /** The brain's folder, absolute. */
  brainDir: string;
  /** `dossier.workspace.cloneRoot` from settings; wins over the file's. */
  cloneRootSetting?: string;
  /** `dossier.workspace.paths`: repo id to absolute folder on this machine. */
  paths?: Record<string, string>;
  /** Turns `~/x` into an absolute path. */
  expand: (p: string) => string;
}

/** The folder that holds the clones on this machine. */
export function cloneRootOf(config: WorkspaceConfig, ctx: PathContext): string {
  const set = ctx.cloneRootSetting?.trim();
  const root = set || config.cloneRoot;
  if (!root) return path.dirname(ctx.brainDir);
  const abs = ctx.expand(root);
  return path.isAbsolute(abs) ? path.normalize(abs) : path.resolve(ctx.brainDir, abs);
}

/** Where a repo's clone is on this machine. */
export function repoDir(repo: WorkRepo, config: WorkspaceConfig, ctx: PathContext): string {
  const own = ctx.paths?.[repo.id];
  if (typeof own === 'string' && own.trim()) return path.normalize(ctx.expand(own.trim()));
  const p = repo.path ? ctx.expand(repo.path) : repo.id;
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(cloneRootOf(config, ctx), p);
}

/** A clone or project repo offered when setting work repos up. */
export interface RepoCandidate {
  /** The clone's folder, when there is one on this machine. */
  dir?: string;
  /** The remote, as the clone or the project has it. */
  url?: string;
  branch?: string;
  /** The project (section slug) it came from. */
  project?: string;
}

/** A repo id from a clone folder or a remote: `web-app` from `group/web-app.git`. */
export function repoIdOf(c: Pick<RepoCandidate, 'dir' | 'url'>): string {
  const fromUrl = c.url?.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]/).pop();
  const base = (c.dir ? path.basename(c.dir) : fromUrl) || fromUrl || 'repo';
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
}

export interface StarterResult {
  config: WorkspaceConfig;
  /** Clones outside the clone root: repo id to folder, for the machine setting. */
  paths: Record<string, string>;
}

/**
 * A first `dossier.workspace.json` from the repos picked: the clone root is
 * the folder most of the clones sit in, and clones elsewhere are listed for
 * the machine's own setting, so no absolute path lands in the brain.
 */
export function starterConfig(picked: RepoCandidate[], opts: { cloneRoot?: string; home?: string } = {}): StarterResult {
  const counts = new Map<string, number>();
  for (const c of picked) if (c.dir) counts.set(path.dirname(path.normalize(c.dir)), (counts.get(path.dirname(path.normalize(c.dir))) ?? 0) + 1);
  const rootAbs = opts.cloneRoot ?? [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];

  const used = new Set<string>();
  const repos: WorkRepo[] = [];
  const paths: Record<string, string> = {};
  for (const c of picked) {
    let id = repoIdOf(c);
    for (let n = 2; used.has(id.toLowerCase()); n++) id = `${repoIdOf(c)}-${n}`;
    used.add(id.toLowerCase());
    const repo: WorkRepo = { id, protected: [], pullStrategy: 'ff-only' };
    if (c.url && !hasLogin(c.url)) repo.url = c.url;
    if (c.dir) {
      const dir = path.normalize(c.dir);
      if (rootAbs && path.dirname(dir) === path.normalize(rootAbs)) {
        if (path.basename(dir) !== id) repo.path = path.basename(dir);
      } else paths[id] = dir;
    }
    if (c.branch && isBranchName(c.branch)) repo.branch = c.branch;
    if (c.project) repo.project = c.project;
    repos.push(repo);
  }
  const config: WorkspaceConfig = { version: 1, repos, sync: { ...DEFAULT_SYNC } };
  if (rootAbs) config.cloneRoot = tildify(path.normalize(rootAbs), opts.home);
  return { config, paths };
}

/** `/home/me/work` as `~/work` when it's under the home folder. */
export function tildify(p: string, home?: string): string {
  if (!home) return p;
  const h = path.normalize(home);
  if (p === h) return '~';
  return p.startsWith(h + path.sep) ? '~/' + p.slice(h.length + 1).split(path.sep).join('/') : p;
}

/** The config as it's written to disk: no empty or default fields. */
export function configToJson(config: WorkspaceConfig): string {
  const repos = config.repos.map((r) => {
    const o: Record<string, unknown> = { id: r.id };
    for (const k of ['url', 'path', 'branch', 'baseBranch', 'project', 'prTemplate', 'docsFolder'] as const) if (r[k]) o[k] = r[k];
    if (r.protected.length) o.protected = r.protected;
    return o;
  });
  const out: Record<string, unknown> = { version: 1 };
  if (config.cloneRoot) out.cloneRoot = config.cloneRoot;
  out.repos = repos;
  out.sync = config.sync;
  return JSON.stringify(out, null, 2) + '\n';
}

export interface WorkspaceFolderEntry {
  name: string;
  /** Absolute folder. */
  dir: string;
}

/**
 * The `.code-workspace` file for a brain and its repos: the brain first, then
 * each repo, with paths relative to the file so the window opens the same way
 * after the folders move together. Work repo mode is on in that window.
 */
export function buildCodeWorkspace(brain: WorkspaceFolderEntry, repos: WorkspaceFolderEntry[], fileDir: string): string {
  const rel = (dir: string) => {
    const r = path.relative(fileDir, dir);
    return (r === '' ? '.' : r).split(path.sep).join('/');
  };
  const body = {
    folders: [brain, ...repos].map((f) => ({ name: f.name, path: rel(f.dir) })),
    settings: { 'dossier.workspace.enabled': true },
  };
  return `// Made by Dossier from ${CONFIG_FILE} in the "${brain.name}" brain.\n// Dossier rewrites this file; change the repos in ${CONFIG_FILE} instead.\n${JSON.stringify(body, null, 2)}\n`;
}

/** The `.code-workspace` file's name for a brain folder: `work-brain.code-workspace`. */
export function codeWorkspaceName(brainDir: string): string {
  return `${path.basename(path.normalize(brainDir)) || 'brain'}.code-workspace`;
}

/**
 * True when a file (as a URI string) sits inside one of the folders (as URI
 * strings). Used to keep work repo files out of the brain's index.
 */
export function inScope(file: string, dirs: string[]): boolean {
  return dirs.some((d) => {
    const dir = d.endsWith('/') ? d : d + '/';
    return file.startsWith(dir);
  });
}
