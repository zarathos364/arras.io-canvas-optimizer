(() => {
  if (window.transformUsageProbe &&
      typeof window.transformUsageProbe.stop === 'function') {
    try { window.transformUsageProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const TRANSFORM_METHODS = [
    'setTransform', 'resetTransform', 'transform', 'translate', 'scale',
    'rotate',
  ];
  const STATE_METHODS = ['save', 'restore', 'reset'];
  const DRAW_METHODS = ['fill', 'stroke', 'drawImage'];
  const DEFAULT_DURATION_MS = 120000;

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

  function createState() {
    return {
      dirtySimple: true,
      dirtyOptimistic: true,
      width: null,
      height: null,
    };
  }

  function getState(ctx) {
    let state = states.get(ctx);
    if (!state) {
      state = createState();
      states.set(ctx, state);
    }
    return state;
  }

  function blankStats() {
    const calls = {
      setTransform: 0,
      resetTransform: 0,
      transform: 0,
      translate: 0,
      scale: 0,
      rotate: 0,
      save: 0,
      restore: 0,
      reset: 0,
      fill: 0,
      stroke: 0,
      drawImage: 0,
    };
    return {
      calls,
      transformMutations: 0,
      drawChecks: 0,
      simpleRefreshCalls: 0,
      optimisticRefreshCalls: 0,
    };
  }

  function markDirty(state, simple, optimistic) {
    if (simple) state.dirtySimple = true;
    if (optimistic) state.dirtyOptimistic = true;
  }

  function makeTransformHook(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      stats.calls[name]++;
      stats.transformMutations++;
      markDirty(getState(this), true, true);
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function makeStateHook(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      stats.calls[name]++;
      const state = getState(this);
      if (name === 'restore') {
        state.dirtySimple = true;
      } else if (name === 'reset') {
        markDirty(state, true, true);
      }
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function isDrawCheck(name, args) {
    if (name === 'fill' || name === 'stroke') return args.length === 0;
    return true;
  }

  function updateCanvasSize(state, ctx) {
    const width = ctx.canvas.width;
    const height = ctx.canvas.height;
    if (state.width !== width || state.height !== height) {
      state.width = width;
      state.height = height;
      markDirty(state, true, true);
    }
  }

  function makeDrawHook(name) {
    return function() {
      if (!active) return Reflect.apply(originals[name], this, arguments);
      stats.calls[name]++;
      if (isDrawCheck(name, arguments)) {
        stats.drawChecks++;
        const state = getState(this);
        updateCanvasSize(state, this);
        if (state.dirtySimple) {
          stats.simpleRefreshCalls++;
          state.dirtySimple = false;
        }
        if (state.dirtyOptimistic) {
          stats.optimisticRefreshCalls++;
          state.dirtyOptimistic = false;
        }
      }
      return Reflect.apply(originals[name], this, arguments);
    };
  }

  function installHooks() {
    for (const name of TRANSFORM_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makeTransformHook(name);
    }
    for (const name of STATE_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makeStateHook(name);
    }
    for (const name of DRAW_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
      proto[name] = makeDrawHook(name);
    }
  }

  function restoreHooks() {
    for (const name of Object.keys(originals)) proto[name] = originals[name];
  }

  function cacheReport(baseline, refreshes, durationSeconds) {
    const saved = baseline - refreshes;
    return {
      refreshCalls: refreshes,
      savedGetTransformCalls: saved,
      reductionPct: baseline > 0 ?
        round2((saved / baseline) * 100) : 0,
      getTransformPerSecond: durationSeconds > 0 ?
        round2(refreshes / durationSeconds) : 0,
    };
  }

  function summarize(current, durationMs) {
    const durationSeconds = durationMs / 1000;
    const baseline = current.drawChecks;
    return {
      probe: 'transform-usage-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      calls: {...current.calls},
      transformMutations: current.transformMutations,
      drawChecks: baseline,
      drawsPerTransformMutation: current.transformMutations > 0 ?
        round2(baseline / current.transformMutations) : null,
      baselineGetTransformPerSecond: durationSeconds > 0 ?
        round2(baseline / durationSeconds) : 0,
      cacheSimulation: {
        simpleInvalidateOnRestore: cacheReport(
            baseline, current.simpleRefreshCalls, durationSeconds),
        optimisticSaveRestoreStack: cacheReport(
            baseline, current.optimisticRefreshCalls, durationSeconds),
      },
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
      console.log(`transformUsageProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('transformUsageProbe: not running.');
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
        window.__transformUsageProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__transformUsageProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.transformUsageProbe = api;
  api.start(DEFAULT_DURATION_MS);
})();
