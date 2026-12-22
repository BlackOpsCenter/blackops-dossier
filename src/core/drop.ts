/**
 * One-way BlackOps drop: a write-only HTTPS POST. No MCP, no reads, no
 * account sign-in. The endpoint is baked in; the only secret is a drop token
 * kept in VS Code SecretStorage or a local `.env`.
 */

/** Hardcoded. There is no setting or env var for this URL. */
export const BLACKOPS_DROP_ENDPOINT = 'https://www.blackopscenter.com/api/drop';

/** Client-side cap matching the drop API's ~20 KB body limit. */
export const DROP_MAX_BYTES = 20 * 1024;

export const DROP_SOURCE = 'dossier' as const;
export const DROP_TOKEN_ENV = 'BLACKOPS_DROP_TOKEN';
export const DROP_TOKEN_SECRET_KEY = 'dossier.blackOpsDropToken';

export interface DropPayload {
  text: string;
  title?: string;
  tags?: string[];
  source: typeof DROP_SOURCE;
  idempotency_key: string;
}

export type TokenOrigin = 'secret' | 'env';

export interface ResolvedToken {
  token: string;
  from: TokenOrigin;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Read `BLACKOPS_DROP_TOKEN` from a `.env` file's text. Other keys are ignored. */
export function parseEnvToken(fileText: string): string | undefined {
  for (const raw of fileText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?BLACKOPS_DROP_TOKEN\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[1].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    return value || undefined;
  }
  return undefined;
}

/** SecretStorage wins. `.env` is only used when no stored token is set. */
export function pickDropToken(secret: string | undefined, envToken: string | undefined): ResolvedToken | undefined {
  const fromSecret = secret?.trim();
  if (fromSecret) return { token: fromSecret, from: 'secret' };
  const fromEnv = envToken?.trim();
  if (fromEnv) return { token: fromEnv, from: 'env' };
  return undefined;
}

export function parseTags(input: string): string[] {
  return input
    .split(',')
    .map((t) => t.trim().replace(/^#/, ''))
    .filter(Boolean);
}

export function buildDropPayload(opts: { text: string; title?: string; tags?: string[]; idempotencyKey: string }): DropPayload {
  const payload: DropPayload = {
    text: opts.text,
    source: DROP_SOURCE,
    idempotency_key: opts.idempotencyKey,
  };
  const title = opts.title?.trim();
  if (title) payload.title = title;
  const tags = (opts.tags ?? []).map((t) => t.trim()).filter(Boolean);
  if (tags.length) payload.tags = tags;
  return payload;
}

export function payloadBytes(payload: DropPayload): number {
  return utf8Bytes(JSON.stringify(payload));
}

export function payloadTooLarge(payload: DropPayload): boolean {
  return payloadBytes(payload) > DROP_MAX_BYTES;
}

export function previewSnippet(text: string, max = 280): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1))}…`;
}

export function sizeSummary(text: string, payload: DropPayload): string {
  return `${text.length} characters, ${utf8Bytes(text)} bytes of text, ${payloadBytes(payload)} bytes in the request (limit ${DROP_MAX_BYTES} bytes)`;
}

/** Strip a token and Bearer values from a message before it is shown or logged. */
export function redactSecrets(message: string, token?: string): string {
  let out = message;
  if (token) out = out.split(token).join('[token]');
  return out.replace(/Bearer\s+\S+/gi, 'Bearer [token]');
}

export function dropHttpError(status: number): string {
  if (status === 404 || status === 401 || status === 403) {
    return 'BlackOps did not accept the drop token. Set a new write-only token and try again.';
  }
  if (status === 413) return 'That drop is too large. Keep it under 20 KB.';
  if (status === 429) return 'BlackOps is rate limiting drops. Wait a bit and try again.';
  if (status >= 500) return 'BlackOps could not take the drop right now. Try again later.';
  return `BlackOps refused the drop (HTTP ${status}).`;
}

export function tooLargeMessage(payload: DropPayload): string {
  return `That drop is too large (${payloadBytes(payload)} bytes). Keep it under 20 KB.`;
}

/**
 * Warn when `.env` could leak into git. `undefined` means it is safe to use
 * (ignored, or the folder is not a git repo).
 */
export function envGitWarning(opts: { inRepo: boolean; tracked: boolean; ignored: boolean }): string | undefined {
  if (!opts.inRepo) return undefined;
  if (opts.tracked) {
    return '.env is tracked by git. Using BLACKOPS_DROP_TOKEN from it could commit the drop token. Continue only if you mean to.';
  }
  if (!opts.ignored) {
    return '.env is not gitignored. Add .env to .gitignore before you commit, or the drop token could land in git.';
  }
  return undefined;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;

export async function postDrop(opts: { token: string; payload: DropPayload; fetchFn?: FetchLike }): Promise<{ ok: true } | { ok: false; message: string }> {
  if (payloadTooLarge(opts.payload)) return { ok: false, message: tooLargeMessage(opts.payload) };
  const fetchFn = opts.fetchFn ?? (globalThis.fetch as FetchLike);
  try {
    const res = await fetchFn(BLACKOPS_DROP_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(opts.payload),
    });
    if (res.ok) return { ok: true };
    return { ok: false, message: dropHttpError(res.status) };
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'network error';
    return { ok: false, message: redactSecrets(`Could not reach BlackOps to drop this note. ${raw}`, opts.token) };
  }
}
