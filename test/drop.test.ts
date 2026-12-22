import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import {
  BLACKOPS_DROP_ENDPOINT,
  DROP_MAX_BYTES,
  DROP_TOKEN_SECRET_KEY,
  buildDropPayload,
  dropHttpError,
  envGitWarning,
  parseEnvToken,
  parseTags,
  payloadTooLarge,
  pickDropToken,
  postDrop,
  previewSnippet,
  redactSecrets,
} from '../src/core/drop';
import { envFileGitState } from '../src/dropGit';
import { clearDropToken, dropToBlackOps, setDropToken } from '../src/drop';
import { FakeDocument, docs } from './mocks/vscode';

const mock = vscode as any;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });

afterEach(() => {
  vi.restoreAllMocks();
  mock.window.activeTextEditor = undefined;
});

describe('token resolution', () => {
  it('prefers SecretStorage over a .env token, and uses .env only when SecretStorage is empty', () => {
    expect(pickDropToken('secret-token', 'env-token')).toEqual({ token: 'secret-token', from: 'secret' });
    expect(pickDropToken('  ', 'env-token')).toEqual({ token: 'env-token', from: 'env' });
    expect(pickDropToken(undefined, 'env-token')).toEqual({ token: 'env-token', from: 'env' });
    expect(pickDropToken(undefined, undefined)).toBeUndefined();
  });

  it('reads BLACKOPS_DROP_TOKEN from .env text, including quotes and export', () => {
    expect(parseEnvToken('FOO=1\nBLACKOPS_DROP_TOKEN=abc123\n')).toBe('abc123');
    expect(parseEnvToken('export BLACKOPS_DROP_TOKEN="quoted-token"\n')).toBe('quoted-token');
    expect(parseEnvToken("BLACKOPS_DROP_TOKEN='single'\n")).toBe('single');
    expect(parseEnvToken('# BLACKOPS_DROP_TOKEN=nope\nOTHER=1\n')).toBeUndefined();
  });
});

describe('.env git guard', () => {
  it('warns when .env is tracked, or present in a repo and not ignored', () => {
    expect(envGitWarning({ inRepo: true, tracked: true, ignored: false })).toMatch(/tracked by git/);
    expect(envGitWarning({ inRepo: true, tracked: false, ignored: false })).toMatch(/not gitignored/);
    expect(envGitWarning({ inRepo: true, tracked: false, ignored: true })).toBeUndefined();
    expect(envGitWarning({ inRepo: false, tracked: false, ignored: true })).toBeUndefined();
  });

  it('detects a tracked .env and a gitignored one', async () => {
    const trackedDir = mkdtempSync(join(tmpdir(), 'dossier-drop-tracked-'));
    git(trackedDir, 'init', '-q');
    writeFileSync(join(trackedDir, '.env'), 'BLACKOPS_DROP_TOKEN=tracked-secret\n');
    git(trackedDir, 'add', '.env');
    git(trackedDir, 'commit', '-q', '-m', 'oops');
    expect(await envFileGitState(trackedDir)).toEqual({ inRepo: true, tracked: true, ignored: false });

    const ignoredDir = mkdtempSync(join(tmpdir(), 'dossier-drop-ignored-'));
    git(ignoredDir, 'init', '-q');
    writeFileSync(join(ignoredDir, '.gitignore'), '.env\n');
    writeFileSync(join(ignoredDir, '.env'), 'BLACKOPS_DROP_TOKEN=hidden\n');
    git(ignoredDir, 'add', '.gitignore');
    git(ignoredDir, 'commit', '-q', '-m', 'ignore env');
    expect(await envFileGitState(ignoredDir)).toEqual({ inRepo: true, tracked: false, ignored: true });

    const loose = mkdtempSync(join(tmpdir(), 'dossier-drop-nogit-'));
    writeFileSync(join(loose, '.env'), 'BLACKOPS_DROP_TOKEN=x\n');
    expect(await envFileGitState(loose)).toEqual({ inRepo: false, tracked: false, ignored: true });
  });
});

describe('payload and size', () => {
  it('posts to the hardcoded endpoint with source dossier and an idempotency key', async () => {
    expect(BLACKOPS_DROP_ENDPOINT).toBe('https://www.blackopscenter.com/api/drop');
    const payload = buildDropPayload({ text: 'Shipped the search fix.', title: 'EOD', tags: parseTags('work-log, dossier'), idempotencyKey: 'idem-1' });
    expect(payload).toEqual({
      text: 'Shipped the search fix.',
      title: 'EOD',
      tags: ['work-log', 'dossier'],
      source: 'dossier',
      idempotency_key: 'idem-1',
    });
    const calls: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = [];
    const fetchFn = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    };
    expect(await postDrop({ token: 'drop-secret', payload, fetchFn })).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(BLACKOPS_DROP_ENDPOINT);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers.Authorization).toBe('Bearer drop-secret');
    expect(JSON.parse(calls[0].init.body)).toEqual(payload);
  });

  it('refuses a payload over the 20 KB cap before sending', async () => {
    const payload = buildDropPayload({ text: 'x'.repeat(DROP_MAX_BYTES), idempotencyKey: 'big' });
    expect(payloadTooLarge(payload)).toBe(true);
    const fetchFn = vi.fn();
    const result = await postDrop({ token: 'drop-secret', payload, fetchFn });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/too large/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('lets a payload under the cap through', () => {
    const payload = buildDropPayload({ text: 'short', idempotencyKey: 'ok' });
    expect(payloadTooLarge(payload)).toBe(false);
  });
});

describe('HTTP errors', () => {
  it('maps status codes to clear messages that never include the token', async () => {
    expect(dropHttpError(404)).toMatch(/drop token/);
    expect(dropHttpError(413)).toMatch(/too large/);
    expect(dropHttpError(429)).toMatch(/rate limiting/);
    expect(dropHttpError(500)).toMatch(/later/);
    const payload = buildDropPayload({ text: 'hello', idempotencyKey: 'e1' });
    const result = await postDrop({
      token: 'super-secret-token',
      payload,
      fetchFn: async () => ({ ok: false, status: 404 }),
    });
    expect(result).toEqual({ ok: false, message: dropHttpError(404) });
    if (!result.ok) expect(result.message).not.toContain('super-secret-token');
  });

  it('redacts the token if a network error echoes it', async () => {
    const payload = buildDropPayload({ text: 'hello', idempotencyKey: 'e2' });
    const result = await postDrop({
      token: 'super-secret-token',
      payload,
      fetchFn: async () => {
        throw new Error('connect failed for Bearer super-secret-token');
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).not.toContain('super-secret-token');
      expect(result.message).toMatch(/Bearer \[token\]/);
    }
    expect(redactSecrets('Bearer abc', 'abc')).toBe('Bearer [token]');
    expect(previewSnippet('one\n\ntwo')).toBe('one two');
  });
});

describe('drop commands', () => {
  function secrets(initial?: string) {
    let value = initial;
    return {
      get: async (k: string) => (k === DROP_TOKEN_SECRET_KEY ? value : undefined),
      store: async (k: string, v: string) => {
        if (k === DROP_TOKEN_SECRET_KEY) value = v;
      },
      delete: async (k: string) => {
        if (k === DROP_TOKEN_SECRET_KEY) value = undefined;
      },
      onDidChange: () => ({ dispose() {} }),
    };
  }

  function openNote(text: string, selected?: string) {
    const uri = vscode.Uri.file('/vault/daily/today.md');
    const doc = new FakeDocument(uri, text);
    docs.set(uri.toString(), doc);
    const start = selected ? text.indexOf(selected) : 0;
    const end = selected ? start + selected.length : 0;
    mock.window.activeTextEditor = {
      document: {
        uri,
        getText: (range?: { start: { character: number }; end: { character: number } }) => (range && selected ? selected : text),
      },
      selection: selected ? { start: { character: start }, end: { character: end } } : { start: { character: 0 }, end: { character: 0 } },
    };
    mock.workspace.workspaceFolders = [{ uri: vscode.Uri.file('/vault') }];
  }

  it('stores and clears the token in SecretStorage without echoing it', async () => {
    const store = secrets();
    vi.spyOn(mock.window, 'showInputBox').mockResolvedValue('  pasted-token  ');
    const info = vi.spyOn(mock.window, 'showInformationMessage');
    await setDropToken({ secrets: store as any });
    expect(await store.get(DROP_TOKEN_SECRET_KEY)).toBe('pasted-token');
    expect(info.mock.calls[0][0]).not.toContain('pasted-token');
    await clearDropToken({ secrets: store as any });
    expect(await store.get(DROP_TOKEN_SECRET_KEY)).toBeUndefined();
  });

  it('reviews the note, then posts with the SecretStorage token', async () => {
    openNote('---\ntitle: Today\ntags: [work-log]\n---\nShipped search.\n');
    vi.spyOn(mock.window, 'showInputBox').mockResolvedValueOnce('Today').mockResolvedValueOnce('work-log');
    vi.spyOn(mock.window, 'showWarningMessage').mockResolvedValue('Drop to BlackOps');
    const info = vi.spyOn(mock.window, 'showInformationMessage');
    const fetchFn = vi.fn(async (_url: string, _init: { method: string; headers: Record<string, string>; body: string }) => ({ ok: true, status: 200 }));
    await dropToBlackOps({ secrets: secrets('stored-token') as any, fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = fetchFn.mock.calls[0][1];
    expect(init.headers.Authorization).toBe('Bearer stored-token');
    const body = JSON.parse(init.body);
    expect(body.source).toBe('dossier');
    expect(body.title).toBe('Today');
    expect(body.tags).toEqual(['work-log']);
    expect(body.text).toContain('Shipped search.');
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/i);
    expect(info.mock.calls[0][0]).toBe('Dropped to BlackOps.');
  });

  it('does not post when the review is cancelled', async () => {
    openNote('Keep this local.\n');
    vi.spyOn(mock.window, 'showInputBox').mockResolvedValue('');
    vi.spyOn(mock.window, 'showWarningMessage').mockResolvedValue(undefined);
    const fetchFn = vi.fn();
    await dropToBlackOps({ secrets: secrets('stored-token') as any, fetchFn });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('falls back to a gitignored .env and warns when .env is tracked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dossier-drop-cmd-'));
    git(dir, 'init', '-q');
    writeFileSync(join(dir, '.env'), 'BLACKOPS_DROP_TOKEN=env-token\n');
    git(dir, 'add', '.env');
    git(dir, 'commit', '-q', '-m', 'tracked env');
    const uri = vscode.Uri.file(join(dir, 'note.md'));
    mock.workspace.workspaceFolders = [{ uri: vscode.Uri.file(dir) }];
    mock.window.activeTextEditor = {
      document: { uri, getText: () => 'From the env token.\n' },
      selection: { start: { character: 0 }, end: { character: 0 } },
    };
    vi.spyOn(mock.window, 'showInputBox').mockResolvedValue('');
    const warn = vi.spyOn(mock.window, 'showWarningMessage');
    warn.mockResolvedValueOnce('Drop to BlackOps').mockResolvedValueOnce(undefined);
    const fetchFn = vi.fn();
    await dropToBlackOps({ secrets: secrets() as any, fetchFn });
    expect(warn.mock.calls[1][0]).toMatch(/tracked by git/);
    expect(fetchFn).not.toHaveBeenCalled();

    warn.mockReset();
    warn.mockResolvedValueOnce('Drop to BlackOps').mockResolvedValueOnce('Use .env token');
    const fetchOk = vi.fn(async (_url: string, _init: { method: string; headers: Record<string, string>; body: string }) => ({ ok: true, status: 200 }));
    await dropToBlackOps({ secrets: secrets() as any, fetchFn: fetchOk });
    expect(fetchOk).toHaveBeenCalledTimes(1);
    expect(fetchOk.mock.calls[0][1].headers.Authorization).toBe('Bearer env-token');
  });
});
