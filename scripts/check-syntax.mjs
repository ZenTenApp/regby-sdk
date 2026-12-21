// Bundles every public entry with its dependencies, as an app's bundler
// would, without downleveling, and checks the result runs on the browser
// floor in BROWSERS. Hermes is not checked here: Metro runs Babel over
// node_modules, so React Native gets transformed code either way.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'acorn';
import { build } from 'esbuild';

/** The supported browsers. Safari 14.1: noble v2 ships static class fields. */
const BROWSERS = 'chrome >= 85, edge >= 85, firefox >= 79, safari >= 14.1, ios_saf >= 14.5';

const OUT = join('node_modules', '.cache', 'check-syntax');
const ENTRIES = {
  'sdk-index': 'packages/sdk/dist/index.js',
  'sdk-client': 'packages/sdk/dist/client.js',
  'sdk-signers': 'packages/sdk/dist/signers.js',
  'sdk-signers-nip07': 'packages/sdk/dist/signers/nip07.js',
  'sdk-match': 'packages/sdk/dist/match.js',
  'sdk-relays': 'packages/sdk/dist/relays.js',
  'sdk-broker-key': 'packages/sdk/dist/broker-key.js',
  'sdk-guardian': 'packages/sdk/dist/guardian.js',
  'sdk-testing': 'packages/sdk/dist/testing.js',
  react: 'packages/react/dist/index.js',
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  entryPoints: ENTRIES,
  outdir: OUT,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'esnext',
  // React is the app's own; the SDK resolves to its dist through the workspace link.
  external: ['react', 'react/jsx-runtime'],
  logLevel: 'warning',
  // tsup's chunk splitting keeps an order-only import of a chunk whose
  // bindings an entry tree-shook; the SDK really has no side effects.
  logOverride: { 'ignored-bare-import': 'silent' },
});

// Class syntax, checked here because es-check reports public class fields
// (Firefox 69, Safari 14.1) under its private-field rule (Firefox 90).
// Private names and static blocks are past the floor.
const CLASS_SYNTAX = { PrivateIdentifier: 'private class member', StaticBlock: 'class static block' };

function walk(node, visit) {
  if (node === null || typeof node !== 'object' || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit);
    else walk(value, visit);
  }
}

const files = readdirSync(OUT).filter((file) => file.endsWith('.js'));
let failed = false;
for (const file of files) {
  const code = readFileSync(join(OUT, file), 'utf8');
  walk(parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }), (node) => {
    const what = CLASS_SYNTAX[node.type];
    if (what === undefined) return;
    failed = true;
    console.error(`${file}:${node.loc.start.line}: ${what} is past the browser floor`);
  });
}
if (failed) process.exit(1);

const IGNORED = [
  // Public class fields, reported under the wrong name: checked above instead.
  'PrivateClassFields',
  // noble uses these only behind a typeof check, with a fallback.
  'Uint8ArrayFromHex',
  'Uint8ArrayFromBase64',
];
const result = spawnSync(
  'es-check',
  ['checkBrowser', '--module', '--checkFeatures', '--browserslistQuery', BROWSERS, '--ignore', IGNORED.join(','), `${OUT}/*.js`],
  { stdio: 'inherit', shell: process.platform === 'win32' },
);
process.exit(result.status ?? 1);
