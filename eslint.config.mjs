import js from '@eslint/js';
import globals from 'globals';
import {defineConfig} from 'eslint/config';

const sharedRules = {
  'no-constant-condition': ['error', {checkLoops: false}],
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-return-assign': 'error',
  'no-self-compare': 'error',
  'no-shadow': ['error', {builtinGlobals: false}],
  'no-throw-literal': 'error',
  'no-unmodified-loop-condition': 'error',
  'no-unused-expressions': 'error',
  'no-unused-vars': ['error', {args: 'after-used', caughtErrors: 'none'}],
  'no-var': 'error',
  'eqeqeq': ['error', 'always'],
  'prefer-const': 'error',
};

export default defineConfig([
  {
    plugins: {js},
    extends: ['js/recommended'],
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
    languageOptions: {ecmaVersion: 'latest'},
    rules: sharedRules,
  },
  {
    files: ['index.js', 'scripts/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {...globals.browser, copy: 'readonly'},
    },
  },
  {
    files: ['test/**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: {...globals.node},
    },
  },
]);
