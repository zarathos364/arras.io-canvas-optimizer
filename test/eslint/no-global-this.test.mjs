import assert from 'node:assert/strict';
import test from 'node:test';
import {lintRule} from '../helpers/lint-rule.mjs';

function lint(code) {
  return lintRule('no-global-this', code);
}

test('allows the globalScope alias declaration', () => {
  const messages = lint('const globalScope = /** @type {*} */ (globalThis);');

  assert.deepEqual(messages, []);
});

test('ignores globalThis used as a property name', () => {
  const messages = lint(
      'const value = {globalThis: 1};\n' +
      'const other = value.globalThis;');

  assert.deepEqual(messages, []);
});

test('reports direct globalThis references', () => {
  const messages = lint('const root = globalThis;');

  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, 'local/no-global-this');
  assert.equal(messages[0].messageId, 'useGlobalScope');
  assert.equal(messages[0].message, 'Use globalScope instead of globalThis.');
});

test('reports globalThis expressions while ignoring property access', () => {
  const messages = lint('globalThis.console.log(1);');

  assert.equal(messages.length, 1);
  assert.equal(messages[0].messageId, 'useGlobalScope');
});
