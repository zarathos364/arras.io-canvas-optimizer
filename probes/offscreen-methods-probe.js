(() => {
  if (window.offscreenMethodsProbe &&
      typeof window.offscreenMethodsProbe.stop === 'function') {
    try { window.offscreenMethodsProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const METHODS = [
    'fillRect', 'strokeRect', 'clearRect', 'drawImage',
    'fillText', 'strokeText',
  ];
  const CATEGORIES = ['offscreen', 'alphaZero', 'normal', 'unknown'];
  const ARG_KEYS = [
    'fillRule', 'fillPath2D', 'strokePath2D', 'arcTo',
  ];
  const DEFAULT_DURATION_MS = 120000;

  const originals = {};
  let active = false;
  let timer = null;
  let stats = null;
  let startedAt = 0;
  let lastReport = null;

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function blankMethodStats() {
    const categories = {};
    for (const name of CATEGORIES) {
      categories[name] = {calls: 0, timeMs: 0};
    }
    return {total: 0, totalMs: 0, categories};
  }

  function blankStats() {
    const methods = {};
    for (const name of METHODS) methods[name] = blankMethodStats();
    const argCalls = {};
    for (const name of ARG_KEYS) argCalls[name] = {calls: 0, timeMs: 0};
    return {methods, argCalls};
  }

  function hasShadowOrFilter(ctx) {
    return ctx.shadowBlur !== 0 || ctx.shadowOffsetX !== 0 ||
      ctx.shadowOffsetY !== 0 ||
      (typeof ctx.filter === 'string' && ctx.filter !== 'none');
  }

  function strokeMargin(ctx) {
    const halfWidth = Math.abs(Number(ctx.lineWidth) || 0) / 2;
    if (ctx.lineJoin !== 'miter') {
      return halfWidth;
    }
    return halfWidth * Math.max(1, Number(ctx.miterLimit) || 1);
  }

  function rectOffscreen(ctx, x, y, width, height, margin) {
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      return null;
    }
    const matrix = ctx.getTransform();
    const a = matrix.a;
    const b = matrix.b;
    const c = matrix.c;
    const d = matrix.d;
    const e = matrix.e;
    const f = matrix.f;
    const minX = Math.min(x, x + width) - margin;
    const minY = Math.min(y, y + height) - margin;
    const maxX = Math.max(x, x + width) + margin;
    const maxY = Math.max(y, y + height) + margin;

    const x0 = a * minX + c * minY + e;
    const x1 = a * maxX + c * minY + e;
    const x2 = a * minX + c * maxY + e;
    const x3 = a * maxX + c * maxY + e;
    if (Math.max(x0, x1, x2, x3) < 0 ||
        Math.min(x0, x1, x2, x3) > ctx.canvas.width) {
      return true;
    }

    const y0 = b * minX + d * minY + f;
    const y1 = b * maxX + d * minY + f;
    const y2 = b * minX + d * maxY + f;
    const y3 = b * maxX + d * maxY + f;
    return Math.max(y0, y1, y2, y3) < 0 ||
      Math.min(y0, y1, y2, y3) > ctx.canvas.height;
  }

  function classifyRect(ctx, x, y, width, height, margin, isClear) {
    const offscreen = rectOffscreen(ctx, x, y, width, height, margin);
    if (offscreen === null) return 'unknown';
    if (!isClear && ctx.globalAlpha === 0) return 'alphaZero';
    if (!offscreen) return 'normal';
    if (!isClear && hasShadowOrFilter(ctx)) return 'normal';
    return 'offscreen';
  }

  function drawImageRect(args) {
    if (args.length === 9) {
      return {
        x: Number(args[5]),
        y: Number(args[6]),
        width: Number(args[7]),
        height: Number(args[8]),
      };
    }
    if (args.length === 5) {
      return {
        x: Number(args[1]),
        y: Number(args[2]),
        width: Number(args[3]),
        height: Number(args[4]),
      };
    }
    if (args.length !== 3) return null;
    const image = args[0];
    const width = image &&
      (image.naturalWidth || image.videoWidth || image.width);
    const height = image &&
      (image.naturalHeight || image.videoHeight || image.height);
    return {
      x: Number(args[1]),
      y: Number(args[2]),
      width: Number(width),
      height: Number(height),
    };
  }

  function textRect(ctx, text, x, y) {
    const metrics = ctx.measureText(String(text));
    const width = Number(metrics.width);
    if (!Number.isFinite(width)) return null;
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
      if (!(fontSize > 0)) return null;
      ascent = fontSize * 1.5;
      descent = fontSize * 1.5;
    }
    const reachX = Math.max(width, fontSize);
    const reachY = Math.max(ascent + descent, fontSize) * 2;
    return {
      x: Number(x),
      y: Number(y),
      width: reachX * 2,
      height: reachY * 2,
      left: Number(x) - reachX,
      top: Number(y) - reachY,
    };
  }

  function classifyText(ctx, isStroke, args) {
    const x = Number(args[1]);
    const y = Number(args[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 'unknown';
    let bounds;
    try {
      bounds = textRect(ctx, args[0], x, y);
    } catch (error) {
      return 'unknown';
    }
    if (!bounds) return 'unknown';
    const margin = isStroke ? strokeMargin(ctx) : 0;
    return classifyRect(
        ctx, bounds.left, bounds.top, bounds.width, bounds.height,
        margin, false);
  }

  function classifyMethod(ctx, name, args) {
    if (name === 'fillRect' || name === 'strokeRect' || name === 'clearRect') {
      const margin = name === 'strokeRect' ? strokeMargin(ctx) : 0;
      return classifyRect(
          ctx, Number(args[0]), Number(args[1]),
          Number(args[2]), Number(args[3]), margin, name === 'clearRect');
    }
    if (name === 'drawImage') {
      const rect = drawImageRect(args);
      if (!rect) return 'unknown';
      return classifyRect(
          ctx, rect.x, rect.y, rect.width, rect.height, 0, false);
    }
    if (name === 'fillText' || name === 'strokeText') {
      return classifyText(ctx, name === 'strokeText', args);
    }
    return 'unknown';
  }

  function makeMethodHook(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      const category = classifyMethod(this, name, arguments);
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

  function recordArgCall(entry, original, ctx, args) {
    if (!active) return Reflect.apply(original, ctx, args);
    const t0 = performance.now();
    try {
      return Reflect.apply(original, ctx, args);
    } finally {
      const elapsed = performance.now() - t0;
      entry.calls++;
      entry.timeMs += elapsed;
    }
  }

  function makeFillHook() {
    return function(arg0) {
      if (!active || arguments.length === 0) {
        if (arguments.length === 0) return originals.fill.call(this);
        return Reflect.apply(originals.fill, this, arguments);
      }
      const entry = typeof arg0 === 'string' ?
        stats.argCalls.fillRule : stats.argCalls.fillPath2D;
      return recordArgCall(entry, originals.fill, this, arguments);
    };
  }

  function makeStrokeHook() {
    return function() {
      if (!active || arguments.length === 0) {
        if (arguments.length === 0) return originals.stroke.call(this);
        return Reflect.apply(originals.stroke, this, arguments);
      }
      return recordArgCall(
          stats.argCalls.strokePath2D, originals.stroke, this, arguments);
    };
  }

  function makeArcToHook() {
    return function() {
      if (!active) return Reflect.apply(originals.arcTo, this, arguments);
      return recordArgCall(
          stats.argCalls.arcTo, originals.arcTo, this, arguments);
    };
  }

  function installHooks() {
    for (const name of METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makeMethodHook(name);
    }
    for (const name of ['fill', 'stroke', 'arcTo']) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
    }
    proto.fill = makeFillHook();
    proto.stroke = makeStrokeHook();
    if (originals.arcTo) proto.arcTo = makeArcToHook();
  }

  function restoreHooks() {
    for (const name of Object.keys(originals)) proto[name] = originals[name];
  }

  function summarize(current, durationMs) {
    const methods = {};
    for (const name of METHODS) {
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
      methods[name] = {
        total: bucket.total,
        totalMs: round2(bucket.totalMs),
        categories,
      };
    }
    const argCalls = {};
    for (const name of ARG_KEYS) {
      argCalls[name] = {
        calls: current.argCalls[name].calls,
        timeMs: round2(current.argCalls[name].timeMs),
      };
    }
    return {
      probe: 'offscreen-methods-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      methods,
      argCalls,
    };
  }

  const api = {
    start(ms = DEFAULT_DURATION_MS) {
      if (active) api.stop(true);
      stats = blankStats();
      startedAt = performance.now();
      active = true;
      installHooks();
      if (timer) clearTimeout(timer);
      timer = ms > 0 ? setTimeout(() => api.stop(), ms) : null;
      console.log(`offscreenMethodsProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('offscreenMethodsProbe: not running.');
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
        window.__offscreenMethodsProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__offscreenMethodsProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.offscreenMethodsProbe = api;
  api.start(DEFAULT_DURATION_MS);
})();
