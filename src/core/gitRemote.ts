/**
 * Git remotes and repo names for the Projects panel, free of the VS Code API.
 * Works for GitHub, GitLab (including self-hosted, with subgroups) and any
 * host that serves a repo's page at https://<host>/<path>.
 */

const DEFAULT_HOST = 'https://github.com';

/** The host setting as an origin (`https://host`), GitHub when it's empty. */
export function hostOrigin(host?: string): string {
  const h = (host ?? '').trim().replace(/\/+$/, '');
  if (!h) return DEFAULT_HOST;
  return /^https?:\/\//i.test(h) ? h : 'https://' + h;
}

/**
 * A remote or typed repo as the web URL of its page, with no user name,
 * password or token in it. Accepts https URLs, `git@host:group/repo.git`,
 * `ssh://git@host:2222/group/repo.git`, `host.tld/group/repo` and short
 * names (`group/repo`, `group/sub/repo`) on `host`.
 */
export function repoWebUrl(value: string, host?: string): string | undefined {
  const v = value.trim();
  if (!v || /\s/.test(v)) return undefined;
  let m = /^(?:https?|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(v);
  if (m) return tidy('https://' + m[1].toLowerCase(), m[2]);
  m = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(v);
  if (m) return tidy('https://' + m[1].toLowerCase(), m[2]);
  m = /^(?:[^@/\s]+@)?([\w.-]+\.[a-z]{2,}):(?!\d+\/)(.+)$/i.exec(v);
  if (m && v.includes('@')) return tidy('https://' + m[1].toLowerCase(), m[2]);
  m = /^([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})\/(.+)$/i.exec(v);
  if (m && m[2].includes('/')) return tidy('https://' + m[1].toLowerCase(), m[2]);
  if (/^[\w.-]+(\/[\w.-]+)+$/.test(v)) return tidy(hostOrigin(host), v);
  return undefined;
}

function tidy(origin: string, path: string): string | undefined {
  const p = path.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '').replace(/^\/+/, '');
  if (!p.includes('/')) return undefined;
  return `${origin}/${p}`;
}

/** A key that matches the same repo written two ways (ssh remote, https URL, short name). */
export function repoKey(value: string, host?: string): string | undefined {
  const url = repoWebUrl(value, host);
  return url?.replace(/^https?:\/\//i, '').toLowerCase();
}

/** Branch names from `git ls-remote --heads` output. */
export function parseLsRemoteHeads(out: string): string[] {
  const names: string[] = [];
  for (const line of out.split('\n')) {
    const m = /^[0-9a-f]{7,}\s+refs\/heads\/(.+?)\s*$/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

/** The panel's short text for a repo or PR value: no scheme or host, `#N` for a GitHub PR, `!N` for a GitLab merge request. */
export function shortRepoText(label: string, v: string, host?: string): string {
  let s = v.trim();
  const origin = hostOrigin(host).replace(/^https?:\/\//i, '');
  s = s.replace(/^https?:\/\//i, '');
  const lower = s.toLowerCase();
  for (const h of [origin.toLowerCase(), 'www.github.com', 'github.com']) {
    if (lower.startsWith(h + '/')) {
      s = s.slice(h.length + 1);
      break;
    }
  }
  s = s.replace(/\.git$/i, '');
  if (label === 'PR') s = s.replace(/\/-\/merge_requests\/(\d+).*$/, ' !$1').replace(/\/pulls?\/(\d+).*$/, ' #$1');
  return s;
}
