import assert from 'node:assert/strict';
import test from 'node:test';
import {lintRule} from '../helpers/lint-rule.mjs';

function lint(code) {
  return lintRule('no-computed-inline-hook', code);
}

test('allows computed assignment of a named factory', () => {
  const messages = lint('obj["method"] = createHook;');

  assert.deepEqual(messages, []);
});

test('allows non-computed inline function assignment', () => {
  const messages = lint('obj.method = function() {};');

  assert.deepEqual(messages, []);
});

test('allows computed assignment of an arrow function', () => {
  const messages = lint('obj["method"] = () => {};');

  assert.deepEqual(messages, []);
});

test('reports inline function assigned to a computed property', () => {
  const messages = lint('obj["method"] = function() {};');

  assert.equal(messages.length, 1);
  assert.equal(messages[0].ruleId, 'local/no-computed-inline-hook');
  assert.equal(messages[0].messageId, 'extractNamedHookFactory');
  assert.equal(
      messages[0].message,
      'Extract a named hook factory instead of assigning an inline function ' +
        'to a computed property.');
});

test('reports named inline function assigned to a computed property', () => {
  const messages = lint('obj[key] = function namedHook() {};');

  assert.equal(messages.length, 1);
  assert.equal(messages[0].messageId, 'extractNamedHookFactory');
});
