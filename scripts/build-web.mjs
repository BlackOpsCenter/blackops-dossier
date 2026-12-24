// Builds the editor for web pages: dist/web-editor.js and dist/web-editor.css.
// src/web/host.ts makes the sandboxed frame they run in. Neither goes in the .vsix.
import * as esbuild from 'esbuild';
import { readFileSync, writeFileSync } from 'fs';

const production = process.argv.includes('--production');
const root = new URL('..', import.meta.url).pathname;

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/web/main.ts'],
  outfile: 'dist/web-editor.js',
  platform: 'browser',
  format: 'iife',
  bundle: true,
  sourcemap: false,
  minify: production,
  target: 'es2022',
  logLevel: 'info',
});

// The VS Code sheet beats CodeMirror's base styles with !important. A theme couldn't undo that, so the
// web build drops the flag and src/web/web-editor.css outranks CodeMirror by selector instead.
const base = readFileSync(`${root}media/dossier.css`, 'utf8').replace(/\s*!important/g, '');
const web = readFileSync(`${root}src/web/web-editor.css`, 'utf8');
const css = await esbuild.transform(`${base}\n${web}`, { loader: 'css', minify: production, target: 'es2022' });
writeFileSync(`${root}dist/web-editor.css`, css.code);
console.log(`  dist/web-editor.css  ${(css.code.length / 1024).toFixed(1)}kb`);
