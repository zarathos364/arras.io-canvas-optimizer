import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const OPTIMIZER_SOURCE = readFileSync(
    new URL('../index.js', import.meta.url), 'utf8');

const DEFAULT_STATE = {
  fillStyle: '#000000',
  strokeStyle: '#000000',
  lineWidth: 1,
  globalAlpha: 1,
  lineJoin: 'miter',
  lineCap: 'butt',
};

const STATE_PROPS = Object.keys(DEFAULT_STATE);

const PATH_MUTATING_METHODS = [
  'moveTo',
  'lineTo',
  'rect',
  'roundRect',
  'ellipse',
  'arcTo',
  'quadraticCurveTo',
  'bezierCurveTo',
  'closePath',
];

/**
 * Loads the userscript against minimal Canvas 2D mocks and returns a canvas
 * factory. Each call gets a fresh atlas and cache state.
 */
function createEnvironment() {
  class MockContext2D {
    constructor(canvas) {
      this.canvas = canvas;
      this.__calls = {
        beginPath: 0,
        arc: 0,
        fill: 0,
        stroke: 0,
        drawImage: 0,
        restore: 0,
        reset: 0,
      };
      this.__nativeSets = Object.create(null);
      this.__props = Object.create(null);
      this.__drawImageArgs = null;
      this.__lastMutatorArgs = null;
      this.__dash = [];
      this.__resetNative();
    }

    __resetNative() {
      Object.assign(this.__props, DEFAULT_STATE);
      this.__dash = [];
    }

    beginPath() {
      this.__calls.beginPath++;
    }
    arc() {
      this.__calls.arc++;
    }
    fill() {
      this.__calls.fill++;
    }
    stroke() {
      this.__calls.stroke++;
    }
    drawImage(...args) {
      this.__calls.drawImage++;
      this.__drawImageArgs = args;
    }
    restore() {
      this.__calls.restore++;
    }
    reset() {
      this.__calls.reset++;
      this.__resetNative();
    }
    getLineDash() {
      return this.__dash;
    }
    setLineDash(dash) {
      this.__dash = dash.slice();
    }
  }

  for (const name of PATH_MUTATING_METHODS) {
    MockContext2D.prototype[name] = createPathMutatorMock(name);
  }

  for (const prop of STATE_PROPS) {
    Object.defineProperty(MockContext2D.prototype, prop, {
      get() {
        return this.__props[prop];
      },
      set(value) {
        this.__nativeSets[prop] = (this.__nativeSets[prop] || 0) + 1;
        this.__props[prop] = value;
      },
      configurable: true,
    });
  }

  class MockHTMLCanvasElement {
    constructor() {
      this.__width = 300;
      this.__height = 150;
      this.__contexts = new Map();
    }

    get width() {
      return this.__width;
    }
    set width(value) {
      this.__width = value;
      this.__resetContexts();
    }
    get height() {
      return this.__height;
    }
    set height(value) {
      this.__height = value;
      this.__resetContexts();
    }

    __resetContexts() {
      for (const ctx of this.__contexts.values()) {
        ctx.__resetNative();
      }
    }

    getContext(type) {
      if (type !== '2d') {
        return null;
      }
      let ctx = this.__contexts.get(type);
      if (!ctx) {
        ctx = new MockContext2D(this);
        this.__contexts.set(type, ctx);
      }
      return ctx;
    }
  }

  const createdCanvases = [];
  vm.runInNewContext(OPTIMIZER_SOURCE, {
    CanvasRenderingContext2D: MockContext2D,
    HTMLCanvasElement: MockHTMLCanvasElement,
    document: {
      createElement(tag) {
        if (tag !== 'canvas') {
          throw new Error(`unexpected element: ${tag}`);
        }
        const canvas = new MockHTMLCanvasElement();
        createdCanvases.push(canvas);
        return canvas;
      },
    },
  }, {filename: 'arrasio-canvas-optimizer.js'});

  return {
    createCanvas: () => new MockHTMLCanvasElement(),
    createdCanvases,
  };
}

function createPathMutatorMock(name) {
  return function(...args) {
    this.__calls[name] = (this.__calls[name] || 0) + 1;
    this.__lastMutatorArgs = args;
  };
}

function drawCircle(ctx, radius, color) {
  ctx.beginPath();
  ctx.arc(10, 20, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

test('isolated circle fill uses the atlas blit', () => {
  const env = createEnvironment();
  const ctx = env.createCanvas().getContext('2d');

  drawCircle(ctx, 12, '#ff0000');

  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.arc, 1);
  assert.equal(env.createdCanvases.length, 1);
  assert.deepEqual(ctx.__drawImageArgs, [
    env.createdCanvases[0],
    0,
    0,
    36,
    36,
    -3.5,
    6.5,
    27,
    27,
  ]);
});

for (const name of PATH_MUTATING_METHODS) {
  test(`path mutation via ${name} falls back to native stroke`, () => {
    const {createCanvas} = createEnvironment();
    const ctx = createCanvas().getContext('2d');

    drawCircle(ctx, 12, '#ff0000');
    const args = [1, 2, 3];
    ctx[name](...args);
    ctx.strokeStyle = '#0000ff';
    ctx.stroke();

    assert.equal(ctx.__calls.drawImage, 1);
    assert.equal(ctx.__calls.stroke, 1);
    assert.equal(ctx.__calls[name], 1);
    assert.deepEqual(ctx.__lastMutatorArgs, args);
  });
}

test('fill followed by stroke on the same circle uses both sprites', () => {
  const {createCanvas} = createEnvironment();
  const ctx = createCanvas().getContext('2d');

  drawCircle(ctx, 12, '#ff0000');
  ctx.strokeStyle = '#0000ff';
  ctx.lineWidth = 2;
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 2);
  assert.equal(ctx.__calls.stroke, 0);
});

test('stroke sprites use line width, cap and join in the cache key', () => {
  const env = createEnvironment();
  const ctx = env.createCanvas().getContext('2d');

  ctx.beginPath();
  ctx.arc(10, 20, 12, 0, Math.PI * 2);
  ctx.strokeStyle = '#0000ff';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 1);
  const atlasCtx = env.createdCanvases[0].getContext('2d');
  assert.equal(atlasCtx.lineWidth, 3);
  assert.equal(atlasCtx.lineCap, 'round');
  assert.equal(atlasCtx.lineJoin, 'round');
  assert.equal(atlasCtx.strokeStyle, '#0000ff');

  ctx.beginPath();
  ctx.arc(10, 20, 12, 0, Math.PI * 2);
  ctx.lineCap = 'square';
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 2);
  assert.equal(atlasCtx.lineCap, 'square');

  ctx.beginPath();
  ctx.arc(10, 20, 12, 0, Math.PI * 2);
  ctx.lineJoin = 'bevel';
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 3);
  assert.equal(atlasCtx.lineJoin, 'bevel');

  ctx.beginPath();
  ctx.arc(10, 20, 12, 0, Math.PI * 2);
  ctx.lineWidth = 4;
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 4);
  assert.equal(atlasCtx.lineWidth, 5);
  assert.equal(ctx.__calls.stroke, 0);
});

test('dashed stroke falls back to native stroke', () => {
  const {createCanvas} = createEnvironment();
  const ctx = createCanvas().getContext('2d');

  ctx.setLineDash([4, 2]);
  ctx.beginPath();
  ctx.arc(10, 20, 12, 0, Math.PI * 2);
  ctx.strokeStyle = '#0000ff';
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 0);
  assert.equal(ctx.__calls.stroke, 1);
});

test('stroke ratio that quantizes to zero falls back to native stroke', () => {
  const {createCanvas} = createEnvironment();
  const ctx = createCanvas().getContext('2d');

  ctx.beginPath();
  ctx.arc(10, 20, 100, 0, Math.PI * 2);
  ctx.strokeStyle = '#0000ff';
  ctx.lineWidth = 0.5;
  ctx.stroke();

  assert.equal(ctx.__calls.drawImage, 0);
  assert.equal(ctx.__calls.stroke, 1);
});

test('canvas resize invalidates the cached context state', () => {
  const {createCanvas} = createEnvironment();
  const canvas = createCanvas();
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ff0000';
  ctx.fillStyle = '#ff0000';
  assert.equal(ctx.__nativeSets.fillStyle, 1);

  canvas.width = 640;
  assert.equal(ctx.fillStyle, '#000000');

  ctx.fillStyle = '#ff0000';
  assert.equal(ctx.__nativeSets.fillStyle, 2);
  assert.equal(ctx.fillStyle, '#ff0000');

  canvas.height = 480;
  assert.equal(ctx.fillStyle, '#000000');
  ctx.fillStyle = '#ff0000';
  assert.equal(ctx.__nativeSets.fillStyle, 3);

  drawCircle(ctx, 12, '#ff0000');
  assert.equal(ctx.__calls.drawImage, 1);
  canvas.width = 800;
  ctx.strokeStyle = '#0000ff';
  ctx.stroke();
  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('ctx.reset() invalidates the cached context state', () => {
  const {createCanvas} = createEnvironment();
  const ctx = createCanvas().getContext('2d');

  ctx.fillStyle = '#ff0000';
  ctx.reset();
  assert.equal(ctx.fillStyle, '#000000');

  ctx.fillStyle = '#ff0000';
  assert.equal(ctx.__nativeSets.fillStyle, 2);
  assert.equal(ctx.fillStyle, '#ff0000');

  drawCircle(ctx, 12, '#ff0000');
  assert.equal(ctx.__calls.drawImage, 1);
  ctx.reset();
  ctx.strokeStyle = '#0000ff';
  ctx.stroke();
  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('ctx.restore() invalidates the cached context state', () => {
  const {createCanvas} = createEnvironment();
  const ctx = createCanvas().getContext('2d');

  ctx.fillStyle = '#ff0000';
  ctx.restore();
  ctx.fillStyle = '#ff0000';

  assert.equal(ctx.__nativeSets.fillStyle, 2);
  assert.equal(ctx.__calls.restore, 1);
});

const FALLBACK_CASES = [
  ['radius above the maximum', (ctx) => {
    ctx.beginPath();
    ctx.arc(10, 20, 129, 0, Math.PI * 2);
    ctx.fillStyle = '#ff0000';
    ctx.fill();
  }],
  ['radius below 1', (ctx) => {
    ctx.beginPath();
    ctx.arc(10, 20, 0.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ff0000';
    ctx.fill();
  }],
  ['partial arc', (ctx) => {
    ctx.beginPath();
    ctx.arc(10, 20, 12, 0, Math.PI);
    ctx.fillStyle = '#ff0000';
    ctx.fill();
  }],
  ['fill rule argument', (ctx) => {
    ctx.beginPath();
    ctx.arc(10, 20, 12, 0, Math.PI * 2);
    ctx.fillStyle = '#ff0000';
    ctx.fill('evenodd');
  }],
  ['non-string fill style', (ctx) => {
    ctx.beginPath();
    ctx.arc(10, 20, 12, 0, Math.PI * 2);
    ctx.fillStyle = {kind: 'gradient'};
    ctx.fill();
  }],
];

for (const [name, draw] of FALLBACK_CASES) {
  test(`native fill fallback for ${name}`, () => {
    const {createCanvas} = createEnvironment();
    const ctx = createCanvas().getContext('2d');

    draw(ctx);

    assert.equal(ctx.__calls.drawImage, 0);
    assert.equal(ctx.__calls.fill, 1);
  });
}

test('full atlas falls back to native fill and keeps cached sprites', () => {
  const {createCanvas} = createEnvironment();
  const ctx = createCanvas().getContext('2d');

  for (let i = 0; i < 49; i++) {
    drawCircle(ctx, 128, `#0000${i.toString(16).padStart(2, '0')}`);
  }
  assert.equal(ctx.__calls.drawImage, 49);
  assert.equal(ctx.__calls.fill, 0);

  drawCircle(ctx, 128, '#100000');
  assert.equal(ctx.__calls.drawImage, 49);
  assert.equal(ctx.__calls.fill, 1);

  drawCircle(ctx, 128, '#200000');
  assert.equal(ctx.__calls.drawImage, 49);
  assert.equal(ctx.__calls.fill, 2);

  drawCircle(ctx, 128, '#000000');
  assert.equal(ctx.__calls.drawImage, 50);
  assert.equal(ctx.__calls.fill, 2);
});
