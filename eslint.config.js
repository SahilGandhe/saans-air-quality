'use strict';

/**
 * ESLint flat config. Run on demand with `npm run lint` (uses npx, so the
 * app itself keeps zero runtime or build dependencies).
 */

const nodeGlobals = {
  require: 'readonly', module: 'writable', process: 'readonly', console: 'readonly',
  __dirname: 'readonly', Buffer: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
  fetch: 'readonly', AbortController: 'readonly', URL: 'readonly', URLSearchParams: 'readonly',
};

const browserGlobals = {
  window: 'readonly', document: 'readonly', navigator: 'readonly', localStorage: 'readonly',
  fetch: 'readonly', console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
  requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly', location: 'readonly',
  URLSearchParams: 'readonly', AbortController: 'readonly', Intl: 'readonly', getComputedStyle: 'readonly',
  matchMedia: 'readonly', devicePixelRatio: 'readonly', IntersectionObserver: 'readonly',
  ResizeObserver: 'readonly', alert: 'readonly', addEventListener: 'readonly', innerWidth: 'readonly', innerHeight: 'readonly', performance: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
};

const rules = {
  'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
  'no-undef': 'error',
  'prefer-const': 'warn',
  'no-var': 'error',
  eqeqeq: ['warn', 'always', { null: 'ignore' }],
};

module.exports = [
  { ignores: ['node_modules/**', 'data/**'] },
  {
    files: ['server.js', 'lib/**/*.js', 'test/**/*.js', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: nodeGlobals },
    rules,
  },
  {
    files: ['public/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: browserGlobals },
    rules,
  },
];
