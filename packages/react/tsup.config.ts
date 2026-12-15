import { defineConfig } from 'tsup';

// Same floor as @regby/sdk. React and the SDK stay external: the app's own
// copies are used. `paths` is cleared so declarations import the SDK's
// published types instead of inlining its source.
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  target: 'es2021',
  platform: 'neutral',
  external: ['react', 'react/jsx-runtime', /^@regby\/sdk/],
  dts: { compilerOptions: { paths: {} } },
  sourcemap: true,
  clean: true,
  treeshake: true,
});
