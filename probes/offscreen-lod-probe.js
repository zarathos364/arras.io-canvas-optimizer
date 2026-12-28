(() => {
  if (window.offscreenLodProbe &&
      typeof window.offscreenLodProbe.stop === 'function') {
    try { window.offscreenLodProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const PATH_METHODS = [
    'beginPath', 'arc', 'moveTo', 'lineTo', 'rect', 'roundRect',
    'ellipse', 'arcTo', 'quadraticCurveTo', 'bezierCurveTo', 'closePath',
  ];
  const CATEGORIES = [
    'alphaZero', 'offscreen', 'tiny_<=2', 'tiny_<=4', 'tiny_<=8',
    'tiny_<=16', 'normal', 'empty', 'unknown',
  ];

  const originals = {};
  const states = new WeakMap();
  let active = false;
  let timer = null;
  let stats = null;
  let startedAt = 0;
  let lastReport = null;

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function blankKindStats() {
    const categories = {};
    for (const name of CATEGORIES) {
      categories[name] = {calls: 0, timeMs: 0};
    }
    return {total: 0, totalMs: 0, categories};
  }

  function blankStats() {
    return {fill: blankKindStats(), stroke: blankKindStats()};
  }

  function createPath() {
    return {
      hasBounds: false,
      unknown: false,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
    };
  }

  function resetPath(path) {
    path.hasBounds = false;
    path.unknown = false;
    path.minX = 0;
    path.minY = 0;
    path.maxX = 0;
    path.maxY = 0;
  }

  function includeRect(path, x0, y0, x1, y1) {
    if (!Number.isFinite(x0) || !Number.isFinite(y0) ||
        !Number.isFinite(x1) || !Number.isFinite(y1)) {
      path.unknown = true;
      return;
    }
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    if (!path.hasBounds) {
      path.hasBounds = true;
      path.minX = minX;
      path.minY = minY;
      path.maxX = maxX;
      path.maxY = maxY;
      return;
    }
    path.minX = Math.min(path.minX, minX);
    path.minY = Math.min(path.minY, minY);
    path.maxX = Math.max(path.maxX, maxX);
    path.maxY = Math.max(path.maxY, maxY);
  }

  function getPath(ctx) {
    let state = states.get(ctx);
    if (!state) {
      state = {path: createPath()};
      states.set(ctx, state);
    }
    return state.path;
  }

  function classify(ctx, kind) {
    const path = getPath(ctx);
    if (path.unknown) return 'unknown';
    if (!path.hasBounds) return 'empty';
    if (ctx.globalAlpha === 0) return 'alphaZero';

    const matrix = typeof ctx.getTransform === 'function' ?
      ctx.getTransform() :
      {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};
    const xs = [path.minX, path.maxX];
    const ys = [path.minY, path.maxY];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const x of xs) {
      for (const y of ys) {
        const tx = matrix.a * x + matrix.c * y + matrix.e;
        const ty = matrix.b * x + matrix.d * y + matrix.f;
        minX = Math.min(minX, tx);
        maxX = Math.max(maxX, tx);
        minY = Math.min(minY, ty);
        maxY = Math.max(maxY, ty);
      }
    }

    let margin = 0;
    if (kind === 'stroke') {
      const scale = Math.max(
          Math.hypot(matrix.a, matrix.b),
          Math.hypot(matrix.c, matrix.d));
      margin = (Number(ctx.lineWidth) || 0) * scale / 2;
    }

    const canvas = ctx.canvas;
    if (maxX + margin < 0 || maxY + margin < 0 ||
        minX - margin > canvas.width || minY - margin > canvas.height) {
      return 'offscreen';
    }

    const maxDim = Math.max(maxX - minX, maxY - minY);
    if (maxDim <= 2) return 'tiny_<=2';
    if (maxDim <= 4) return 'tiny_<=4';
    if (maxDim <= 8) return 'tiny_<=8';
    if (maxDim <= 16) return 'tiny_<=16';
    return 'normal';
  }

  function updatePath(path, name, args) {
    if (name === 'moveTo' || name === 'lineTo') {
      includeRect(path, args[0], args[1], args[0], args[1]);
    } else if (name === 'arc') {
      const x = Number(args[0]);
      const y = Number(args[1]);
      const radius = Math.abs(Number(args[2]));
      includeRect(path, x - radius, y - radius, x + radius, y + radius);
    } else if (name === 'rect') {
      includeRect(
          path, args[0], args[1], args[0] + args[2], args[1] + args[3]);
    } else if (name === 'closePath' || name === 'beginPath') {
      return;
    } else {
      path.unknown = true;
    }
  }

  function makePathHook(name) {
    return function() {
      if (active) {
        const path = getPath(this);
        if (name === 'beginPath') {
          resetPath(path);
        } else {
          updatePath(path, name, arguments);
        }
      }
      return originals[name].apply(this, arguments);
    };
  }

  function makeTerminalHook(kind) {
    return function() {
      if (!active) return originals[kind].apply(this, arguments);
      const category = classify(this, kind);
      const bucket = stats[kind].categories[category];
      const t0 = performance.now();
      try {
        return originals[kind].apply(this, arguments);
      } finally {
        const elapsed = performance.now() - t0;
        stats[kind].total++;
        stats[kind].totalMs += elapsed;
        bucket.calls++;
        bucket.timeMs += elapsed;
      }
    };
  }

  function resetHook() {
    if (active) resetPath(getPath(this));
    const result = originals.reset.apply(this, arguments);
    if (active) resetPath(getPath(this));
    return result;
  }

  function installHooks() {
    for (const name of PATH_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makePathHook(name);
    }
    for (const kind of ['fill', 'stroke']) {
      originals[kind] = proto[kind];
      proto[kind] = makeTerminalHook(kind);
    }
    if (typeof proto.reset === 'function') {
      originals.reset = proto.reset;
      proto.reset = resetHook;
    }
  }

  function restoreHooks() {
    for (const name of Object.keys(originals)) proto[name] = originals[name];
  }

  function summarize(current, durationMs) {
    function report(kind) {
      const bucket = current[kind];
      const categories = CATEGORIES.map((name) => {
        const entry = bucket.categories[name];
        return {
          name,
          calls: entry.calls,
          callsPct: bucket.total > 0 ?
            round2((entry.calls / bucket.total) * 100) : 0,
          timeMs: round2(entry.timeMs),
          timePct: bucket.totalMs > 0 ?
            round2((entry.timeMs / bucket.totalMs) * 100) : 0,
        };
      }).filter((entry) => entry.calls > 0);
      return {
        total: bucket.total,
        totalMs: round2(bucket.totalMs),
        categories,
      };
    }
    return {
      probe: 'offscreen-lod-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      fill: report('fill'),
      stroke: report('stroke'),
    };
  }

  const api = {
    start(ms = 30000) {
      if (active) api.stop(true);
      stats = blankStats();
      states = new WeakMap();
      startedAt = performance.now();
      active = true;
      installHooks();
      if (timer) clearTimeout(timer);
      timer = ms > 0 ? setTimeout(() => api.stop(), ms) : null;
      console.log(`offscreenLodProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('offscreenLodProbe: not running.');
        return lastReport;
      }
      const end = performance.now();
      active = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      restoreHooks();
      const report = summarize(stats, end - startedAt);
      lastReport = report;
      if (!silent) {
        const json = JSON.stringify(report);
        window.__offscreenLodReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__offscreenLodReport).');
          }
        }
      }
      return report;
    },
  };

  window.offscreenLodProbe = api;
  api.start(30000);
})();
