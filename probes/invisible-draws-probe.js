(() => {
  if (window.invisibleDrawsProbe &&
      typeof window.invisibleDrawsProbe.stop === 'function') {
    try { window.invisibleDrawsProbe.stop(true); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const METHODS = ['fill', 'stroke', 'drawImage'];
  const CATEGORIES = ['alphaZero', 'transparentStyle', 'normal'];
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
    return {methods};
  }

  function isTransparentStyle(style) {
    if (typeof style !== 'string') return false;
    const value = style.trim().toLowerCase();
    if (value === 'transparent') return true;
    if (value.startsWith('#')) {
      const hex = value.slice(1);
      if (hex.length === 4) return hex[3] === '0';
      if (hex.length === 8) return hex.slice(6) === '00';
      return false;
    }
    const match = /^(?:rgba?|hsla?)\(([^)]*)\)$/.exec(value);
    if (!match) return false;
    const body = match[1].trim();
    let alphaPart = null;
    const slashIndex = body.lastIndexOf('/');
    if (slashIndex !== -1) {
      alphaPart = body.slice(slashIndex + 1).trim();
    } else {
      const parts = body.split(',');
      if (parts.length === 4) alphaPart = parts[3].trim();
    }
    if (alphaPart === null) return false;
    const alpha = alphaPart.endsWith('%') ?
      parseFloat(alphaPart) / 100 : parseFloat(alphaPart);
    return Number.isFinite(alpha) && alpha <= 0;
  }

  function classify(ctx, method) {
    if (ctx.globalAlpha === 0) return 'alphaZero';
    if (method === 'drawImage') return 'normal';
    try {
      const style = method === 'fill' ? ctx.fillStyle : ctx.strokeStyle;
      return isTransparentStyle(style) ? 'transparentStyle' : 'normal';
    } catch (error) {
      return 'normal';
    }
  }

  function makeHook(method) {
    return function() {
      if (!active) return Reflect.apply(originals[method], this, arguments);
      const category = classify(this, method);
      const bucket = stats.methods[method];
      const t0 = performance.now();
      try {
        return Reflect.apply(originals[method], this, arguments);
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

  function installHooks() {
    for (const method of METHODS) {
      if (typeof proto[method] !== 'function') continue;
      originals[method] = proto[method];
      proto[method] = makeHook(method);
    }
  }

  function restoreHooks() {
    for (const method of Object.keys(originals)) {
      proto[method] = originals[method];
    }
  }

  function summarize(current, durationMs) {
    const methods = {};
    for (const method of METHODS) {
      const bucket = current.methods[method];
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
      const invisibleCalls =
        bucket.categories.alphaZero.calls +
        bucket.categories.transparentStyle.calls;
      const invisibleTimeMs =
        bucket.categories.alphaZero.timeMs +
        bucket.categories.transparentStyle.timeMs;
      methods[method] = {
        total: bucket.total,
        totalMs: round2(bucket.totalMs),
        invisibleCalls,
        invisiblePct: bucket.total > 0 ?
          round2((invisibleCalls / bucket.total) * 100) : 0,
        invisibleTimeMs: round2(invisibleTimeMs),
        invisibleTimePct: bucket.totalMs > 0 ?
          round2((invisibleTimeMs / bucket.totalMs) * 100) : 0,
        categories,
      };
    }
    return {
      probe: 'invisible-draws-probe',
      version: '1.0.0',
      durationMs: round2(durationMs),
      methods,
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
      console.log(`invisibleDrawsProbe collecting for ${ms / 1000}s...`);
    },

    stop(silent = false) {
      if (!active) {
        if (!silent) console.warn('invisibleDrawsProbe: not running.');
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
        window.__invisibleDrawsProbeReport = json;
        console.log(json);
        if (typeof copy === 'function') {
          try {
            copy(json);
            console.log('Copied JSON to clipboard.');
          } catch (error) {
            console.log('Use copy(__invisibleDrawsProbeReport).');
          }
        }
      }
      return report;
    },
  };

  window.invisibleDrawsProbe = api;
  api.start(DEFAULT_DURATION_MS);
})();
