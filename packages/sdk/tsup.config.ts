import { defineConfig } from 'tsup';

// One entry per public subpath. ES2021 output keeps the SDK's own code under
// the floor its dependencies set (noble v2 ships ES2022 public class fields);
// scripts/check-syntax.mjs checks the bundled whole against the browser list.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    client: 'src/client/index.ts',
    signers: 'src/signers/index.ts',
    'signers/nip07': 'src/signers/nip07.ts',
    match: 'src/match/index.ts',
    relays: 'src/relays/index.ts',
    'broker-key': 'src/broker-key/index.ts',
    guardian: 'src/guardian/index.ts',
    testing: 'src/testing/index.ts',
  },
  format: ['esm'],
  target: 'es2021',
  platform: 'neutral',
  dts: true,
  splitting: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
});
