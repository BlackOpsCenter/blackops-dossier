import { describe, expect, it } from 'vitest';
import * as path from 'path';
import {
  buildCodeWorkspace,
  codeWorkspaceName,
  configToJson,
  hasLogin,
  inScope,
  isBranchName,
  parseWorkspaceConfig,
  repoDir,
  repoIdOf,
  starterConfig,
  tildify,
  type PathContext,
} from '../src/core/workspace';

const HOME = path.resolve('/home/me');
const expand = (p: string) => (p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : p);
const ctx = (over: Partial<PathContext> = {}): PathContext => ({ brainDir: path.join(HOME, 'work', 'brain'), expand, ...over });

describe('dossier.workspace.json', () => {
  it('reads a full config', () => {
    const { config, problems } = parseWorkspaceConfig(
      JSON.stringify({
        version: 1,
        cloneRoot: '~/work',
        repos: [
          {
            id: 'web-app',
            url: 'git@git.example.com:team/web-app.git',
            branch: 'develop',
            baseBranch: 'develop',
            protected: ['main', 'release/*'],
            project: 'project-alpha',
            prTemplate: '.github/pull_request_template.md',
            docsFolder: 'docs/tech',
            pullStrategy: 'ff-only',
          },
        ],
        sync: { onOpen: 'manual', switchBranch: 'auto', writeToDailyNote: false },
      }),
    );
    expect(problems).toEqual([]);
    expect(config).toEqual({
      version: 1,
      cloneRoot: '~/work',
      repos: [
        {
          id: 'web-app',
          url: 'git@git.example.com:team/web-app.git',
          path: undefined,
          branch: 'develop',
          baseBranch: 'develop',
          protected: ['main', 'release/*'],
          project: 'project-alpha',
          prTemplate: '.github/pull_request_template.md',
          docsFolder: 'docs/tech',
          pullStrategy: 'ff-only',
        },
      ],
      sync: { onOpen: 'manual', switchBranch: 'auto', writeToDailyNote: false },
    });
  });

  it('fills in the defaults for a short file', () => {
    const { config, problems } = parseWorkspaceConfig('{"repos":[{"id":"api"}]}');
    expect(problems).toEqual([]);
    expect(config?.sync).toEqual({ onOpen: 'firstOpenOfDay', switchBranch: 'ask', writeToDailyNote: true });
    expect(config?.repos[0]).toMatchObject({ id: 'api', protected: [], pullStrategy: 'ff-only' });
    expect(parseWorkspaceConfig('{}').config?.repos).toEqual([]);
  });

  it('says what is wrong and keeps the repos that are fine', () => {
    const { config, problems } = parseWorkspaceConfig(
      JSON.stringify({
        version: 2,
        repos: [
          { id: 'ok', branch: 'feature/x' },
          { id: 'ok' },
          { url: 'git@x.com:a/b.git' },
          { id: 'has space' },
          { id: 'leaky', url: 'https://user:tok3n@git.example.com/a/b.git', branch: 'bad..branch', pullStrategy: 'rebase' },
          { id: 'paths', docsFolder: '../outside', protected: 'main' },
          'nope',
        ],
        sync: { switchBranch: 'always' },
      }),
    );
    expect(config?.repos.map((r) => r.id)).toEqual(['ok', 'leaky', 'paths']);
    expect(config?.repos[1].url).toBeUndefined();
    expect(config?.repos[1].branch).toBeUndefined();
    expect(config?.repos[2].docsFolder).toBeUndefined();
    expect(config?.sync.switchBranch).toBe('ask');
    expect(problems).toEqual([
      '"version" is 2; this Dossier reads version 1.',
      'Two repos are called "ok"; each id must be different.',
      'Repo 3 has no "id".',
      'Repo 4: the id "has space" may use only letters, digits, ".", "_" and "-".',
      '"leaky": take the login or token out of "url"; git uses the one your machine already has.',
      '"leaky": "bad..branch" isn\'t a branch name git accepts ("branch").',
      '"leaky": "pullStrategy" can only be "ff-only"; Dossier never merges or rebases on a pull.',
      '"paths": "protected" should be a list of branches.',
      '"paths": "docsFolder" should be a path inside the repo.',
      'Repo 7 should be an object.',
      '"sync.switchBranch" should be "ask" or "auto".',
    ]);
  });

  it('refuses a file that is not a JSON object', () => {
    expect(parseWorkspaceConfig('{ nope').config).toBeNull();
    expect(parseWorkspaceConfig('[]')).toEqual({ config: null, problems: ['The file should hold one JSON object.'] });
  });

  it('writes the file back without empty fields', () => {
    const { config } = parseWorkspaceConfig('{"cloneRoot":"~/work","repos":[{"id":"api","branch":"main"}]}');
    const text = configToJson(config!);
    expect(JSON.parse(text)).toEqual({
      version: 1,
      cloneRoot: '~/work',
      repos: [{ id: 'api', branch: 'main' }],
      sync: { onOpen: 'firstOpenOfDay', switchBranch: 'ask', writeToDailyNote: true },
    });
    expect(parseWorkspaceConfig(text).config).toEqual(config);
  });
});

describe('branch names and logins', () => {
  it('knows a branch name git takes', () => {
    for (const ok of ['main', 'feature/login', 'release-1.2', 'docs/xyz-123']) expect(isBranchName(ok)).toBe(true);
    for (const bad of ['', ' main', 'a b', '-x', 'a..b', 'x.lock', 'a~1', 'a:b', 'feat/', 'a*']) expect(isBranchName(bad)).toBe(false);
    expect(isBranchName('release/*', true)).toBe(true);
  });

  it('spots a login in a URL', () => {
    expect(hasLogin('https://user:secret@git.example.com/a/b.git')).toBe(true);
    expect(hasLogin('https://oauth2@git.example.com/a/b.git')).toBe(true);
    expect(hasLogin('git@github.com:a/b.git')).toBe(false);
    expect(hasLogin('https://github.com/a/b')).toBe(false);
  });
});

describe('where clones are', () => {
  const { config } = parseWorkspaceConfig(
    JSON.stringify({ cloneRoot: '~/work', repos: [{ id: 'web-app' }, { id: 'api', path: 'services/api' }, { id: 'docs', path: '/srv/docs' }] }),
  );
  const [web, api, docs] = config!.repos;

  it('puts each repo under the clone root by its id or path', () => {
    expect(repoDir(web, config!, ctx())).toBe(path.join(HOME, 'work', 'web-app'));
    expect(repoDir(api, config!, ctx())).toBe(path.join(HOME, 'work', 'services', 'api'));
    expect(repoDir(docs, config!, ctx())).toBe(path.normalize('/srv/docs'));
  });

  it("lets this machine's settings win", () => {
    expect(repoDir(web, config!, ctx({ cloneRootSetting: '/mnt/code' }))).toBe(path.join(path.normalize('/mnt/code'), 'web-app'));
    expect(repoDir(web, config!, ctx({ paths: { 'web-app': '~/elsewhere/web' } }))).toBe(path.join(HOME, 'elsewhere', 'web'));
  });

  it("uses the brain's parent folder with no clone root, and resolves a relative one from the brain", () => {
    const bare = parseWorkspaceConfig('{"repos":[{"id":"api"}]}').config!;
    expect(repoDir(bare.repos[0], bare, ctx())).toBe(path.join(HOME, 'work', 'api'));
    const rel = parseWorkspaceConfig('{"cloneRoot":"../repos","repos":[{"id":"api"}]}').config!;
    expect(repoDir(rel.repos[0], rel, ctx())).toBe(path.join(HOME, 'work', 'repos', 'api'));
  });
});

describe('Set Up Work Repos', () => {
  it('names a repo from its folder or remote', () => {
    expect(repoIdOf({ url: 'git@git.example.com:team/web-app.git' })).toBe('web-app');
    expect(repoIdOf({ url: 'https://github.com/acme/api/' })).toBe('api');
    expect(repoIdOf({ dir: '/x/My Repo' })).toBe('My-Repo');
  });

  it('keeps machine paths out of the brain', () => {
    const w = (p: string) => path.join(HOME, 'work', p);
    const { config, paths } = starterConfig(
      [
        { dir: w('web-app'), url: 'git@x.com:team/web-app.git', branch: 'develop', project: 'project-alpha' },
        { dir: w('api-clone'), url: 'git@x.com:team/api.git', branch: 'main' },
        { dir: path.join(HOME, 'other', 'docs'), url: 'git@x.com:team/docs.git' },
        { url: 'https://x.com/team/web-app' },
        { url: 'https://u:t@x.com/team/secret.git' },
      ],
      { home: HOME },
    );
    expect(config.cloneRoot).toBe('~/work');
    expect(config.repos.map((r) => [r.id, r.path, r.branch, r.project, r.url])).toEqual([
      ['web-app', undefined, 'develop', 'project-alpha', 'git@x.com:team/web-app.git'],
      ['api-clone', undefined, 'main', undefined, 'git@x.com:team/api.git'],
      ['docs', undefined, undefined, undefined, 'git@x.com:team/docs.git'],
      ['web-app-2', undefined, undefined, undefined, 'https://x.com/team/web-app'],
      ['secret', undefined, undefined, undefined, undefined],
    ]);
    expect(paths).toEqual({ docs: path.join(HOME, 'other', 'docs') });
    // The written file round-trips and holds no absolute path.
    const text = configToJson(config);
    expect(text).not.toContain(HOME);
    expect(parseWorkspaceConfig(text).problems).toEqual([]);
  });

  it('shortens home paths', () => {
    expect(tildify(path.join(HOME, 'work'), HOME)).toBe('~/work');
    expect(tildify(HOME, HOME)).toBe('~');
    expect(tildify('/srv/x', HOME)).toBe('/srv/x');
  });
});

describe('Open Work Workspace', () => {
  it('lists the brain first, then the repos, relative to the file', () => {
    const root = path.join(HOME, 'work');
    const text = buildCodeWorkspace(
      { name: 'Work', dir: path.join(root, 'brain') },
      [
        { name: 'web-app', dir: path.join(root, 'web-app') },
        { name: 'docs', dir: path.join(HOME, 'other', 'docs') },
      ],
      root,
    );
    expect(text.startsWith('// Made by Dossier')).toBe(true);
    const body = JSON.parse(text.replace(/^\/\/.*\n/gm, ''));
    expect(body).toEqual({
      folders: [
        { name: 'Work', path: 'brain' },
        { name: 'web-app', path: 'web-app' },
        { name: 'docs', path: '../other/docs' },
      ],
      settings: { 'dossier.workspace.enabled': true },
    });
    expect(codeWorkspaceName(path.join(root, 'brain'))).toBe('brain.code-workspace');
  });
});

describe('index scope in work repo mode', () => {
  it('keeps only notes inside a brain folder', () => {
    const brains = ['file:///home/me/work/brain'];
    expect(inScope('file:///home/me/work/brain/TASKS.md', brains)).toBe(true);
    expect(inScope('file:///home/me/work/brain/sections/a/b.md', brains)).toBe(true);
    expect(inScope('file:///home/me/work/web-app/README.md', brains)).toBe(false);
    expect(inScope('file:///home/me/work/brain-old/x.md', brains)).toBe(false);
  });
});
