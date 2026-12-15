// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Shipped code runs in browsers, React Native and Node alike: none of these exist in all three. */
const PLATFORM_GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage', 'Buffer', 'process', 'require'].map(
  (name) => ({ name, message: 'Not in every runtime the SDK supports (browser, React Native, Node).' }),
);

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'examples/*/build/**', '**/coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      // Interfaces and types both describe shapes here; the codebase picks per case.
      '@typescript-eslint/consistent-type-definitions': 'off',
    },
  },
  {
    files: ['packages/*/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': ['error', ...PLATFORM_GLOBALS],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Not a secure source: use crypto.getRandomValues.' },
        { object: 'crypto', property: 'randomUUID', message: 'Missing on React Native and older Safari.' },
      ],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Build scripts run on Node.
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
);
