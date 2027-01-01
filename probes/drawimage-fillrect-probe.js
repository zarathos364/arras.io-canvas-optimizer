(() => {
  if (window.drawImageFillRectProbe &&
      typeof window.drawImageFillRectProbe.stop === 'function') {
    try { window.drawImageFillRectProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const OTHER_PIXEL_METHODS = [
    'strokeRect', 'clearRect', 'fillText', 'strokeText', 'putImageData',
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
  const SIZE_BUCKETS = [
    [4, '<=4'], [16, '<=16'], [64, '<=64'], [256, '<=256'],
    [Infinity, '>256'],
  ];
  const DEFAULT_DURATION_MS = 60000;

  const originals = {};
  const contextStates = new Set();
  let contextStateMap = new WeakMap();
  let canvasStates = new WeakMap();
  let sourceEntries = new WeakMap();
  let sources = [];
  let nextSourceId = 1;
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
        fill: 0, stroke: 0, fillRect: 0, strokeRect: 0, clearRect: 0,
        drawImage: 0, fillText: 0, strokeText: 0,
      },
      fillRect: {
        styleTypes: {},
        uniqueStyles: new Set(),
        alphaLt1: 0,
        offscreenCalls: 0,
        sizeBuckets: {
          '<=4': 0, '<=16': 0, '<=64': 0, '<=256': 0, '>256': 0,
          unknown: 0,
        },
        runs: createRunBucket(),
      },
      drawImage: {
        total: 0,
        alphaLt1: 0,
        sourceTypes: {},
        uniqueByType: {},
        canvas: {
          calls: 0,
          unchangedCalls: 0,
          changedCalls: 0,
          alphaLt1Calls: 0,
          unchangedAlphaLt1Calls: 0,
        },
        otherSources: {},
      },
    };
  }

  function getContextState(ctx) {
    let state = contextStateMap.get(ctx);
    if (!state) {
      state = {version: 0, signature: null, runLength: 0};
      contextStateMap.set(ctx, state);
      contextStates.add(state);
    }
    return state;
  }

  function getCanvasState(canvas) {
    let state = canvasStates.get(canvas);
    if (!state) {
      state = {version: 0};
      canvasStates.set(canvas, state);
    }
    return state;
  }

  function bumpCanvasVersion(canvas) {
    if (!canvas) return;
    getCanvasState(canvas).version++;
  }

  function bucketForLength(length) {
    for (const [max, label] of RUN_BUCKETS) {
      if (length <= max) return label;
    }
    return '32+';
  }

  function sizeBucketFor(maxDimension) {
    for (const [max, label] of SIZE_BUCKETS) {
      if (maxDimension <= max) return label;
    }
    return '>256';
  }

  function finalizeRun(state) {
    if (!state || state.runLength === 0 || !stats) return;
    const bucket = stats.fillRect.runs;
    bucket.eligibleRuns++;
    bucket.totalLength += state.runLength;
    bucket.maxRun = Math.max(bucket.maxRun, state.runLength);
    bucket.histogram[bucketForLength(state.runLength)]++;
    state.signature = null;
    state.runLength = 0;
  }

  function resetActiveRun(ctx) {
    finalizeRun(getContextState(ctx));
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
    return 1;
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

  function rectScreenBounds(ctx, x, y, width, height) {
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      return null;
    }
    const m = ctx.getTransform();
    const left = Math.min(x, x + width);
    const right = Math.max(x, x + width);
    const top = Math.min(y, y + height);
    const bottom = Math.max(y, y + height);
    const x0 = m.a * left + m.c * top + m.e;
    const x1 = m.a * right + m.c * top + m.e;
    const x2 = m.a * left + m.c * bottom + m.e;
    const x3 = m.a * right + m.c * bottom + m.e;
    const y0 = m.b * left + m.d * top + m.f;
    const y1 = m.b * right + m.d * top + m.f;
    const y2 = m.b * left + m.d * bottom + m.f;
    const y3 = m.b * right + m.d * bottom + m.f;
    const minX = Math.min(x0, x1, x2, x3);
    const maxX = Math.max(x0, x1, x2, x3);
    const minY = Math.min(y0, y1, y2, y3);
    const maxY = Math.max(y0, y1, y2, y3);
    const canvas = ctx.canvas;
    return {
      offscreen: maxX < 0 || maxY < 0 ||
        minX > canvas.width || minY > canvas.height,
      maxDimension: Math.max(maxX - minX, maxY - minY),
    };
  }

  function recordFillRect(ctx, args) {
    const x = Number(args[0]);
    const y = Number(args[1]);
    const width = Number(args[2]);
    const height = Number(args[3]);
    const style = ctx.fillStyle;
    const styleType = typeof style;
    stats.fillRect.styleTypes[styleType] =
      (stats.fillRect.styleTypes[styleType] || 0) + 1;
    if (typeof style === 'string' && stats.fillRect.uniqueStyles.size < 100000) {
      stats.fillRect.uniqueStyles.add(style);
    }
    const alphaLt1 = ctx.globalAlpha !== 1;
    if (alphaLt1) stats.fillRect.alphaLt1++;
    const bounds = rectScreenBounds(ctx, x, y, width, height);
    if (bounds) {
      if (bounds.offscreen) stats.fillRect.offscreenCalls++;
      const bucket = sizeBucketFor(bounds.maxDimension);
      stats.fillRect.sizeBuckets[bucket]++;
    } else {
      stats.fillRect.sizeBuckets.unknown++;
    }

    const styleAlpha = parseAlpha(style);
    const eligible = typeof style === 'string' &&
      styleAlpha !== null && styleAlpha >= 1 &&
      ctx.globalAlpha === 1 &&
      ctx.globalCompositeOperation === 'source-over' &&
      !hasShadowOrFilter(ctx);
    const state = getContextState(ctx);
    if (!eligible) {
      finalizeRun(state);
      return;
    }
    const signature = `${style}|${state.version}`;
    if (state.signature === signature && state.runLength > 0) {
      state.runLength++;
      stats.fillRect.runs.eligibleCalls++;
      return;
    }
    finalizeRun(state);
    state.signature = signature;
    state.runLength = 1;
    stats.fillRect.runs.eligibleCalls++;
  }

  function recordDrawImage(ctx, args) {
    const source = args[0];
    const type = classifySource(source);
    const alphaLt1 = ctx.globalAlpha !== 1;
    const entryStats = stats.drawImage;
    entryStats.total++;
    if (alphaLt1) entryStats.alphaLt1++;
    entryStats.sourceTypes[type] = (entryStats.sourceTypes[type] || 0) + 1;

    let entry = sourceEntries.get(source);
    if (!entry) {
      entry = {
        id: nextSourceId++,
        type,
        calls: 0,
        unchangedCalls: 0,
        changedCalls: 0,
        alphaLt1Calls: 0,
        unchangedAlphaLt1Calls: 0,
        width: 0,
        height: 0,
        lastWidth: 0,
        lastHeight: 0,
        lastVersion: 0,
        hasLast: false,
      };
      sourceEntries.set(source, entry);
      sources.push(entry);
      entryStats.uniqueByType[type] =
        (entryStats.uniqueByType[type] || 0) + 1;
    }
    entry.calls++;
    if (alphaLt1) entry.alphaLt1Calls++;

    if (type === 'HTMLCanvasElement' || type === 'OffscreenCanvas') {
      const canvasState = getCanvasState(source);
      const width = Number(source.width) || 0;
      const height = Number(source.height) || 0;
      entry.width = width;
      entry.height = height;
      entryStats.canvas.calls++;
      if (alphaLt1) entryStats.canvas.alphaLt1Calls++;
      if (entry.hasLast) {
        if (entry.lastWidth === width && entry.lastHeight === height &&
            entry.lastVersion === canvasState.version) {
          entry.unchangedCalls++;
          entryStats.canvas.unchangedCalls++;
          if (alphaLt1) {
            entry.unchangedAlphaLt1Calls++;
            entryStats.canvas.unchangedAlphaLt1Calls++;
          }
        } else {
          entry.changedCalls++;
          entryStats.canvas.changedCalls++;
        }
      }
      entry.lastWidth = width;
      entry.lastHeight = height;
      entry.lastVersion = canvasState.version;
      entry.hasLast = true;
    } else {
      entryStats.otherSources[type] =
        (entryStats.otherSources[type] || 0) + 1;
    }
  }

  function wrapFill(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      resetActiveRun(this);
      stats.draws[name]++;
      bumpCanvasVersion(this.canvas);
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function wrapFillRect() {
    return function() {
      if (!active) return Reflect.apply(originals.fillRect, this, arguments);
      stats.draws.fillRect++;
      bumpCanvasVersion(this.canvas);
      recordFillRect(this, arguments);
      return Reflect.apply(originals.fillRect, this, arguments);
    };
  }

  function wrapDrawImage() {
    return function() {
      if (!active) return Reflect.apply(originals.drawImage, this, arguments);
      resetActiveRun(this);
      stats.draws.drawImage++;
      bumpCanvasVersion(this.canvas);
      recordDrawImage(this, arguments);
      return Reflect.apply(originals.drawImage, this, arguments);
    };
  }

  function wrapOtherPixel(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      resetActiveRun(this);
      stats.draws[name]++;
      bumpCanvasVersion(this.canvas);
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function wrapState(name) {
    return function() {
      if (active) {
        getContextState(this).version++;
        if (name === 'reset') {
          resetActiveRun(this);
          bumpCanvasVersion(this.canvas);
        }
      }
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function installHooks() {
    stats = blankStats();
    contextStates.clear();
    contextStateMap = new WeakMap();
    canvasStates = new WeakMap();
    sourceEntries = new WeakMap();
    sources = [];
    nextSourceId = 1;

    for (const name of ['fill', 'stroke', 'fillRect', 'drawImage']) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
    }
    if (originals.fill) proto.fill = wrapFill('fill');
    if (originals.stroke) proto.stroke = wrapFill('stroke');
    if (originals.fillRect) proto.fillRect = wrapFillRect();
    if (originals.drawImage) proto.drawImage = wrapDrawImage();

    for (const name of OTHER_PIXEL_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = wrapOtherPixel(name);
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
    const canvas = stats.drawImage.canvas;
    const firstCalls = canvas.calls - canvas.unchangedCalls -
      canvas.changedCalls;
    const topSources = [...sources]
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 10)
        .map((entry) => ({
          id: entry.id,
          type: entry.type,
          calls: entry.calls,
          unchangedCalls: entry.unchangedCalls,
          changedCalls: entry.changedCalls,
          alphaLt1Calls: entry.alphaLt1Calls,
          unchangedAlphaLt1Calls: entry.unchangedAlphaLt1Calls,
          width: entry.width,
          height: entry.height,
        }));
    return {
      probe: 'drawimage-fillrect-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      draws: {...stats.draws},
      drawImage: {
        total: stats.drawImage.total,
        alphaLt1: stats.drawImage.alphaLt1,
        sourceTypes: {...stats.drawImage.sourceTypes},
        uniqueSources: sources.length,
        uniqueByType: {...stats.drawImage.uniqueByType},
        canvas: {
          calls: canvas.calls,
          unchangedCalls: canvas.unchangedCalls,
          changedCalls: canvas.changedCalls,
          firstCalls,
          alphaLt1Calls: canvas.alphaLt1Calls,
          unchangedAlphaLt1Calls: canvas.unchangedAlphaLt1Calls,
        },
        otherSources: {...stats.drawImage.otherSources},
        topSources,
      },
      fillRect: {
        calls: stats.draws.fillRect,
        styleTypes: {...stats.fillRect.styleTypes},
        uniqueStyles: stats.fillRect.uniqueStyles.size,
        alphaLt1: stats.fillRect.alphaLt1,
        offscreenCalls: stats.fillRect.offscreenCalls,
        sizeBuckets: {...stats.fillRect.sizeBuckets},
        runs: runSummary(stats.fillRect.runs),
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
      console.log(
          `drawImageFillRectProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('drawImageFillRectProbe: not running.');
        return lastReport;
      }
      const end = performance.now();
      active = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const state of contextStates) finalizeRun(state);
      restoreHooks();
      const report = buildReport(end - startedAt);
      lastReport = report;
      if (!silent) {
        const json = JSON.stringify(report);
        window.__drawImageFillRectProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__drawImageFillRectProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.drawImageFillRectProbe = api;
  api.start();
})();
