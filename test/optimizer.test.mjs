import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const OPTIMIZER_SOURCE = readFileSync(
    new URL('../index.js', import.meta.url), 'utf8');

function createEnvironment() {
  class MockHTMLCanvasElement {
    constructor() {
      this.context = {kind: 'mock-context'};
      this.lastCall = null;
      this.lastThis = null;
    }

    getContext(...args) {
      this.lastCall = args;
      this.lastThis = this;
      return this.context;
    }
  }

  vm.runInNewContext(OPTIMIZER_SOURCE, {
    HTMLCanvasElement: MockHTMLCanvasElement,
  }, {filename: 'arras.io-canvas-optimizer.js'});

  return {
    createCanvas: () => new MockHTMLCanvasElement(),
  };
}

test('2D context requests enable desynchronized without forcing alpha', () => {
  const {createCanvas} = createEnvironment();
  const canvas = createCanvas();

  const context = canvas.getContext('2d');

  assert.equal(context, canvas.context);
  assert.equal(canvas.lastThis, canvas);
  assert.equal(canvas.lastCall[0], '2d');
  assert.deepEqual({...canvas.lastCall[1]}, {desynchronized: true});
});

test('existing 2D context options are preserved and the input is not mutated', () => {
  const {createCanvas} = createEnvironment();
  const canvas = createCanvas();
  const attributes = {
    alpha: true,
    willReadFrequently: true,
    desynchronized: false,
  };

  canvas.getContext('2d', attributes);

  assert.deepEqual({...canvas.lastCall[1]}, {
    alpha: true,
    willReadFrequently: true,
    desynchronized: true,
  });
  assert.deepEqual(attributes, {
    alpha: true,
    willReadFrequently: true,
    desynchronized: false,
  });
});

test('non-2D context requests pass through unchanged', () => {
  const {createCanvas} = createEnvironment();
  const canvas = createCanvas();
  const attributes = {antialias: true};

  const context = canvas.getContext('webgl', attributes);

  assert.equal(context, canvas.context);
  assert.equal(canvas.lastThis, canvas);
  assert.equal(canvas.lastCall.length, 2);
  assert.equal(canvas.lastCall[0], 'webgl');
  assert.equal(canvas.lastCall[1], attributes);
});
