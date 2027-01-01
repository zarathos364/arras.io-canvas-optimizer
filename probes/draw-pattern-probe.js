(() => {
  if (window.drawPatternProbe &&
      typeof window.drawPatternProbe.stop === 'function') {
    try { window.drawPatternProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const TERMINAL_METHODS = [
    'drawImage', 'fillRect', 'strokeRect', 'clearRect',
    'fillText', 'strokeText',
  ];
  const STATE_METHODS = [
    'save', 'restore', 'clip', 'setLineDash', 'reset',
    'setTransform', 'resetTransform', 'transform', 'translate', 'scale',
    'rotate',
  ];
  const RUN_BUCKETS = [
    [1, '1'], [3, '2-3'], [7, '4-7'], [15, '8-15'], [31, '16-31'],
    [Infinity, '32+'],
  ];
  const DEFAULT_DURATION_MS = 60000;

  const originals = {};
  const states = new Set();
  let contextStates = new WeakMap();
  let active = false;
  let timer = null;
  let startedAt = 0;
  let stats = null;
  let lastReport = null;

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function createRunBucket() {
    return {
      eligibleCalls: 0,
      eligibleRuns: 0,
      totalLength: 0,
      maxRun: 0,
      histogram: {
        '1': 0, '2-3': 0, '4-7': 0, '8-15': 0, '16-31': 0, '32+': 0,
      },
    };
  }

  function blankStats() {
    return {
      draws: {
        fill: 0, stroke: 0, drawImage: 0, fillRect: 0, strokeRect: 0,
        clearRect: 0, fillText: 0, strokeText: 0,
      },
      drawImageSources: {},
      fillStyleTypes: {},
      strokeStyleTypes: {},
      uniqueFillStyles: new Set(),
      uniqueStrokeStyles: new Set(),
      alphaLt1: {fill: 0, stroke: 0, drawImage: 0},
      runs: {
        fill: createRunBucket(),
        stroke: createRunBucket(),
      },
    };
  }

  function createContextState() {
    return {
      version: 0,
      currentOp: null,
      currentSignature: null,
      currentRun: 0,
    };
  }

  function getContextState(ctx) {
    let state = contextStates.get(ctx);
    if (!state) {
      state = createContextState();
      contextStates.set(ctx, state);
      states.add(state);
    }
    return state;
  }

  function bucketFor(length) {
    for (const [max, label] of RUN_BUCKETS) {
      if (length <= max) return label;
    }
    return '32+';
  }

  function finalizeRun(state) {
    if (state.currentRun === 0 || !stats) return;
    const bucket = stats.runs[state.currentOp];
    if (bucket) {
      bucket.eligibleRuns++;
      bucket.totalLength += state.currentRun;
      bucket.maxRun = Math.max(bucket.maxRun, state.currentRun);
      bucket.histogram[bucketFor(state.currentRun)]++;
    }
    state.currentOp = null;
    state.currentSignature = null;
    state.currentRun = 0;
  }

  function parseAlpha(style) {
    if (typeof style !== 'string') return null;
    const value = style.trim().toLowerCase();
    if (value === 'transparent') return 0;
    if (value.startsWith('#')) {
      const hex = value.slice(1);
      if (hex.length === 3 || hex.length === 6) return 1;
      if (hex.length === 4) {
        const alpha = parseInt(hex[3] + hex[3], 16) / 255;
        return Number.isFinite(alpha) ? alpha : null;
      }
      if (hex.length === 8) {
        const alpha = parseInt(hex.slice(6), 16) / 255;
        return Number.isFinite(alpha) ? alpha : null;
      }
      return null;
    }
    const match = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(value);
    if (!match) return null;
    const body = match[2].trim();
    const slash = body.lastIndexOf('/');
    if (slash !== -1) {
      const raw = body.slice(slash + 1).trim();
      const alpha = raw.endsWith('%') ?
        parseFloat(raw) / 100 : parseFloat(raw);
      return Number.isFinite(alpha) ? alpha : null;
    }
    const parts = body.split(',');
    if (parts.length === 4) {
      const raw = parts[3].trim();
      const alpha = raw.endsWith('%') ?
        parseFloat(raw) / 100 : parseFloat(raw);
      return Number.isFinite(alpha) ? alpha : null;
    }
    return match[1].startsWith('rgb') || match[1].startsWith('hsl') ?
      1 : null;
  }

  function styleType(style) {
    if (typeof style === 'string') return 'string';
    if (style === null || style === undefined) return 'other';
    const name = style.constructor && style.constructor.name;
    if (name) return name;
    return 'object';
  }

  function hasShadowOrFilter(ctx) {
    if (ctx.shadowBlur !== 0 || ctx.shadowOffsetX !== 0 ||
        ctx.shadowOffsetY !== 0) {
      return true;
    }
    const filter = ctx.filter;
    return typeof filter === 'string' && filter !== 'none';
  }

  function classifySource(source) {
    if (source === null || source === undefined) return 'null';
    if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
      return 'ImageBitmap';
    }
    if (typeof HTMLCanvasElement !== 'undefined' &&
        source instanceof HTMLCanvasElement) {
      return 'HTMLCanvasElement';
    }
    if (typeof OffscreenCanvas !== 'undefined' &&
        source instanceof OffscreenCanvas) {
      return 'OffscreenCanvas';
    }
    if (typeof HTMLImageElement !== 'undefined' &&
        source instanceof HTMLImageElement) {
      return 'HTMLImageElement';
    }
    if (typeof HTMLVideoElement !== 'undefined' &&
        source instanceof HTMLVideoElement) {
      return 'HTMLVideoElement';
    }
    if (typeof SVGImageElement !== 'undefined' &&
        source instanceof SVGImageElement) {
      return 'SVGImageElement';
    }
    const name = source.constructor && source.constructor.name;
    return name ? `other:${name}` : 'other';
  }

  function recordStyle(op, ctx) {
    const style = op === 'fill' ? ctx.fillStyle : ctx.strokeStyle;
    const type = styleType(style);
    const types = op === 'fill' ?
      stats.fillStyleTypes : stats.strokeStyleTypes;
    types[type] = (types[type] || 0) + 1;
    const unique = op === 'fill' ?
      stats.uniqueFillStyles : stats.uniqueStrokeStyles;
    if (typeof style === 'string' && unique.size < 100000) {
      unique.add(style);
    }
    return style;
  }

  function recordTerminalRun(op, ctx) {
    const state = getContextState(ctx);
    const style = recordStyle(op, ctx);
    const alpha = typeof style === 'string' ? parseAlpha(style) : null;
    const opaque = alpha !== null && alpha >= 1;
    const alphaOk = ctx.globalAlpha === 1;
    const compositeOk = ctx.globalCompositeOperation === 'source-over';
    let eligible = opaque && alphaOk && compositeOk && !hasShadowOrFilter(ctx);
    let signature = null;
    if (eligible) {
      if (op === 'fill') {
        signature = `${style}|${state.version}`;
      } else {
        const lineKey = [
          ctx.lineWidth, ctx.lineCap, ctx.lineJoin, ctx.miterLimit,
        ].join(',');
        signature = `${style}|${lineKey}|${state.version}`;
      }
    }
    if (eligible) {
      const bucket = stats.runs[op];
      bucket.eligibleCalls++;
      if (state.currentOp === op &&
          state.currentSignature === signature) {
        state.currentRun++;
      } else {
        finalizeRun(state);
        state.currentOp = op;
        state.currentSignature = signature;
        state.currentRun = 1;
      }
    } else {
      finalizeRun(state);
    }
  }

  function resetActiveRun(ctx) {
    finalizeRun(getContextState(ctx));
  }

  function wrapTerminal(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      resetActiveRun(this);
      stats.draws[name]++;
      if (name === 'drawImage') {
        if (this.globalAlpha !== 1) stats.alphaLt1.drawImage++;
        const source = classifySource(arguments[0]);
        stats.drawImageSources[source] =
          (stats.drawImageSources[source] || 0) + 1;
      }
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function wrapFillStroke(op) {
    return function() {
      if (!active) return Reflect.apply(originals[op], this, arguments);
      stats.draws[op]++;
      if (this.globalAlpha !== 1) stats.alphaLt1[op]++;
      if (arguments.length === 0) {
        recordTerminalRun(op, this);
      } else {
        resetActiveRun(this);
      }
      return Reflect.apply(originals[op], this, arguments);
    };
  }

  function wrapState(name) {
    return function() {
      if (active) {
        const state = getContextState(this);
        state.version++;
      }
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function installHooks() {
    stats = blankStats();
    states.clear();
    contextStates = new WeakMap();

    for (const name of ['fill', 'stroke']) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
    }
    proto.fill = wrapFillStroke('fill');
    proto.stroke = wrapFillStroke('stroke');

    for (const name of TERMINAL_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = wrapTerminal(name);
    }
    for (const name of STATE_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = wrapState(name);
    }
  }

  function restoreHooks() {
    for (const name of Object.keys(originals)) {
      proto[name] = originals[name];
      delete originals[name];
    }
  }

  function runSummary(bucket) {
    return {
      eligibleCalls: bucket.eligibleCalls,
      eligibleRuns: bucket.eligibleRuns,
      averageRun: bucket.eligibleRuns > 0 ?
        round2(bucket.totalLength / bucket.eligibleRuns) : 0,
      maxRun: bucket.maxRun,
      histogram: {...bucket.histogram},
    };
  }

  function buildReport(durationMs) {
    return {
      probe: 'draw-pattern-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      draws: {...stats.draws},
      drawImageSources: {...stats.drawImageSources},
      fillStyleTypes: {...stats.fillStyleTypes},
      strokeStyleTypes: {...stats.strokeStyleTypes},
      uniqueFillStyles: stats.uniqueFillStyles.size,
      uniqueStrokeStyles: stats.uniqueStrokeStyles.size,
      alphaLt1: {...stats.alphaLt1},
      runs: {
        fill: runSummary(stats.runs.fill),
        stroke: runSummary(stats.runs.stroke),
      },
    };
  }

  const api = {
    start(ms = DEFAULT_DURATION_MS) {
      if (active) api.stop(true);
      installHooks();
      startedAt = performance.now();
      active = true;
      if (timer) clearTimeout(timer);
      timer = ms > 0 ? setTimeout(() => api.stop(), ms) : null;
      console.log(`drawPatternProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('drawPatternProbe: not running.');
        return lastReport;
      }
      const end = performance.now();
      active = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const state of states) finalizeRun(state);
      restoreHooks();
      const report = buildReport(end - startedAt);
      lastReport = report;
      if (!silent) {
        const json = JSON.stringify(report);
        window.__drawPatternProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__drawPatternProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.drawPatternProbe = api;
  api.start();
})();
