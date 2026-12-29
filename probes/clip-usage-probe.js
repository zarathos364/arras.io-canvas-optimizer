(() => {
  if (window.clipUsageProbe &&
      typeof window.clipUsageProbe.stop === 'function') {
    try { window.clipUsageProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const PATH_METHODS = [
    'beginPath', 'moveTo', 'lineTo', 'closePath', 'rect', 'roundRect',
    'arc', 'ellipse', 'arcTo', 'quadraticCurveTo', 'bezierCurveTo',
  ];
  const DRAW_METHODS = [
    'fill', 'stroke', 'drawImage',
    'fillRect', 'strokeRect', 'fillText', 'strokeText',
  ];
  const CATEGORIES = [
    'outsideClip', 'insideClip', 'unclipped', 'outsideCanvas',
    'unknownClip', 'unknownBounds',
  ];
  const DEFAULT_DURATION_MS = 120000;
  const UNKNOWN_CLIP = {unknown: true};

  const originals = {};
  let states = new WeakMap();
  let active = false;
  let timer = null;
  let stats = null;
  let startedAt = 0;
  let lastReport = null;

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function createPath() {
    return {
      boundsKind: 'empty',
      hasCurrentPoint: false,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
    };
  }

  function createState() {
    return {path: createPath(), clip: null, savedClips: []};
  }

  function resetPath(path) {
    path.boundsKind = 'empty';
    path.hasCurrentPoint = false;
    path.minX = 0;
    path.minY = 0;
    path.maxX = 0;
    path.maxY = 0;
  }

  function getState(ctx) {
    let state = states.get(ctx);
    if (!state) {
      state = createState();
      states.set(ctx, state);
    }
    return state;
  }

  function addBounds(path, minX, minY, maxX, maxY) {
    if (path.boundsKind === 'unknown') return;
    if (!Number.isFinite(minX) || !Number.isFinite(minY) ||
        !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      path.boundsKind = 'unknown';
      return;
    }
    if (path.boundsKind === 'empty') {
      path.boundsKind = 'known';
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

  function addPoint(path, x, y) {
    addBounds(path, x, y, x, y);
  }

  function addRect(path, x, y, width, height) {
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      path.boundsKind = 'unknown';
      return;
    }
    addBounds(
        path,
        Math.min(x, x + width),
        Math.min(y, y + height),
        Math.max(x, x + width),
        Math.max(y, y + height));
  }

  function updatePath(state, name, args) {
    const path = state.path;
    if (name === 'beginPath') {
      resetPath(path);
      return;
    }
    if (name === 'closePath') return;
    if (name === 'moveTo') {
      path.hasCurrentPoint = true;
      addPoint(path, Number(args[0]), Number(args[1]));
      return;
    }
    if (name === 'lineTo') {
      if (!path.hasCurrentPoint) {
        path.boundsKind = 'unknown';
        return;
      }
      addPoint(path, Number(args[0]), Number(args[1]));
      return;
    }
    if (name === 'rect' || name === 'roundRect') {
      addRect(path, Number(args[0]), Number(args[1]),
          Number(args[2]), Number(args[3]));
      path.hasCurrentPoint = true;
      return;
    }
    if (name === 'arc') {
      const x = Number(args[0]);
      const y = Number(args[1]);
      const radius = Math.abs(Number(args[2]));
      if (Number.isFinite(x) && Number.isFinite(y) &&
          Number.isFinite(radius)) {
        addBounds(path, x - radius, y - radius, x + radius, y + radius);
      } else {
        path.boundsKind = 'unknown';
      }
      path.hasCurrentPoint = true;
      return;
    }
    if (name === 'ellipse') {
      const x = Number(args[0]);
      const y = Number(args[1]);
      const radiusX = Math.abs(Number(args[2]));
      const radiusY = Math.abs(Number(args[3]));
      if (Number.isFinite(x) && Number.isFinite(y) &&
          Number.isFinite(radiusX) && Number.isFinite(radiusY)) {
        const extent = Math.max(radiusX, radiusY);
        addBounds(path, x - extent, y - extent, x + extent, y + extent);
      } else {
        path.boundsKind = 'unknown';
      }
      path.hasCurrentPoint = true;
      return;
    }
    if (name === 'quadraticCurveTo' || name === 'bezierCurveTo') {
      if (!path.hasCurrentPoint) {
        path.boundsKind = 'unknown';
        path.hasCurrentPoint = true;
        return;
      }
      if (name === 'quadraticCurveTo') {
        addPoint(path, Number(args[0]), Number(args[1]));
        addPoint(path, Number(args[2]), Number(args[3]));
      } else {
        addPoint(path, Number(args[0]), Number(args[1]));
        addPoint(path, Number(args[2]), Number(args[3]));
        addPoint(path, Number(args[4]), Number(args[5]));
      }
      path.hasCurrentPoint = true;
      return;
    }
    path.boundsKind = 'unknown';
    path.hasCurrentPoint = true;
  }

  function transformBounds(ctx, minX, minY, maxX, maxY, margin) {
    const matrix = ctx.getTransform();
    const a = matrix.a;
    const b = matrix.b;
    const c = matrix.c;
    const d = matrix.d;
    const e = matrix.e;
    const f = matrix.f;
    const left = minX - margin;
    const top = minY - margin;
    const right = maxX + margin;
    const bottom = maxY + margin;
    const x0 = a * left + c * top + e;
    const x1 = a * right + c * top + e;
    const x2 = a * left + c * bottom + e;
    const x3 = a * right + c * bottom + e;
    const y0 = b * left + d * top + f;
    const y1 = b * right + d * top + f;
    const y2 = b * left + d * bottom + f;
    const y3 = b * right + d * bottom + f;
    return {
      minX: Math.min(x0, x1, x2, x3),
      minY: Math.min(y0, y1, y2, y3),
      maxX: Math.max(x0, x1, x2, x3),
      maxY: Math.max(y0, y1, y2, y3),
    };
  }

  function intersectRects(first, second) {
    return {
      minX: Math.max(first.minX, second.minX),
      minY: Math.max(first.minY, second.minY),
      maxX: Math.min(first.maxX, second.maxX),
      maxY: Math.min(first.maxY, second.maxY),
    };
  }

  function classifyScreenBounds(ctx, clip, screen) {
    const canvas = ctx.canvas;
    if (screen.maxX < 0 || screen.maxY < 0 ||
        screen.minX > canvas.width || screen.minY > canvas.height) {
      return 'outsideCanvas';
    }
    if (clip === null) return 'unclipped';
    if (clip === UNKNOWN_CLIP) return 'unknownClip';
    if (screen.maxX < clip.minX || screen.maxY < clip.minY ||
        screen.minX > clip.maxX || screen.minY > clip.maxY) {
      return 'outsideClip';
    }
    return 'insideClip';
  }

  function classifyBounds(ctx, state, minX, minY, maxX, maxY, margin) {
    if (!Number.isFinite(minX) || !Number.isFinite(minY) ||
        !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      return 'unknownBounds';
    }
    return classifyScreenBounds(
        ctx, state.clip, transformBounds(ctx, minX, minY, maxX, maxY, margin));
  }

  function strokeMargin(ctx) {
    const halfWidth = Math.abs(Number(ctx.lineWidth) || 0) / 2;
    if (ctx.lineJoin !== 'miter') return halfWidth;
    return halfWidth * Math.max(1, Number(ctx.miterLimit) || 1);
  }

  function classifyPathDraw(ctx, state, isStroke) {
    const path = state.path;
    if (path.boundsKind !== 'known') return 'unknownBounds';
    return classifyBounds(
        ctx, state, path.minX, path.minY, path.maxX, path.maxY,
        isStroke ? strokeMargin(ctx) : 0);
  }

  function classifyRectDraw(ctx, state, args, margin) {
    const x = Number(args[0]);
    const y = Number(args[1]);
    const width = Number(args[2]);
    const height = Number(args[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      return 'unknownBounds';
    }
    return classifyBounds(
        ctx, state,
        Math.min(x, x + width),
        Math.min(y, y + height),
        Math.max(x, x + width),
        Math.max(y, y + height),
        margin);
  }

  function classifyTextDraw(ctx, state, isStroke, args) {
    const x = Number(args[1]);
    const y = Number(args[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 'unknownBounds';
    let metrics;
    try {
      metrics = ctx.measureText(String(args[0]));
    } catch (error) {
      return 'unknownBounds';
    }
    const width = Number(metrics.width);
    if (!Number.isFinite(width)) return 'unknownBounds';
    const fontMatch = /(\d+(?:\.\d+)?)px/.exec(String(ctx.font || ''));
    const fontSize = fontMatch ? Number(fontMatch[1]) : 0;
    let ascent = Number(metrics.actualBoundingBoxAscent);
    let descent = Number(metrics.actualBoundingBoxDescent);
    if (!Number.isFinite(ascent) || ascent < 0) {
      ascent = Number(metrics.fontBoundingBoxAscent);
    }
    if (!Number.isFinite(descent) || descent < 0) {
      descent = Number(metrics.fontBoundingBoxDescent);
    }
    if (!Number.isFinite(ascent) || ascent < 0 ||
        !Number.isFinite(descent) || descent < 0) {
      if (!(fontSize > 0)) return 'unknownBounds';
      ascent = fontSize * 1.5;
      descent = fontSize * 1.5;
    }
    const reachX = Math.max(width, fontSize);
    const reachY = Math.max(ascent + descent, fontSize) * 2;
    return classifyBounds(
        ctx, state, x - reachX, y - reachY, x + reachX, y + reachY,
        isStroke ? strokeMargin(ctx) : 0);
  }

  function classifyDrawImage(ctx, state, args) {
    const count = args.length;
    let x;
    let y;
    let width;
    let height;
    if (count === 9) {
      x = Number(args[5]);
      y = Number(args[6]);
      width = Number(args[7]);
      height = Number(args[8]);
    } else if (count === 5) {
      x = Number(args[1]);
      y = Number(args[2]);
      width = Number(args[3]);
      height = Number(args[4]);
    } else if (count === 3) {
      const image = args[0];
      const imageWidth = image &&
        (image.naturalWidth || image.videoWidth || image.width);
      const imageHeight = image &&
        (image.naturalHeight || image.videoHeight || image.height);
      x = Number(args[1]);
      y = Number(args[2]);
      width = Number(imageWidth);
      height = Number(imageHeight);
      if (!(width > 0) || !(height > 0)) return 'unknownBounds';
    } else {
      return 'unknownBounds';
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      return 'unknownBounds';
    }
    return classifyBounds(
        ctx, state,
        Math.min(x, x + width),
        Math.min(y, y + height),
        Math.max(x, x + width),
        Math.max(y, y + height),
        0);
  }

  function blankDrawStats() {
    const categories = {};
    for (const name of CATEGORIES) {
      categories[name] = {calls: 0, timeMs: 0};
    }
    return {total: 0, totalMs: 0, categories};
  }

  function blankStats() {
    const methods = {};
    for (const name of DRAW_METHODS) methods[name] = blankDrawStats();
    return {
      clip: {
        calls: 0,
        totalMs: 0,
        knownBoundsCalls: 0,
        unknownBoundsCalls: 0,
      },
      methods,
    };
  }

  function makePathHook(name) {
    return function() {
      if (active) updatePath(getState(this), name, arguments);
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function classifyDraw(ctx, state, name, args) {
    if (name === 'fill' || name === 'stroke') {
      return classifyPathDraw(ctx, state, name === 'stroke');
    }
    if (name === 'drawImage') return classifyDrawImage(ctx, state, args);
    if (name === 'fillRect') return classifyRectDraw(ctx, state, args, 0);
    if (name === 'strokeRect') {
      return classifyRectDraw(ctx, state, args, strokeMargin(ctx));
    }
    return classifyTextDraw(ctx, state, name === 'strokeText', args);
  }

  function makeDrawHook(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      const state = getState(this);
      const category = classifyDraw(this, state, name, arguments);
      const bucket = stats.methods[name];
      const t0 = performance.now();
      try {
        return Reflect.apply(originals[name], this, arguments);
      } finally {
        const elapsed = performance.now() - t0;
        bucket.total++;
        bucket.totalMs += elapsed;
        const entry = bucket.categories[category];
        entry.calls++;
        entry.timeMs += elapsed;
      }
    };
  }

  function applyClipState(ctx, args) {
    const state = getState(ctx);
    let pathKnown = state.path.boundsKind === 'known';
    if (args.length > 0 && typeof args[0] !== 'string') {
      pathKnown = false;
    }
    if (pathKnown) {
      const rect = transformBounds(
          ctx, state.path.minX, state.path.minY,
          state.path.maxX, state.path.maxY, 0);
      if (state.clip === null) {
        state.clip = rect;
      } else if (state.clip !== UNKNOWN_CLIP) {
        state.clip = intersectRects(state.clip, rect);
      }
    } else if (state.clip === null) {
      state.clip = UNKNOWN_CLIP;
    }
    return pathKnown;
  }

  function clipHook() {
    if (!active) return Reflect.apply(originals.clip, this, arguments);
    const pathKnown = getState(this).path.boundsKind === 'known' &&
      !(arguments.length > 0 && typeof arguments[0] !== 'string');
    const t0 = performance.now();
    let result;
    try {
      result = Reflect.apply(originals.clip, this, arguments);
    } finally {
      stats.clip.calls++;
      stats.clip.totalMs += performance.now() - t0;
      if (pathKnown) {
        stats.clip.knownBoundsCalls++;
      } else {
        stats.clip.unknownBoundsCalls++;
      }
    }
    applyClipState(this, arguments);
    return result;
  }

  function saveHook() {
    if (active) {
      const state = getState(this);
      state.savedClips.push(state.clip);
    }
    return originals.save.apply(this, arguments);
  }

  function restoreHook() {
    const result = originals.restore.apply(this, arguments);
    if (active) {
      const state = getState(this);
      if (state.savedClips.length > 0) {
        state.clip = state.savedClips.pop();
      }
    }
    return result;
  }

  function resetHook() {
    const result = originals.reset.apply(this, arguments);
    if (active) {
      const state = getState(this);
      resetPath(state.path);
      state.clip = null;
      state.savedClips.length = 0;
    }
    return result;
  }

  function installHooks() {
    for (const name of PATH_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makePathHook(name);
    }
    for (const name of DRAW_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makeDrawHook(name);
    }
    for (const name of ['clip', 'save', 'restore']) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
    }
    proto.clip = clipHook;
    proto.save = saveHook;
    proto.restore = restoreHook;
    if (typeof proto.reset === 'function') {
      originals.reset = proto.reset;
      proto.reset = resetHook;
    }
  }

  function restoreHooks() {
    for (const name of Object.keys(originals)) proto[name] = originals[name];
  }

  function summarize(current, durationMs) {
    const durationSeconds = durationMs / 1000;
    const methods = {};
    for (const name of DRAW_METHODS) {
      const bucket = current.methods[name];
      const categories = CATEGORIES.map((category) => {
        const entry = bucket.categories[category];
        return {
          name: category,
          calls: entry.calls,
          callsPct: bucket.total > 0 ?
            round2((entry.calls / bucket.total) * 100) : 0,
          timeMs: round2(entry.timeMs),
          timePct: bucket.totalMs > 0 ?
            round2((entry.timeMs / bucket.totalMs) * 100) : 0,
        };
      }).filter((entry) => entry.calls > 0);
      const outsideClip = bucket.categories.outsideClip;
      methods[name] = {
        total: bucket.total,
        totalMs: round2(bucket.totalMs),
        outsideClipCalls: outsideClip.calls,
        outsideClipPct: bucket.total > 0 ?
          round2((outsideClip.calls / bucket.total) * 100) : 0,
        outsideClipTimeMs: round2(outsideClip.timeMs),
        outsideClipTimePct: bucket.totalMs > 0 ?
          round2((outsideClip.timeMs / bucket.totalMs) * 100) : 0,
        categories,
      };
    }
    return {
      probe: 'clip-usage-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      clip: {
        calls: current.clip.calls,
        callsPerSecond: durationSeconds > 0 ?
          round2(current.clip.calls / durationSeconds) : 0,
        totalMs: round2(current.clip.totalMs),
        knownBoundsCalls: current.clip.knownBoundsCalls,
        unknownBoundsCalls: current.clip.unknownBoundsCalls,
      },
      methods,
    };
  }

  const api = {
    start(ms = DEFAULT_DURATION_MS) {
      if (active) api.stop(true);
      stats = blankStats();
      states = new WeakMap();
      startedAt = performance.now();
      active = true;
      installHooks();
      if (timer) clearTimeout(timer);
      timer = ms > 0 ? setTimeout(() => api.stop(), ms) : null;
      console.log(`clipUsageProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('clipUsageProbe: not running.');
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
        window.__clipUsageProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__clipUsageProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.clipUsageProbe = api;
  api.start(DEFAULT_DURATION_MS);
})();
