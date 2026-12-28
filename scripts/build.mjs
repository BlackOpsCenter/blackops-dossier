import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

// A build for testing can talk to a test server. It is never the one that ships.
const origin = process.env.DOSSIER_TEST_ORIGIN;
if (origin) console.warn(`TEST BUILD: Dead Drop talks to ${origin}`);

const shared = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info', target: 'es2022' };

const configs = [
  { ...shared, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', external: ['vscode'], define: origin ? { BLACKOPS_ORIGIN: JSON.stringify(origin) } : {} },
  { ...shared, entryPoints: ['src/webview/main.ts'], outfile: 'dist/webview.js', platform: 'browser', format: 'iife' },
  { ...shared, entryPoints: ['src/webview/graph.ts'], outfile: 'dist/graph.js', platform: 'browser', format: 'iife' },
];

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
}
