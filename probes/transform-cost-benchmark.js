(() => {
  const ITERATIONS = 1000000;
  const SAMPLES = 5;

  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 600;
  const ctx = canvas.getContext('2d');

  const cache = {
    width: canvas.width,
    height: canvas.height,
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    e: 0,
    f: 0,
  };
  const caches = new WeakMap([[ctx, cache]]);
  let lastContext = null;
  let lastCache = null;
  let sink = 0;

  function directGetTransform(n) {
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < n; i++) {
      const matrix = ctx.getTransform();
      sum += matrix.a + matrix.b + matrix.c + matrix.d + matrix.e + matrix.f;
      sum += ctx.canvas.width === 800 ? 1 : 0;
    }
    const elapsed = performance.now() - start;
    sink += sum;
    return elapsed;
  }

  function cachedWeakMap(n) {
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < n; i++) {
      const entry = caches.get(ctx);
      if (entry.width !== ctx.canvas.width ||
          entry.height !== ctx.canvas.height) {
        entry.width = ctx.canvas.width;
        entry.height = ctx.canvas.height;
      }
      sum += entry.a + entry.b + entry.c + entry.d + entry.e + entry.f;
    }
    const elapsed = performance.now() - start;
    sink += sum;
    return elapsed;
  }

  function cachedFastPath(n) {
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < n; i++) {
      let entry;
      if (ctx === lastContext && lastCache) {
        entry = lastCache;
      } else {
        entry = caches.get(ctx);
        lastContext = ctx;
        lastCache = entry;
      }
      if (entry.width !== ctx.canvas.width ||
          entry.height !== ctx.canvas.height) {
        entry.width = ctx.canvas.width;
        entry.height = ctx.canvas.height;
      }
      sum += entry.a + entry.b + entry.c + entry.d + entry.e + entry.f;
    }
    const elapsed = performance.now() - start;
    sink += sum;
    return elapsed;
  }

  function median(values) {
    const sorted = [...values].sort((first, second) => first - second);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function report(name, samples) {
    const ms = median(samples);
    return {
      name,
      medianMs: Math.round(ms * 100) / 100,
      nsPerCall: Math.round((ms * 1000000 / ITERATIONS) * 10) / 10,
      samplesMs: samples.map((value) => Math.round(value * 100) / 100),
    };
  }

  directGetTransform(100000);
  cachedWeakMap(100000);
  cachedFastPath(100000);

  const directSamples = [];
  const weakMapSamples = [];
  const fastPathSamples = [];
  for (let sample = 0; sample < SAMPLES; sample++) {
    if (sample % 2 === 0) {
      directSamples.push(directGetTransform(ITERATIONS));
      weakMapSamples.push(cachedWeakMap(ITERATIONS));
      fastPathSamples.push(cachedFastPath(ITERATIONS));
    } else {
      fastPathSamples.push(cachedFastPath(ITERATIONS));
      weakMapSamples.push(cachedWeakMap(ITERATIONS));
      directSamples.push(directGetTransform(ITERATIONS));
    }
  }

  const direct = report('getTransform', directSamples);
  const weakMap = report('cachedWeakMap', weakMapSamples);
  const fastPath = report('cachedFastPath', fastPathSamples);
  const result = {
    probe: 'transform-cost-benchmark',
    version: '1.0.0',
    iterations: ITERATIONS,
    samples: SAMPLES,
    results: [direct, weakMap, fastPath],
    speedupWeakMap: direct.medianMs > 0 ?
      Math.round((direct.medianMs / weakMap.medianMs) * 100) / 100 : 0,
    speedupFastPath: direct.medianMs > 0 ?
      Math.round((direct.medianMs / fastPath.medianMs) * 100) / 100 : 0,
  };
  const json = JSON.stringify(result, null, 2);
  window.__transformCostBenchmarkReport = json;
  window.__transformCostBenchmarkSink = sink;
  console.log(result);
  if (typeof copy === 'function') {
    try {
      copy(json);
      console.log('Copied JSON to clipboard.');
    } catch (error) {
      console.log('Use copy(__transformCostBenchmarkReport).');
    }
  }
  return result;
})();
