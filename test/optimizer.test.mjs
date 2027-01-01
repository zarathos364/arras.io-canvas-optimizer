import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const OPTIMIZER_SOURCE = readFileSync(
    new URL('../index.js', import.meta.url), 'utf8');

function createEnvironment(options = {}) {
  class MockHTMLCanvasElement {
    constructor(width = 300, height = 150) {
      this.width = width;
      this.height = height;
    }
  }

  class MockOffscreenCanvas {
    constructor(width = 300, height = 150) {
      this.width = width;
      this.height = height;
    }
  }

  class MockContext2D {
    constructor(canvas = new MockHTMLCanvasElement()) {
      this.__getterCounts = {canvas: 0, filter: 0};
      this.__canvas = canvas;
      this.lineWidth = 1;
      this.lineJoin = 'miter';
      this.lineCap = 'butt';
      this.miterLimit = 10;
      this.globalCompositeOperation = 'source-over';
      this.shadowBlur = 0;
      this.shadowOffsetX = 0;
      this.shadowOffsetY = 0;
      this.__filter = 'none';
      this.__calls = {
        beginPath: 0,
        moveTo: 0,
        lineTo: 0,
        closePath: 0,
        stroke: 0,
        fill: 0,
        drawImage: 0,
        reset: 0,
        fillRect: 0,
        strokeRect: 0,
        clearRect: 0,
        fillText: 0,
        strokeText: 0,
        putImageData: 0,
      };
      this.__strokeArgs = null;
      this.__fillArgs = null;
      this.__drawImageArgs = null;
      this.__geometryCalls = Object.create(null);
      this.__geometryArgs = Object.create(null);
      this.__transform = {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};
      this.__transformStack = [];
      this.__getTransformCalls = 0;
    }

    get canvas() {
      this.__getterCounts.canvas++;
      return this.__canvas;
    }

    get filter() {
      this.__getterCounts.filter++;
      return this.__filter;
    }

    set filter(value) {
      this.__filter = value;
    }

    __recordGeometry(name, args) {
      this.__geometryCalls[name] = (this.__geometryCalls[name] || 0) + 1;
      this.__geometryArgs[name] = args;
    }

    beginPath() {
      this.__calls.beginPath++;
    }
    moveTo(...args) {
      this.__calls.moveTo++;
      this.__lastArgs = args;
    }
    lineTo(...args) {
      this.__calls.lineTo++;
      this.__lastArgs = args;
    }
    closePath() {
      this.__calls.closePath++;
    }
    fill(...args) {
      this.__calls.fill++;
      this.__fillArgs = args;
    }
    stroke(...args) {
      this.__calls.stroke++;
      this.__strokeArgs = args;
    }
    drawImage(...args) {
      this.__calls.drawImage++;
      this.__drawImageArgs = args;
    }
    reset() {
      this.__calls.reset++;
      this.__transform = {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};
      this.__transformStack = [];
    }
    fillRect(...args) {
      this.__calls.fillRect++;
      this.__lastArgs = args;
    }
    strokeRect(...args) {
      this.__calls.strokeRect++;
      this.__lastArgs = args;
    }
    clearRect(...args) {
      this.__calls.clearRect++;
      this.__lastArgs = args;
    }
    fillText(...args) {
      this.__calls.fillText++;
      this.__lastArgs = args;
    }
    strokeText(...args) {
      this.__calls.strokeText++;
      this.__lastArgs = args;
    }
    putImageData(...args) {
      this.__calls.putImageData++;
      this.__lastArgs = args;
    }
    __multiplyTransform(a, b, c, d, e, f) {
      const m = this.__transform;
      this.__transform = {
        a: m.a * a + m.c * b,
        b: m.b * a + m.d * b,
        c: m.a * c + m.c * d,
        d: m.b * c + m.d * d,
        e: m.a * e + m.c * f + m.e,
        f: m.b * e + m.d * f + m.f,
      };
    }
    setTransform(a, b, c, d, e, f) {
      this.__transform = {a, b, c, d, e, f};
    }
    resetTransform() {
      this.__transform = {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};
    }
    transform(a, b, c, d, e, f) {
      this.__multiplyTransform(a, b, c, d, e, f);
    }
    translate(x, y) {
      this.__multiplyTransform(1, 0, 0, 1, x, y);
    }
    scale(x, y) {
      this.__multiplyTransform(x, 0, 0, y, 0, 0);
    }
    rotate(angle) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      this.__multiplyTransform(cos, sin, -sin, cos, 0, 0);
    }
    save() {
      this.__transformStack.push({...this.__transform});
    }
    restore() {
      const saved = this.__transformStack.pop();
      if (saved) {
        this.__transform = {...saved};
      }
    }
    arc(...args) {
      this.__recordGeometry('arc', args);
    }
    ellipse(...args) {
      this.__recordGeometry('ellipse', args);
    }
    rect(...args) {
      this.__recordGeometry('rect', args);
    }
    roundRect(...args) {
      this.__recordGeometry('roundRect', args);
    }
    arcTo(...args) {
      this.__recordGeometry('arcTo', args);
    }
    quadraticCurveTo(...args) {
      this.__recordGeometry('quadraticCurveTo', args);
    }
    bezierCurveTo(...args) {
      this.__recordGeometry('bezierCurveTo', args);
    }
    getTransform() {
      this.__getTransformCalls++;
      return this.__transform;
    }
  }

  class MockOffscreenContext2D {
    constructor(canvas) {
      this.__canvas = canvas;
      this.__calls = {
        fill: 0,
        stroke: 0,
        fillRect: 0,
        strokeRect: 0,
        clearRect: 0,
        fillText: 0,
        strokeText: 0,
        putImageData: 0,
        drawImage: 0,
        reset: 0,
      };
    }

    get canvas() {
      return this.__canvas;
    }

    fill(...args) {
      this.__calls.fill++;
      this.__lastArgs = args;
    }
    stroke(...args) {
      this.__calls.stroke++;
      this.__lastArgs = args;
    }
    fillRect(...args) {
      this.__calls.fillRect++;
      this.__lastArgs = args;
    }
    strokeRect(...args) {
      this.__calls.strokeRect++;
      this.__lastArgs = args;
    }
    clearRect(...args) {
      this.__calls.clearRect++;
      this.__lastArgs = args;
    }
    fillText(...args) {
      this.__calls.fillText++;
      this.__lastArgs = args;
    }
    strokeText(...args) {
      this.__calls.strokeText++;
      this.__lastArgs = args;
    }
    putImageData(...args) {
      this.__calls.putImageData++;
      this.__lastArgs = args;
    }
    drawImage(...args) {
      this.__calls.drawImage++;
      this.__lastArgs = args;
    }
    reset() {
      this.__calls.reset++;
    }
  }

  const sandbox = {
    CanvasRenderingContext2D: MockContext2D,
    HTMLCanvasElement: MockHTMLCanvasElement,
    OffscreenCanvas: MockOffscreenCanvas,
    OffscreenCanvasRenderingContext2D: MockOffscreenContext2D,
  };
  if (options.createImageBitmap) {
    sandbox.createImageBitmap = options.createImageBitmap;
  }
  if (options.performance) {
    sandbox.performance = options.performance;
  }

  const context = vm.createContext(sandbox);
  vm.runInContext(OPTIMIZER_SOURCE, context, {
    filename: 'arras.io-canvas-optimizer.js',
  });

  return {
    createContext: (canvas) => new MockContext2D(canvas),
    createCanvas: (width, height) =>
      new MockHTMLCanvasElement(width, height),
    createOffscreenCanvas: (width, height) =>
      new MockOffscreenCanvas(width, height),
    createOffscreenContext: (canvas) =>
      new MockOffscreenContext2D(canvas),
    getConfig: () => sandbox.ARRAS_CANVAS_OPTIMIZER_CONFIG,
  };
}

function tracePolygon(ctx, points, close = true) {
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i][0], points[i][1]);
  }
  if (close) {
    ctx.closePath();
  }
}

test('visible small closed polygon keeps fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);
  assert.equal(ctx.__calls.beginPath, 1);
  assert.equal(ctx.__calls.moveTo, 1);
  assert.equal(ctx.__calls.lineTo, 3);
  assert.equal(ctx.__calls.closePath, 1);
});

const OFFSCREEN_CASES = [
  ['right', [[400, 0], [450, 0], [450, 30], [400, 30]]],
  ['left', [[-50, 0], [-10, 0], [-10, 30], [-50, 30]]],
  ['bottom', [[0, 200], [50, 200], [50, 230], [0, 230]]],
  ['top', [[0, -50], [50, -50], [50, -10], [0, -10]]],
];

for (const [side, points] of OFFSCREEN_CASES) {
  test(`offscreen ${side} polygon skips both fill and stroke`, () => {
    const ctx = createEnvironment().createContext();

    tracePolygon(ctx, points);
    ctx.fill();
    ctx.stroke();

    assert.equal(ctx.__calls.fill, 0);
    assert.equal(ctx.__calls.stroke, 0);
  });
}

test('offscreen culling uses the current transform', () => {
  const ctx = createEnvironment().createContext();
  ctx.__transform = {a: 1, b: 0, c: 0, d: 1, e: 400, f: 0};

  tracePolygon(ctx, [[0, 0], [30, 0], [30, 25], [0, 25]]);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('partially visible polygon still fills and strokes', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[-10, 0], [30, 0], [30, 30], [-10, 30]]);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen open polyline skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[400, 0], [405, 0], [405, 5]], false);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('visible open polyline keeps stroke', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[0, 0], [5, 0], [5, 5]], false);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen rect skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.rect(400, 0, 20, 20);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('rect bounds respect negative width and height', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.rect(350, 160, -100, -100);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);

  const offscreen = createEnvironment().createContext();
  offscreen.beginPath();
  offscreen.rect(10, -50, 10, -100);
  offscreen.fill();
  offscreen.stroke();

  assert.equal(offscreen.__calls.fill, 0);
  assert.equal(offscreen.__calls.stroke, 0);
});

test('offscreen roundRect skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.roundRect(400, 0, 20, 20, 4);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('offscreen arc skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.arc(400, 0, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('arc bounds include radius around an offscreen center', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.arc(350, 50, 100, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen ellipse skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.ellipse(400, 0, 10, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('ellipse bounds use the larger radius even when rotated', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.ellipse(360, 50, 50, 200, Math.PI / 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen quadratic curve skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.quadraticCurveTo(410, 5, 420, 0);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('quadratic curve keeps native draw when a control point is visible', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.quadraticCurveTo(100, 50, 400, 10);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen bezier curve skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.bezierCurveTo(410, 10, 420, 10, 430, 0);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
});

test('bezier curve keeps native draw when a control point is visible', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.bezierCurveTo(410, 10, 100, 50, 430, 0);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

test('lineTo without a current point keeps native draw', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.lineTo(100, 50);
  ctx.moveTo(400, 0);
  ctx.lineTo(410, 0);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

test('quadratic curve without a current point keeps native draw', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.quadraticCurveTo(100, 50, 150, 50);
  ctx.moveTo(400, 0);
  ctx.lineTo(410, 0);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen arcTo path keeps native draw', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.lineTo(405, 0);
  ctx.lineTo(405, 5);
  ctx.arcTo(5, 0, 5, 5, 5);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

/** @type {!Array<!Array<any>>} */
const NON_FINITE_GEOMETRY_CASES = [
  ['rect', (ctx) => ctx.rect(Infinity, 0, 10, 10)],
  ['arc', (ctx) => ctx.arc(NaN, 0, 5, 0, Math.PI * 2)],
  ['ellipse', (ctx) => ctx.ellipse(0, 0, Infinity, 5, 0, 0, Math.PI * 2)],
];

for (const [name, addGeometry] of NON_FINITE_GEOMETRY_CASES) {
  test(`non-finite ${name} geometry disables culling for the path`, () => {
    const ctx = createEnvironment().createContext();

    ctx.beginPath();
    addGeometry(ctx);
    ctx.moveTo(400, 0);
    ctx.lineTo(410, 0);
    ctx.fill();
    ctx.stroke();

    assert.equal(ctx.__calls.fill, 1);
    assert.equal(ctx.__calls.stroke, 1);
  });
}

/** @type {!Array<!Array<any>>} */
const GEOMETRY_CASES = [
  ['arc', [0, 0, 5, 0, Math.PI * 2]],
  ['ellipse', [0, 0, 5, 5, 0, 0, Math.PI * 2]],
  ['rect', [0, 0, 5, 5]],
  ['roundRect', [0, 0, 5, 5, 2]],
  ['arcTo', [5, 0, 5, 5, 5]],
  ['quadraticCurveTo', [5, 0, 5, 5]],
  ['bezierCurveTo', [5, 0, 5, 5, 5, 5]],
];

for (const [name, expectedArgs] of GEOMETRY_CASES) {
  test(`${name} forwards its arguments`, () => {
    const ctx = createEnvironment().createContext();

    ctx.beginPath();
    ctx.moveTo(400, 0);
    ctx.lineTo(405, 0);
    ctx[name](...expectedArgs);
    ctx.closePath();

    assert.equal(ctx.__geometryCalls[name], 1);
    assert.deepEqual([...ctx.__geometryArgs[name]], expectedArgs);
  });
}

test('multi-subpath offscreen path skips fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.lineTo(405, 0);
  ctx.lineTo(405, 5);
  ctx.closePath();
  ctx.moveTo(410, 0);
  ctx.lineTo(415, 0);
  ctx.lineTo(415, 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 0);
  assert.equal(ctx.__calls.beginPath, 1);
});

test('multi-subpath path with a visible subpath keeps fill and stroke', () => {
  const ctx = createEnvironment().createContext();

  ctx.beginPath();
  ctx.moveTo(400, 0);
  ctx.lineTo(405, 0);
  ctx.lineTo(405, 5);
  ctx.closePath();
  ctx.moveTo(10, 0);
  ctx.lineTo(15, 0);
  ctx.lineTo(15, 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('beginPath resets tracking for the next path', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  tracePolygon(ctx, [[500, 0], [510, 0], [510, 10], [500, 10]]);
  ctx.stroke();

  assert.equal(ctx.__calls.beginPath, 2);
  assert.equal(ctx.__calls.stroke, 0);
});

test('path tracking stays independent across contexts', () => {
  const env = createEnvironment();
  const first = env.createContext();
  const second = env.createContext();

  tracePolygon(first, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  tracePolygon(second, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  second.fill();
  first.fill();
  first.fill();
  second.fill();

  assert.equal(first.__calls.fill, 2);
  assert.equal(second.__calls.fill, 0);
});

test('stroke with a Path2D argument passes through even offscreen', () => {
  const ctx = createEnvironment().createContext();
  const path = {kind: 'path2d'};

  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.stroke(path);

  assert.equal(ctx.__calls.stroke, 1);
  assert.equal(ctx.__strokeArgs.length, 1);
  assert.equal(ctx.__strokeArgs[0], path);
});

test('fill with a Path2D argument passes through even offscreen', () => {
  const ctx = createEnvironment().createContext();
  const path = {kind: 'path2d'};

  tracePolygon(ctx, [[400, 0], [420, 0], [420, 10], [400, 10]]);
  ctx.fill(path);

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__fillArgs.length, 1);
  assert.equal(ctx.__fillArgs[0], path);
});

test('reset clears the tracked path before stroke', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.reset();
  ctx.stroke();

  assert.equal(ctx.__calls.reset, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('stroke culling keeps near-edge strokes when line width reaches canvas', () => {
  const ctx = createEnvironment().createContext();
  ctx.lineWidth = 20;
  ctx.lineJoin = 'round';

  tracePolygon(ctx, [[-8, 0], [-2, 0], [-2, 20], [-8, 20]]);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.stroke, 1);
});

test('stroke culling pads bounds by miter limit', () => {
  const ctx = createEnvironment().createContext();
  ctx.lineWidth = 2;
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 10;

  tracePolygon(ctx, [[-18, 0], [-8, 0], [-8, 20], [-18, 20]]);
  ctx.stroke();
  assert.equal(ctx.__calls.stroke, 1);

  const far = createEnvironment().createContext();
  far.lineWidth = 2;
  far.lineJoin = 'miter';
  far.miterLimit = 10;
  tracePolygon(far, [[-21, 0], [-11, 0], [-11, 20], [-21, 20]]);
  far.stroke();
  assert.equal(far.__calls.stroke, 0);
});

test('stroke margin is padded in user space before transform', () => {
  const ctx = createEnvironment().createContext();
  ctx.__transform = {a: 10, b: 0, c: 0, d: 10, e: 0, f: 0};
  ctx.lineWidth = 20;
  ctx.lineJoin = 'round';

  tracePolygon(ctx, [[-8, 0], [-2, 0], [-2, 20], [-8, 20]]);
  ctx.stroke();

  assert.equal(ctx.__calls.stroke, 1);
});

const SHADOW_EFFECTS = [
  ['shadowOffsetX', 100],
  ['shadowOffsetY', 100],
  ['shadowBlur', 5],
];

for (const [property, value] of SHADOW_EFFECTS) {
  test(`culling keeps paths when ${property} may paint onscreen`, () => {
    const ctx = createEnvironment().createContext();
    ctx[property] = value;
    tracePolygon(ctx, [[-50, 10], [-10, 10], [-10, 30], [-50, 30]]);
    ctx.fill();
    ctx.stroke();

    assert.equal(ctx.__calls.fill, 1);
    assert.equal(ctx.__calls.stroke, 1);
  });
}

test('culling keeps paths when a filter may paint onscreen', () => {
  const ctx = createEnvironment().createContext();
  ctx.filter = 'blur(5px)';
  tracePolygon(ctx, [[400, 0], [410, 0], [410, 20], [400, 20]]);
  ctx.fill();
  ctx.stroke();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.stroke, 1);
});

test('offscreen drawImage with 5 args skips native draw', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};

  ctx.drawImage(image, 400, 10, 20, 20);

  assert.equal(ctx.__calls.drawImage, 0);
});

test('offscreen drawImage with 9 args skips native draw', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};

  ctx.drawImage(image, 0, 0, 10, 10, 400, 10, 20, 20);

  assert.equal(ctx.__calls.drawImage, 0);
});

test('offscreen drawImage with 3 args skips native draw', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};

  ctx.drawImage(image, 400, 10);

  assert.equal(ctx.__calls.drawImage, 0);
});

test('3-arg drawImage uses intrinsic size for bounds', () => {
  const image = {width: 20, height: 20};

  const horizontal = createEnvironment().createContext();
  horizontal.drawImage(image, -10, 10);
  assert.equal(horizontal.__calls.drawImage, 1);

  const vertical = createEnvironment().createContext();
  vertical.drawImage(image, 10, -10);
  assert.equal(vertical.__calls.drawImage, 1);
});

test('drawImage with unknown intrinsic size keeps native draw', () => {
  const ctx = createEnvironment().createContext();

  ctx.drawImage({}, 400, 10);

  assert.equal(ctx.__calls.drawImage, 1);
});

test('partially visible drawImage keeps native draw and arguments', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};

  ctx.drawImage(image, 290, 10, 20, 20);

  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__drawImageArgs.length, 5);
  assert.equal(ctx.__drawImageArgs[0], image);
  assert.deepEqual([...ctx.__drawImageArgs.slice(1)], [290, 10, 20, 20]);
});

test('drawImage bounds handle negative origins and sizes', () => {
  const image = {width: 20, height: 20};

  const left = createEnvironment().createContext();
  left.drawImage(image, -10, 10, 20, 20);
  assert.equal(left.__calls.drawImage, 1);

  const flipped = createEnvironment().createContext();
  flipped.drawImage(image, 310, 10, -20, 20);
  assert.equal(flipped.__calls.drawImage, 1);

  const offscreen = createEnvironment().createContext();
  offscreen.drawImage(image, 390, 10, -20, 20);
  assert.equal(offscreen.__calls.drawImage, 0);
});

test('drawImage with unexpected arity keeps native draw', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};

  ctx.drawImage(image, 400, 10, 20, 20, 0, 0);

  assert.equal(ctx.__calls.drawImage, 1);
});

test('drawImage culling uses the current transform', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};
  ctx.__transform = {a: 2, b: 0, c: 0, d: 2, e: 0, f: 0};

  ctx.drawImage(image, 160, 0, 10, 10);

  assert.equal(ctx.__calls.drawImage, 0);
});

const DRAW_IMAGE_EFFECTS = [
  ['shadowOffsetX', 100],
  ['shadowOffsetY', 100],
  ['shadowBlur', 5],
  ['filter', 'blur(5px)'],
];

for (const [property, value] of DRAW_IMAGE_EFFECTS) {
  test(`drawImage culling stays native with ${property}`, () => {
    const ctx = createEnvironment().createContext();
    const image = {width: 20, height: 20};
    ctx[property] = value;

    ctx.drawImage(image, 400, 10, 20, 20);

    assert.equal(ctx.__calls.drawImage, 1);
  });
}

test('transform cache is reused between draw checks', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  ctx.fill();
  ctx.fill();
  ctx.drawImage({width: 20, height: 20}, 10, 10);

  assert.equal(ctx.__calls.fill, 2);
  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__getTransformCalls, 1);
});

/** @type {!Array<!Array<any>>} */
const TRANSFORM_INVALIDATIONS = [
  ['setTransform', (ctx) => ctx.setTransform(1, 0, 0, 1, 400, 0), true],
  ['transform', (ctx) => ctx.transform(1, 0, 0, 1, 400, 0), true],
  ['translate', (ctx) => ctx.translate(400, 0), true],
  ['scale', (ctx) => ctx.scale(4, 1), true],
  ['rotate', (ctx) => ctx.rotate(Math.PI / 4), false],
];

for (const [name, applyTransform, becomesOffscreen] of
  TRANSFORM_INVALIDATIONS) {
  test(`transform cache invalidates on ${name}`, () => {
    const ctx = createEnvironment().createContext();

    tracePolygon(ctx, [[100, 0], [110, 0], [110, 10], [100, 10]]);
    ctx.fill();
    applyTransform(ctx);
    ctx.fill();

    assert.equal(ctx.__getTransformCalls, 2);
    assert.equal(ctx.__calls.fill, becomesOffscreen ? 1 : 2);
  });
}

test('transform cache invalidates on resetTransform', () => {
  const ctx = createEnvironment().createContext();
  ctx.setTransform(1, 0, 0, 1, 400, 0);

  tracePolygon(ctx, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  ctx.fill();
  ctx.resetTransform();
  ctx.fill();

  assert.equal(ctx.__getTransformCalls, 2);
  assert.equal(ctx.__calls.fill, 1);
});

test('transform cache persists across save and invalidates on restore', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  ctx.fill();
  ctx.save();
  ctx.fill();
  ctx.translate(400, 0);
  ctx.fill();
  ctx.restore();
  ctx.fill();

  assert.equal(ctx.__getTransformCalls, 3);
  assert.equal(ctx.__calls.fill, 3);
});

test('transform cache invalidates on reset', () => {
  const ctx = createEnvironment().createContext();
  ctx.setTransform(1, 0, 0, 1, 400, 0);

  tracePolygon(ctx, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  ctx.fill();
  ctx.reset();
  tracePolygon(ctx, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  ctx.fill();

  assert.equal(ctx.__getTransformCalls, 2);
  assert.equal(ctx.__calls.fill, 1);
});

/** @type {!Array<!Array<any>>} */
const RESIZE_CASES = [
  ['width', [[100, 0], [110, 0], [110, 10], [100, 10]]],
  ['height', [[0, 100], [10, 100], [10, 110], [0, 110]]],
];

for (const [property, points] of RESIZE_CASES) {
  test(`transform cache refreshes when canvas ${property} changes`, () => {
    const ctx = createEnvironment().createContext();

    tracePolygon(ctx, points);
    ctx.fill();
    ctx.canvas[property] = 50;
    ctx.fill();

    assert.equal(ctx.__getTransformCalls, 2);
    assert.equal(ctx.__calls.fill, 1);
  });
}

test('transform caches stay independent across contexts', () => {
  const env = createEnvironment();
  const first = env.createContext();
  const second = env.createContext();
  first.setTransform(1, 0, 0, 1, 400, 0);

  tracePolygon(first, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  tracePolygon(second, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  first.fill();
  second.fill();

  assert.equal(first.__calls.fill, 0);
  assert.equal(second.__calls.fill, 1);
  assert.equal(first.__getTransformCalls, 1);
  assert.equal(second.__getTransformCalls, 1);
});

const DESTRUCTIVE_COMPOSITE_MODES = [
  'copy',
  'source-in',
  'source-out',
  'destination-in',
  'destination-atop',
];

for (const mode of DESTRUCTIVE_COMPOSITE_MODES) {
  test(`culling stays native with ${mode} composite operation`, () => {
    const ctx = createEnvironment().createContext();
    ctx.globalCompositeOperation = mode;

    tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
    ctx.fill();
    ctx.stroke();
    ctx.drawImage({width: 20, height: 20}, 400, 10, 20, 20);

    assert.equal(ctx.__calls.fill, 1);
    assert.equal(ctx.__calls.stroke, 1);
    assert.equal(ctx.__calls.drawImage, 1);
  });
}

test('stroke margin accounts for square caps', () => {
  const roundJoin = createEnvironment().createContext();
  roundJoin.lineWidth = 20;
  roundJoin.lineJoin = 'round';
  roundJoin.lineCap = 'square';

  tracePolygon(roundJoin, [[-22, 20], [-12, 10]], false);
  roundJoin.stroke();
  assert.equal(roundJoin.__calls.stroke, 1);

  const miterJoin = createEnvironment().createContext();
  miterJoin.lineWidth = 20;
  miterJoin.lineJoin = 'miter';
  miterJoin.miterLimit = 1;
  miterJoin.lineCap = 'square';

  tracePolygon(miterJoin, [[-22, 20], [-12, 10]], false);
  miterJoin.stroke();
  assert.equal(miterJoin.__calls.stroke, 1);
});

test('canvas resize clears stale path bounds', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[100, 0], [110, 0], [110, 10], [100, 10]]);
  ctx.fill();
  ctx.canvas.width = 50;
  ctx.fill();
  ctx.fill();

  assert.equal(ctx.__getTransformCalls, 2);
  assert.equal(ctx.__calls.fill, 2);
});

test('visible paths skip effect getters and offscreen checks read once', () => {
  const ctx = createEnvironment().createContext();

  tracePolygon(ctx, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  ctx.__getterCounts.canvas = 0;
  ctx.__getterCounts.filter = 0;
  ctx.fill();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__getterCounts.canvas, 1);
  assert.equal(ctx.__getterCounts.filter, 0);

  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.__getterCounts.canvas = 0;
  ctx.__getterCounts.filter = 0;
  ctx.fill();

  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__getterCounts.canvas, 1);
  assert.equal(ctx.__getterCounts.filter, 1);
});

test('visible drawImage skips effect getters and offscreen reads once', () => {
  const ctx = createEnvironment().createContext();
  const image = {width: 20, height: 20};

  ctx.__getterCounts.canvas = 0;
  ctx.__getterCounts.filter = 0;
  ctx.drawImage(image, 10, 10);

  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__getterCounts.canvas, 1);
  assert.equal(ctx.__getterCounts.filter, 0);

  ctx.__getterCounts.canvas = 0;
  ctx.__getterCounts.filter = 0;
  ctx.drawImage(image, 400, 10);

  assert.equal(ctx.__calls.drawImage, 1);
  assert.equal(ctx.__getterCounts.canvas, 1);
  assert.equal(ctx.__getterCounts.filter, 1);
});

function createBitmapEnvironment() {
  let now = 1000;
  const created = [];
  const closed = [];
  const createImageBitmap = (source) => {
    const bitmap = {
      source,
      width: source.width,
      height: source.height,
      close() {
        closed.push(bitmap);
      },
    };
    created.push(bitmap);
    return Promise.resolve(bitmap);
  };
  const env = createEnvironment({
    createImageBitmap,
    performance: {now: () => now},
  });
  return {
    ...env,
    created,
    closed,
    advance(ms) {
      now += ms;
    },
  };
}

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function primeCachedDrawImage(ctx, source) {
  ctx.drawImage(source, 0, 0);
  ctx.drawImage(source, 0, 0);
  await flushPromises();
  ctx.drawImage(source, 0, 0);
  return ctx.__drawImageArgs[0];
}

function createDeferredBitmapEnvironment() {
  let resolveBitmap;
  const closed = [];
  const env = createEnvironment({
    createImageBitmap: () => new Promise((resolve) => {
      resolveBitmap = resolve;
    }),
    performance: {now: () => 1000},
  });
  return {
    ...env,
    resolve(bitmap) {
      resolveBitmap(bitmap);
    },
    closed,
    createBitmap() {
      const bitmap = {
        close() {
          closed.push(bitmap);
        },
      };
      return bitmap;
    },
  };
}

// The first draw initializes source state, the next 9 create bitmaps, and the
// 11th counts as the 10th creation attempt that enters bypass.
async function driveSourceToBypass(source, sourceCtx, ctx) {
  for (let i = 0; i < 11; i++) {
    ctx.drawImage(source, 0, 0);
    await flushPromises();
    sourceCtx.fillRect(0, 0, 1, 1);
  }
}

test('global config defaults enable both features', () => {
  const env = createEnvironment();
  const config = env.getConfig();

  assert.equal(config.offscreenCulling, true);
  assert.equal(config.drawImageCache, true);
});

test('offscreenCulling config disables and re-enables culling live', () => {
  const env = createEnvironment();
  const config = env.getConfig();
  const ctx = env.createContext();
  const image = {width: 20, height: 20};

  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.fill();
  ctx.drawImage(image, 400, 10, 20, 20);
  assert.equal(ctx.__calls.fill, 0);
  assert.equal(ctx.__calls.drawImage, 0);

  config.offscreenCulling = false;
  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.fill();
  ctx.drawImage(image, 400, 10, 20, 20);
  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.drawImage, 1);

  config.offscreenCulling = true;
  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.fill();
  ctx.drawImage(image, 400, 10, 20, 20);
  assert.equal(ctx.__calls.fill, 1);
  assert.equal(ctx.__calls.drawImage, 1);
});

test('geometry added while culling is off keeps the next fill native', () => {
  const env = createEnvironment();
  const config = env.getConfig();
  const ctx = env.createContext();

  tracePolygon(ctx, [[400, 0], [410, 0], [410, 10], [400, 10]]);
  ctx.fill();
  assert.equal(ctx.__calls.fill, 0);

  config.offscreenCulling = false;
  ctx.lineTo(10, 10);
  config.offscreenCulling = true;
  ctx.fill();
  assert.equal(ctx.__calls.fill, 1);
});

test('drawImage cache uses ImageBitmap from the second canvas call', async () => {
  const env = createBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const ctx = env.createContext();

  ctx.drawImage(source, 10, 10);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 0);

  ctx.drawImage(source, 10, 10);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 1);

  await flushPromises();
  ctx.drawImage(source, 10, 10);
  assert.equal(ctx.__drawImageArgs[0], env.created[0]);
  assert.equal(env.created.length, 1);
});

test('drawImage cache supports OffscreenCanvas sources', async () => {
  const env = createBitmapEnvironment();
  const source = env.createOffscreenCanvas(64, 32);
  const ctx = env.createContext();

  const cachedBitmap = await primeCachedDrawImage(ctx, source);

  assert.equal(cachedBitmap, env.created[0]);
});

test('drawImage cache invalidates when an OffscreenCanvas source changes', async () => {
  const env = createBitmapEnvironment();
  const source = env.createOffscreenCanvas(64, 32);
  const sourceCtx = env.createOffscreenContext(source);
  const ctx = env.createContext();
  const cachedBitmap = await primeCachedDrawImage(ctx, source);
  assert.equal(cachedBitmap, env.created[0]);

  sourceCtx.fillRect(0, 0, 1, 1);
  assert.equal(env.closed.includes(cachedBitmap), true);

  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 2);
});

test('drawImage cache invalidates when the source canvas is drawn on', async () => {
  const env = createBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const sourceCtx = env.createContext(source);
  const ctx = env.createContext();
  const firstBitmap = await primeCachedDrawImage(ctx, source);

  sourceCtx.fillRect(0, 0, 10, 10);
  assert.equal(env.closed.includes(firstBitmap), true);

  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 2);

  await flushPromises();
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], env.created[1]);
});

test('drawImageCache config disables caching live and closes bitmaps', async () => {
  const env = createBitmapEnvironment();
  const config = env.getConfig();
  const source = env.createCanvas(80, 60);
  const ctx = env.createContext();
  const firstBitmap = await primeCachedDrawImage(ctx, source);

  config.drawImageCache = false;
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.closed.includes(firstBitmap), true);
  ctx.drawImage(source, 0, 0);
  assert.equal(env.created.length, 1);

  config.drawImageCache = true;
  ctx.drawImage(source, 0, 0);
  assert.equal(env.created.length, 2);
  await flushPromises();
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], env.created[1]);
});

test('drawImage cache does not create bitmaps when disabled before drawing', () => {
  const env = createBitmapEnvironment();
  env.getConfig().drawImageCache = false;
  const source = env.createCanvas(80, 60);
  const ctx = env.createContext();

  ctx.drawImage(source, 0, 0);
  ctx.drawImage(source, 0, 0);
  ctx.drawImage(source, 0, 0);

  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 0);
});

test('drawImage cache bypasses a high-churn canvas source', async () => {
  const env = createBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const sourceCtx = env.createContext(source);
  const ctx = env.createContext();

  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 9);

  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 9);

  env.advance(5000);
  ctx.drawImage(source, 0, 0);
  assert.equal(env.created.length, 10);
  await flushPromises();
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], env.created[9]);
});

test('drawImage cache escalates bypass cooldown and caps it at 30s', async () => {
  const env = createBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const sourceCtx = env.createContext(source);
  const ctx = env.createContext();

  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 9); // initial 5s bypass

  // 5s cooldown elapsed; the next burst doubles the cooldown to 10s.
  env.advance(5000);
  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 18);

  // Still inside the 10s cooldown after 5s.
  env.advance(5000);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 18);

  // 10s cooldown elapsed; the next burst doubles the cooldown to 20s.
  env.advance(5000);
  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 27);

  // Still inside the 20s cooldown after 10s.
  env.advance(10000);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 27);

  // 20s cooldown elapsed; the next burst is capped at 30s.
  env.advance(10000);
  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 36);

  // Still inside the capped 30s cooldown after 20s.
  env.advance(20000);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 36);

  // 30s cooldown elapsed; creation resumes.
  env.advance(10000);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 37);
});

test('drawImage cache resets bypass cooldown after 60s quiet', async () => {
  const env = createBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const sourceCtx = env.createContext(source);
  const ctx = env.createContext();

  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 9);

  // Exit the first 5s bypass, then stay quiet for more than 60s.
  env.advance(5000 + 60001);
  await driveSourceToBypass(source, sourceCtx, ctx);
  assert.equal(env.created.length, 18);

  // The reset cooldown is 5s, not the previous escalated value.
  env.advance(4000);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 18);

  env.advance(1000);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 19);
});

test('drawImage cache invalidates when the source canvas is resized', async () => {
  const env = createBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const ctx = env.createContext();
  const firstBitmap = await primeCachedDrawImage(ctx, source);

  source.width = 120;
  ctx.drawImage(source, 0, 0);
  assert.equal(env.closed.includes(firstBitmap), true);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(env.created.length, 2);

  await flushPromises();
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], env.created[1]);
});

test('drawImage cache discards bitmaps resolving after source changes', async () => {
  const env = createDeferredBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const sourceCtx = env.createContext(source);
  const ctx = env.createContext();

  ctx.drawImage(source, 0, 0);
  ctx.drawImage(source, 0, 0);
  sourceCtx.fillRect(0, 0, 1, 1);
  const staleBitmap = env.createBitmap();
  env.resolve(staleBitmap);
  await flushPromises();

  assert.equal(env.closed.includes(staleBitmap), true);
});

test('drawImage cache discards bitmaps resolving after cache is disabled', async () => {
  const env = createDeferredBitmapEnvironment();
  const source = env.createCanvas(80, 60);
  const ctx = env.createContext();

  ctx.drawImage(source, 0, 0);
  ctx.drawImage(source, 0, 0);
  env.getConfig().drawImageCache = false;
  const pendingBitmap = env.createBitmap();
  env.resolve(pendingBitmap);
  await flushPromises();

  assert.equal(env.closed.includes(pendingBitmap), true);
});

test('drawImage cache retries after creation throws or rejects', async () => {
  let creationCalls = 0;
  let cachedBitmap;
  const env = createEnvironment({
    createImageBitmap: () => {
      creationCalls++;
      if (creationCalls === 1) {
        throw new Error('synchronous failure');
      }
      if (creationCalls === 2) {
        return Promise.reject(new Error('asynchronous failure'));
      }
      cachedBitmap = {
        close() {},
      };
      return Promise.resolve(cachedBitmap);
    },
    performance: {now: () => 1000},
  });
  const source = env.createCanvas(80, 60);
  const ctx = env.createContext();

  ctx.drawImage(source, 0, 0);
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(creationCalls, 1);

  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(creationCalls, 2);

  await flushPromises();
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], source);
  assert.equal(creationCalls, 3);

  await flushPromises();
  ctx.drawImage(source, 0, 0);
  assert.equal(ctx.__drawImageArgs[0], cachedBitmap);
});
