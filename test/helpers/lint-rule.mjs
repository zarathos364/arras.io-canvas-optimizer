import {Linter} from 'eslint';
import localPlugin from 'eslint-plugin-local';

export function lintRule(ruleName, code) {
  const linter = new Linter();
  return linter.verify(code, {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
    },
    plugins: {
      local: localPlugin,
    },
    rules: {
      [`local/${ruleName}`]: 'error',
    },
  });
}
