import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import { buildViews, extractFacts, parseBrainJson } from '../src/core/dashboard';

const SCRIPT = join(__dirname, '..', 'scripts', 'make-demo-brain.mjs');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) =>
    n === '.git' ? [] : statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith('.md') ? [join(dir, n)] : [],
  );
}

describe('demo brain script', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'dossier-demo-')), 'demo');
  execFileSync(process.execPath, [SCRIPT, out], { stdio: 'pipe' });
  const brainDir = join(out, 'northwind-brain');

  it('makes the brain and two work repos on their branches', () => {
    expect(existsSync(join(brainDir, 'brain.json'))).toBe(true);
    const branch = (d: string) => execFileSync('git', ['-C', join(out, d), 'branch', '--show-current']).toString().trim();
    expect(branch('northwind-web')).toBe('feature/checkout-redesign');
    expect(branch('northwind-api')).toBe('main');
    expect(execFileSync('git', ['-C', join(out, 'northwind-api'), 'branch', '--list', 'release/2.4']).toString()).toContain('release/2.4');
  });

  it('gives the Projects panel two live projects and one archived, with open tasks and where work lives', () => {
    const brain = parseBrainJson(readFileSync(join(brainDir, 'brain.json'), 'utf8'), '')!;
    const facts = walk(brainDir).map((f) => extractFacts(relative(brainDir, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')));
    const [view] = buildViews([brain], facts, { today: '2026-12-13', recentDays: 7, touched: new Map() });
    const by = Object.fromEntries(view.projects.map((p) => [p.section ?? "", p]));
    expect(Object.keys(by)).toEqual(expect.arrayContaining(['checkout-redesign', 'orders-api', 'legacy-billing']));
    expect(by['checkout-redesign'].tasks.length).toBe(4);
    expect(by['checkout-redesign'].work?.repo).toEqual(['https://github.com/example/northwind-web']);
    expect(by['orders-api'].work?.pr).toEqual([]);
    expect(by['legacy-billing'].archived).toBe(true);
    expect(by['legacy-billing'].tasks.length).toBe(1);
  });

  it('refuses a folder that already has files', () => {
    expect(() => execFileSync(process.execPath, [SCRIPT, out], { stdio: 'pipe' })).toThrow();
    rmSync(join(out, '..'), { recursive: true, force: true });
  });
});
