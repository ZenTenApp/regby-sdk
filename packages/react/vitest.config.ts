/// <reference types="node" />
import { fileURLToPath } from 'node:url';
import { defineProject } from 'vitest/config';

const sdk = (path: string): string => fileURLToPath(new URL(`../sdk/src/${path}`, import.meta.url));

export default defineProject({
  resolve: {
    // The SDK's source, as tsconfig.json `paths`: tests run without a build.
    alias: [
      { find: /^@regby\/sdk$/, replacement: sdk('index.ts') },
      { find: /^@regby\/sdk\/signers\/nip07$/, replacement: sdk('signers/nip07.ts') },
      { find: /^@regby\/sdk\/(client|signers|match|relays|broker-key|guardian|testing)$/, replacement: sdk('$1/index.ts') },
    ],
  },
  test: {
    name: 'react',
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
