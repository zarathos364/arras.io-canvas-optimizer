(() => {
  if (window.canvasBitmapCacheProbe &&
      typeof window.canvasBitmapCacheProbe.stop === 'function') {
    try { window.canvasBitmapCacheProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const PIXEL_METHODS = [
    'fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect',
    'fillText', 'strokeText', 'putImageData', 'reset',
  ];
  const DEFAULT_DURATION_MS = 300000;
  const CREATION_WINDOW_MS = 5000;
  const MAX_CREATIONS_IN_WINDOW = 10;
  const INITIAL_BYPASS_MS = 5000;
  const MAX_BYPASS_MS = 30000;
  const BYPASS_RESET_MS = 60000;

  const originals = {};
  let active = false;
  let timer = null;
  let rafId = null;
  let startedAt = 0;
  let lastFrameTime = 0;
  let frameDraws = 0;
  let frameSamples = [];
  let minActiveDraws = 500;
  let sourceStates = new WeakMap();
  let sourceEntries = [];
  let nextSourceId = 1;
  let drawImageOriginal = null;
  let stats = null;
  let lastReport = null;

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function percentile(sorted, pct) {
    if (sorted.length === 0) return 0;
    const index = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
    return sorted[index];
  }

  function blankStats() {
    return {
      drawImageCalls: 0,
      nonCanvasSourceCalls: 0,
      canvasSourceCalls: 0,
      bitmapUsedCalls: 0,
      nativeFallbackCalls: 0,
      bitmapCreations: 0,
      bitmapCreationFailures: 0,
      staleBitmapsDiscarded: 0,
      sourceInvalidations: 0,
      cacheBypassEvents: 0,
      cacheBypassTotalMs: 0,
      uniqueSources: 0,
    };
  }

  function closeBitmap(bitmap) {
    if (bitmap && typeof bitmap.close === 'function') {
      try { bitmap.close(); } catch (error) {}
    }
  }

  function isCanvasLike(source) {
    if (!source) return false;
    if (typeof HTMLCanvasElement !== 'undefined' &&
        source instanceof HTMLCanvasElement) {
      return true;
    }
    if (typeof OffscreenCanvas !== 'undefined' &&
        source instanceof OffscreenCanvas) {
      return true;
    }
    return false;
  }

  function createSourceState(source) {
    const state = {
      id: nextSourceId++,
      calls: 0,
      bitmapUses: 0,
      nativeFallbacks: 0,
      creations: 0,
      staleDiscarded: 0,
      invalidations: 0,
      bypassEvents: 0,
      version: 0,
      width: Number(source.width) || 0,
      height: Number(source.height) || 0,
      bitmap: null,
      bitmapVersion: -1,
      pendingVersion: -1,
      creationWindowStart: 0,
      creationsInWindow: 0,
      cacheBypassUntil: 0,
      cacheBypassMs: INITIAL_BYPASS_MS,
      lastBypassAt: 0,
      bypassMs: 0,
    };
    sourceStates.set(source, state);
    sourceEntries.push(state);
    stats.uniqueSources++;
    return state;
  }

  function enterBypass(state, now) {
    if (state.cacheBypassUntil > now) return;
    const sinceLastBypass = state.lastBypassAt > 0 ?
      now - state.lastBypassAt : Infinity;
    if (state.lastBypassAt === 0 || sinceLastBypass > BYPASS_RESET_MS) {
      state.cacheBypassMs = INITIAL_BYPASS_MS;
    } else {
      state.cacheBypassMs = Math.min(state.cacheBypassMs * 2, MAX_BYPASS_MS);
    }
    state.lastBypassAt = now;
    state.cacheBypassUntil = now + state.cacheBypassMs;
    state.bypassMs += state.cacheBypassMs;
    stats.cacheBypassTotalMs += state.cacheBypassMs;
    state.creationWindowStart = 0;
    state.creationsInWindow = 0;
    if (state.bitmap) {
      closeBitmap(state.bitmap);
      state.bitmap = null;
      state.bitmapVersion = -1;
    }
    state.bypassEvents++;
    stats.cacheBypassEvents++;
  }

  function invalidateSourceState(state) {
    state.version++;
    if (state.bitmap) {
      closeBitmap(state.bitmap);
      state.bitmap = null;
      state.bitmapVersion = -1;
      state.invalidations++;
      stats.sourceInvalidations++;
    }
  }

  function bumpSourceVersion(canvas) {
    frameDraws++;
    const state = sourceStates.get(canvas);
    if (state) {
      invalidateSourceState(state);
    }
  }

  function countCreation(state, now) {
    if (state.creationWindowStart === 0 ||
        now - state.creationWindowStart > CREATION_WINDOW_MS) {
      state.creationWindowStart = now;
      state.creationsInWindow = 1;
      return false;
    }
    state.creationsInWindow++;
    if (state.creationsInWindow >= MAX_CREATIONS_IN_WINDOW) {
      enterBypass(state, now);
      return true;
    }
    return false;
  }

  function scheduleBitmap(state, source) {
    if (state.pendingVersion === state.version) return;
    if (typeof createImageBitmap !== 'function') return;
    const now = performance.now();
    if (state.cacheBypassUntil > now) return;
    const version = state.version;
    const width = Number(source.width) || 0;
    const height = Number(source.height) || 0;
    if (width <= 0 || height <= 0) return;
    if (countCreation(state, now)) return;
    state.creations++;
    stats.bitmapCreations++;
    state.pendingVersion = version;
    let promise;
    try {
      promise = createImageBitmap(source);
    } catch (error) {
      stats.bitmapCreationFailures++;
      state.pendingVersion = -1;
      return;
    }
    promise.then((bitmap) => {
      if (!active) {
        closeBitmap(bitmap);
        return;
      }
      if (state.version !== version ||
          state.cacheBypassUntil > performance.now() ||
          (Number(source.width) || 0) !== width ||
          (Number(source.height) || 0) !== height) {
        closeBitmap(bitmap);
        state.staleDiscarded++;
        stats.staleBitmapsDiscarded++;
        return;
      }
      closeBitmap(state.bitmap);
      state.bitmap = bitmap;
      state.bitmapVersion = version;
    }).catch(() => {
      stats.bitmapCreationFailures++;
    }).finally(() => {
      if (state.pendingVersion === version) {
        state.pendingVersion = -1;
      }
    });
  }

  function getSourceState(source) {
    const currentWidth = Number(source.width) || 0;
    const currentHeight = Number(source.height) || 0;
    let state = sourceStates.get(source);
    if (!state) {
      state = createSourceState(source);
    } else if (state.width !== currentWidth ||
               state.height !== currentHeight) {
      state.width = currentWidth;
      state.height = currentHeight;
      invalidateSourceState(state);
    }
    return state;
  }

  function resolveSource(source) {
    stats.drawImageCalls++;
    if (!isCanvasLike(source)) {
      stats.nonCanvasSourceCalls++;
      return source;
    }
    stats.canvasSourceCalls++;
    const state = getSourceState(source);
    state.calls++;
    const now = performance.now();
    const width = Number(source.width) || 0;
    const height = Number(source.height) || 0;
    if (state.cacheBypassUntil > now) {
      stats.nativeFallbackCalls++;
      state.nativeFallbacks++;
      return source;
    }
    if (state.cacheBypassUntil !== 0) {
      state.cacheBypassUntil = 0;
      state.creationsInWindow = 0;
      state.creationWindowStart = 0;
    }
    if (state.bitmap && state.bitmapVersion === state.version &&
        width === state.width && height === state.height) {
      stats.bitmapUsedCalls++;
      state.bitmapUses++;
      return state.bitmap;
    }
    stats.nativeFallbackCalls++;
    state.nativeFallbacks++;
    if (state.calls >= 2) {
      scheduleBitmap(state, source);
    }
    return source;
  }

  function wrapDrawImage() {
    return function(source) {
      if (!active) return Reflect.apply(originals.drawImage, this, arguments);
      bumpSourceVersion(this.canvas);
      const drawSource = resolveSource(source);
      const original = originals.drawImage;
      const count = arguments.length;
      if (count === 3) {
        return original.call(
            this, drawSource, arguments[1], arguments[2]);
      }
      if (count === 5) {
        return original.call(
            this, drawSource, arguments[1], arguments[2],
            arguments[3], arguments[4]);
      }
      if (count === 9) {
        return original.call(
            this, drawSource, arguments[1], arguments[2], arguments[3],
            arguments[4], arguments[5], arguments[6], arguments[7],
            arguments[8]);
      }
      return Reflect.apply(original, this, arguments);
    };
  }

  function wrapPixel(name) {
    return function() {
      if (active) bumpSourceVersion(this.canvas);
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function installHooks() {
    stats = blankStats();
    sourceStates = new WeakMap();
    sourceEntries = [];
    nextSourceId = 1;
    lastFrameTime = 0;
    frameDraws = 0;
    frameSamples = [];

    if (typeof proto.drawImage !== 'function') {
      throw new Error('CanvasRenderingContext2D.drawImage missing');
    }
    originals.drawImage = proto.drawImage;
    drawImageOriginal = originals.drawImage;
    proto.drawImage = wrapDrawImage();

    for (const name of PIXEL_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = wrapPixel(name);
    }
  }

  function restoreHooks() {
    if (drawImageOriginal) {
      proto.drawImage = drawImageOriginal;
      drawImageOriginal = null;
    }
    for (const name of PIXEL_METHODS) {
      if (originals[name]) {
        proto[name] = originals[name];
      }
    }
    for (const key of Object.keys(originals)) delete originals[key];
  }

  function cleanupBitmaps() {
    for (const state of sourceEntries) {
      if (state.bitmap) {
        closeBitmap(state.bitmap);
        state.bitmap = null;
      }
    }
  }

  function frameMetrics(samples) {
    if (samples.length === 0) {
      return null;
    }
    const durations = samples.map((sample) => sample.dt).sort((a, b) => a - b);
    const totalMs = durations.reduce((sum, value) => sum + value, 0);
    const meanMs = totalMs / durations.length;
    const p50Ms = percentile(durations, 50);
    const p95Ms = percentile(durations, 95);
    const p99Ms = percentile(durations, 99);
    const over33 = durations.filter((value) => value > 33.34).length;
    const over50 = durations.filter((value) => value > 50).length;
    const over100 = durations.filter((value) => value > 100).length;
    const countOver = (limit) =>
      round2((durations.filter((value) => value > limit).length /
        durations.length) * 100);
    return {
      frames: samples.length,
      fpsAverage: meanMs > 0 ? round2(1000 / meanMs) : 0,
      meanFrameMs: round2(meanMs),
      p50Ms: round2(p50Ms),
      p95Ms: round2(p95Ms),
      p99Ms: round2(p99Ms),
      maxMs: round2(durations[durations.length - 1]),
      fpsFromP95: p95Ms > 0 ? round2(1000 / p95Ms) : 0,
      low1PctFps: p99Ms > 0 ? round2(1000 / p99Ms) : 0,
      framesOver33ms: over33,
      framesOver50ms: over50,
      framesOver100ms: over100,
      pctOver33ms: countOver(33.34),
      pctOver50ms: countOver(50),
      pctOver100ms: countOver(100),
    };
  }

  function buildReport(durationMs, live) {
    const canvasCalls = stats.canvasSourceCalls;
    const activeSamples = frameSamples.filter(
        (sample) => sample.draws >= minActiveDraws);
    const drawValues = frameSamples
        .map((sample) => sample.draws)
        .sort((a, b) => a - b);
    const topSources = [...sourceEntries]
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 10)
        .map((state) => ({
          id: state.id,
          calls: state.calls,
          bitmapUses: state.bitmapUses,
          nativeFallbacks: state.nativeFallbacks,
          creations: state.creations,
          invalidations: state.invalidations,
          bypassEvents: state.bypassEvents,
          bypassMs: state.bypassMs,
          staleDiscarded: state.staleDiscarded,
          width: state.width,
          height: state.height,
        }));
    return {
      probe: 'imagebitmap-cache-probe',
      version: '1.3.0',
      live: Boolean(live),
      durationMs: round2(durationMs),
      frameMetrics: {
        all: frameMetrics(frameSamples),
        active: frameMetrics(activeSamples),
        activeDrawsThreshold: minActiveDraws,
        excludedCleanFramesPct: frameSamples.length > 0 ?
          round2(((frameSamples.length - activeSamples.length) /
            frameSamples.length) * 100) : 0,
        drawsPerFrame: {
          p50: drawValues.length > 0 ?
            round2(percentile(drawValues, 50)) : 0,
          p95: drawValues.length > 0 ?
            round2(percentile(drawValues, 95)) : 0,
          max: drawValues.length > 0 ?
            Math.round(drawValues[drawValues.length - 1]) : 0,
        },
      },
      cachePolicy: {
        startOnSecondCall: true,
        creationWindowMs: CREATION_WINDOW_MS,
        maxCreationsInWindow: MAX_CREATIONS_IN_WINDOW,
        initialBypassMs: INITIAL_BYPASS_MS,
        maxBypassMs: MAX_BYPASS_MS,
        bypassResetMs: BYPASS_RESET_MS,
      },
      drawImage: {
        total: stats.drawImageCalls,
        nonCanvasSourceCalls: stats.nonCanvasSourceCalls,
        canvasSourceCalls: canvasCalls,
        bitmapUsedCalls: stats.bitmapUsedCalls,
        bitmapHitPct: canvasCalls > 0 ?
          round2((stats.bitmapUsedCalls / canvasCalls) * 100) : 0,
        nativeFallbackCalls: stats.nativeFallbackCalls,
        uniqueSources: stats.uniqueSources,
        bitmapCreations: stats.bitmapCreations,
        bitmapCreationFailures: stats.bitmapCreationFailures,
        staleBitmapsDiscarded: stats.staleBitmapsDiscarded,
        sourceInvalidations: stats.sourceInvalidations,
        cacheBypassEvents: stats.cacheBypassEvents,
        cacheBypassTotalMs: stats.cacheBypassTotalMs,
        topSources,
      },
    };
  }

  function rafLoop(now) {
    if (!active) return;
    if (lastFrameTime > 0) {
      const dt = now - lastFrameTime;
      if (dt > 0 && dt < 10000) {
        frameSamples.push({dt, draws: frameDraws});
      }
    }
    lastFrameTime = now;
    frameDraws = 0;
    rafId = requestAnimationFrame(rafLoop);
  }

  const api = {
    start(ms = DEFAULT_DURATION_MS) {
      if (active) api.stop(true);
      installHooks();
      startedAt = performance.now();
      active = true;
      rafId = requestAnimationFrame(rafLoop);
      if (timer) clearTimeout(timer);
      timer = ms > 0 ? setTimeout(() => api.stop(), ms) : null;
      console.log(
          `canvasBitmapCacheProbe v1.3 active for ${ms / 1000}s ` +
          `(active threshold >= ${minActiveDraws} draws/frame; ` +
          'use .stats() / .stop())');
    },

    setMinActiveDraws(value) {
      minActiveDraws = Math.max(0, Number(value) || 0);
      return minActiveDraws;
    },

    stats() {
      if (!active) return lastReport;
      return buildReport(performance.now() - startedAt, true);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('canvasBitmapCacheProbe: not running.');
        return lastReport;
      }
      const end = performance.now();
      active = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      restoreHooks();
      const report = buildReport(end - startedAt, false);
      lastReport = report;
      cleanupBitmaps();
      sourceStates = new WeakMap();
      sourceEntries = [];
      if (!silent) {
        const json = JSON.stringify(report);
        window.__canvasBitmapCacheProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__canvasBitmapCacheProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.canvasBitmapCacheProbe = api;
  api.start();
})();
