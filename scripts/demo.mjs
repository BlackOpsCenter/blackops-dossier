// Builds a self-contained demo page: the real webview bundle with a stand-in for VS Code.
// Usage: node scripts/demo.mjs <out.html>   (run `npm run build:prod` first)
import { readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, relative } from 'path';

const out = process.argv[2] ?? 'demo.html';
const root = new URL('..', import.meta.url).pathname;
const vault = join(root, 'test/fixtures/vault');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.md') ? [join(d, f)] : []));
const files = Object.fromEntries(walk(vault).map((f) => [relative(vault, f), readFileSync(f, 'utf8')]));
const bundle = readFileSync(join(root, 'dist/webview.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
const css = readFileSync(join(root, 'media/vaultline.css'), 'utf8');
const template = readFileSync(join(root, 'scripts/demo-template.html'), 'utf8');

const html = template
  .replace('/*VAULTLINE_CSS*/', () => css)
  .replace('/*VAULT_FILES*/null', () => JSON.stringify(files).replace(/</g, '\\u003c'))
  .replace('/*VAULTLINE_BUNDLE*/', () => bundle);
writeFileSync(out, html);
console.log(`wrote ${out} (${(html.length / 1024).toFixed(0)} KB)`);
