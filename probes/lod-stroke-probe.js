// Temporary in-game probe: skip stroke() on small closed polygons (fill stays).
// Paste into the DevTools console while arras.io is running, then use the API:
//   strokeLod.uninstall()        restore native prototype methods (baseline)
//   strokeLod.install(20)        install with threshold 20 screen px
//   strokeLod.setThreshold(24)   change threshold while installed
//   strokeLod.stats()            candidate/skip counts and size buckets
//   strokeLod.resetStats()
//   strokeLod.uninstall()

(() => {
  if (window.strokeLod && typeof window.strokeLod.uninstall === 'function') {
    try { window.strokeLod.uninstall(); } catch (error) {}
  }

  const proto = CanvasRenderingContext2D.prototype;
  const GEOMETRY_METHODS = [
    'arc', 'ellipse', 'rect', 'roundRect', 'arcTo',
    'quadraticCurveTo', 'bezierCurveTo',
  ];
  const ALL_METHODS = [
    'beginPath', 'moveTo', 'lineTo', 'closePath', 'stroke', 'reset',
    ...GEOMETRY_METHODS,
  ];

  const originals = {};
  const states = new WeakMap();
  let installed = false;
  let thresholdPx = 20;
  let stats = null;

  function blankStats() {
    return {
      totalStrokes: 0,
      simplePolygonStrokes: 0,
      skipped: 0,
      sizeBuckets: {
        '<=8': 0,
        '<=16': 0,
        '<=20': 0,
        '<=24': 0,
        '<=32': 0,
        '<=48': 0,
        '>48': 0,
      },
    };
  }

  function resetPath(path) {
    path.kind = 'empty';
    path.closed = false;
    path.moveToCount = 0;
    path.lineToCount = 0;
    path.hasBounds = false;
    path.minX = 0;
    path.minY = 0;
    path.maxX = 0;
    path.maxY = 0;
  }

  function getPath(ctx) {
    let state = states.get(ctx);
    if (!state) {
      state = {kind: 'empty'};
      resetPath(state);
      states.set(ctx, state);
    }
    return state;
  }

  function addPoint(path, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      path.kind = 'other';
      return;
    }
    if (!path.hasBounds) {
      path.hasBounds = true;
      path.minX = x;
      path.minY = y;
      path.maxX = x;
      path.maxY = y;
      return;
    }
    path.minX = Math.min(path.minX, x);
    path.minY = Math.min(path.minY, y);
    path.maxX = Math.max(path.maxX, x);
    path.maxY = Math.max(path.maxY, y);
  }

  function screenMaxDimension(ctx, path) {
    const matrix = typeof ctx.getTransform === 'function' ?
      ctx.getTransform() :
      {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const x of [path.minX, path.maxX]) {
      for (const y of [path.minY, path.maxY]) {
        const tx = matrix.a * x + matrix.c * y + matrix.e;
        const ty = matrix.b * x + matrix.d * y + matrix.f;
        minX = Math.min(minX, tx);
        maxX = Math.max(maxX, tx);
        minY = Math.min(minY, ty);
        maxY = Math.max(maxY, ty);
      }
    }
    return Math.max(maxX - minX, maxY - minY);
  }

  function bucketName(maxDim) {
    if (maxDim <= 8) return '<=8';
    if (maxDim <= 16) return '<=16';
    if (maxDim <= 20) return '<=20';
    if (maxDim <= 24) return '<=24';
    if (maxDim <= 32) return '<=32';
    if (maxDim <= 48) return '<=48';
    return '>48';
  }

  function restore() {
    for (const name of Object.keys(originals)) {
      proto[name] = originals[name];
    }
    installed = false;
  }

  function install(px = 20) {
    if (installed) restore();
    thresholdPx = px;
    stats = blankStats();

    for (const name of ALL_METHODS) {
      if (typeof proto[name] !== 'function') continue;
      originals[name] = proto[name];
    }

    proto.beginPath = function() {
      resetPath(getPath(this));
      return originals.beginPath.apply(this, arguments);
    };

    proto.moveTo = function(x, y) {
      const path = getPath(this);
      if (path.kind === 'empty' ||
          (path.kind === 'lines' && !path.closed)) {
        path.kind = 'lines';
        path.moveToCount++;
        addPoint(path, x, y);
      } else {
        path.kind = 'other';
      }
      return originals.moveTo.call(this, x, y);
    };

    proto.lineTo = function(x, y) {
      const path = getPath(this);
      if (path.kind === 'empty' && !path.closed) {
        path.kind = 'lines';
        path.lineToCount++;
        addPoint(path, x, y);
      } else if (path.kind === 'lines' && !path.closed) {
        path.lineToCount++;
        addPoint(path, x, y);
      } else {
        path.kind = 'other';
      }
      return originals.lineTo.call(this, x, y);
    };

    proto.closePath = function() {
      const path = getPath(this);
      if (path.kind === 'lines' && !path.closed) {
        path.closed = true;
      } else {
        path.kind = 'other';
      }
      return originals.closePath.apply(this, arguments);
    };

    for (const name of GEOMETRY_METHODS) {
      if (!originals[name]) continue;
      proto[name] = function() {
        getPath(this).kind = 'other';
        return originals[name].apply(this, arguments);
      };
    }

    if (originals.reset) {
      proto.reset = function() {
        resetPath(getPath(this));
        return originals.reset.apply(this, arguments);
      };
    }

    proto.stroke = function() {
      stats.totalStrokes++;
      if (arguments.length === 0) {
        const path = getPath(this);
        const isSimpleClosedPolygon =
          path.kind === 'lines' && path.closed && path.moveToCount === 1 &&
          path.lineToCount >= 2 && path.hasBounds;
        if (isSimpleClosedPolygon) {
          stats.simplePolygonStrokes++;
          const maxDim = screenMaxDimension(this, path);
          stats.sizeBuckets[bucketName(maxDim)]++;
          if (maxDim <= thresholdPx) {
            stats.skipped++;
            return;
          }
        }
      }
      return originals.stroke.apply(this, arguments);
    };

    installed = true;
  }

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function median(values) {
    if (values.length === 0) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ?
      sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function summarizeIntervals(intervals, durationMs) {
    const sorted = intervals.slice().sort((a, b) => a - b);
    const count = sorted.length;
    const total = sorted.reduce((sum, value) => sum + value, 0);
    const minutes = durationMs / 60000;
    function pct(p) {
      if (count === 0) return 0;
      const index = Math.min(count - 1, Math.max(0, Math.ceil((p / 100) * count) - 1));
      return sorted[index];
    }
    const over50 = sorted.filter((value) => value >= 50).length;
    return {
      frames: count,
      activeMs: Math.round(durationMs),
      fps: durationMs > 0 ? round2(count / (durationMs / 1000)) : 0,
      meanMs: count > 0 ? round2(total / count) : 0,
      p50Ms: round2(pct(50)),
      p90Ms: round2(pct(90)),
      p95Ms: round2(pct(95)),
      p99Ms: round2(pct(99)),
      maxMs: count > 0 ? round2(sorted[count - 1]) : 0,
      over50PerMin: minutes > 0 ? round2(over50 / minutes) : 0,
      over100: sorted.filter((value) => value >= 100).length,
      stalls: sorted.filter((value) => value >= 250).length,
    };
  }

  const api = {
    install,
    uninstall() {
      if (!installed) return;
      restore();
    },
    setThreshold(px) {
      thresholdPx = px;
      return api.stats();
    },
    resetStats() {
      stats = blankStats();
    },
    stats() {
      const total = stats.totalStrokes;
      const simple = stats.simplePolygonStrokes;
      return {
        installed,
        thresholdPx,
        totalStrokes: total,
        simplePolygonStrokes: simple,
        simplePolygonPct: total > 0 ?
          Math.round((simple / total) * 10000) / 100 : 0,
        skipped: stats.skipped,
        skippedPctOfSimple: simple > 0 ?
          Math.round((stats.skipped / simple) * 10000) / 100 : 0,
        sizeBuckets: {...stats.sizeBuckets},
      };
    },
    benchmark,
  };

  function measurePhase(mode, threshold, seconds) {
    if (mode === 'lod') {
      install(threshold);
    } else {
      restore();
    }
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const intervals = [];
        let previous = null;
        const startedAt = performance.now();
        function tick() {
          const now = performance.now();
          if (previous !== null) intervals.push(now - previous);
          previous = now;
          if (now - startedAt >= seconds * 1000) {
            const result = summarizeIntervals(intervals, now - startedAt);
            result.mode = mode;
            result.thresholdPx = mode === 'lod' ? threshold : null;
            if (mode === 'lod') result.stats = api.stats();
            restore();
            resolve(result);
            return;
          }
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      }));
    });
  }

  let benchmarkRunning = false;

  async function benchmark(options = {}) {
    if (benchmarkRunning) {
      console.warn('strokeLod.benchmark: already running.');
      return null;
    }
    benchmarkRunning = true;
    const seconds = options.seconds || 12;
    const cycles = options.cycles || 2;
    const thresholds = options.thresholds || [20];
    const phases = [];
    try {
      for (let cycle = 1; cycle <= cycles; cycle++) {
        const order = [{mode: 'baseline'}].concat(
            thresholds.map((threshold) => ({mode: 'lod', threshold})));
        if (cycle % 2 === 0) order.reverse();
        for (const phase of order) {
          const label = phase.mode === 'lod' ?
            'lod<=' + phase.threshold : 'baseline';
          console.log('strokeLod benchmark ' + cycle + '/' + cycles +
            ': ' + label + ' (' + seconds + 's)...');
          const result = await measurePhase(
              phase.mode, phase.threshold, seconds);
          result.cycle = cycle;
          phases.push(result);
        }
      }

      const groups = {};
      for (const phase of phases) {
        const key = phase.mode === 'lod' ?
          'lod<=' + phase.thresholdPx : 'baseline';
        if (!groups[key]) groups[key] = [];
        groups[key].push(phase);
      }
      const metrics = [
        'fps', 'meanMs', 'p50Ms', 'p90Ms', 'p95Ms', 'p99Ms', 'maxMs',
        'over50PerMin', 'over100', 'stalls',
      ];
      const summary = {};
      for (const key of Object.keys(groups)) {
        const group = groups[key];
        const entry = {passes: group.length};
        for (const metric of metrics) {
          entry[metric] = round2(median(group.map((item) => item[metric])));
        }
        const skipped = group
            .filter((item) => item.stats)
            .map((item) => item.stats.skipped);
        if (skipped.length > 0) {
          entry.skippedMedian = round2(median(skipped));
          entry.simplePolygonPctMedian = round2(median(group
              .filter((item) => item.stats)
              .map((item) => item.stats.simplePolygonPct)));
          entry.skippedPctOfSimpleMedian = round2(median(group
              .filter((item) => item.stats)
              .map((item) => item.stats.skippedPctOfSimple)));
        }
        summary[key] = entry;
      }

      const report = {
        probe: 'stroke-lod-benchmark',
        version: '1.0.0',
        date: new Date().toISOString(),
        secondsPerPhase: seconds,
        cycles,
        thresholds,
        phases,
        summary,
      };
      const json = JSON.stringify(report);
      window.__strokeLodReport = json;
      console.log(json);
      if (typeof copy === 'function') {
        try {
          copy(json);
          console.log('Copied JSON to clipboard.');
        } catch (error) {
          console.log('Use copy(__strokeLodReport).');
        }
      }
      return report;
    } finally {
      restore();
      benchmarkRunning = false;
    }
  }

  window.strokeLod = api;
  console.log('strokeLod ready; auto-running baseline vs lod<=20 ' +
    '(2 cycles x 12s per phase). If not in a fight, rerun: ' +
    'strokeLod.benchmark()');
  api.benchmark();
})();
