// arras-perf-profiler.js
// Paste this entire file into the browser console (DevTools) with the game open.
// Measures FPS/frame times, stalls, long tasks, event loop lag and Canvas 2D calls.
//
// Console usage:
//   arrasPerf.stop()                       -> stops, prints and tries to copy the JSON
//   arrasPerf.start({label: 'no-script'})  -> starts a new labeled measurement
//   arrasPerf.start({canvasCalls: false})  -> measures without instrumenting Canvas 2D
//   copy(__arrasPerfReport)                -> copies the last JSON manually

(() => {
  'use strict';

  const PROFILER_NAME = 'arras-perf-profiler';
  const PROFILER_VERSION = '1.0.0';
  const STALL_THRESHOLD_MS = 250;
  const TIMER_INTERVAL_MS = 100;
  const FRAME_THRESHOLDS_MS = [50, 100, 250, 500, 1000];
  const CANVAS_METHODS = [
    'beginPath',
    'arc',
    'fill',
    'stroke',
    'drawImage',
    'fillRect',
    'strokeRect',
    'clearRect',
    'fillText',
    'strokeText',
    'save',
    'restore',
  ];

  let session = null;
  let lastReport = null;

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function percentile(sorted, percent) {
    if (sorted.length === 0) {
      return 0;
    }
    const index = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1));
    return sorted[index];
  }

  function readEnvironment() {
    return {
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency || null,
      deviceMemoryGB: navigator.deviceMemory || null,
      screen: `${screen.width}x${screen.height}@${window.devicePixelRatio || 1}`,
      host: location.host,
    };
  }

  function readMemory() {
    const memory = performance.memory;
    if (!memory) {
      return null;
    }
    return {
      usedJSHeapMB: round2(memory.usedJSHeapSize / 1048576),
      totalJSHeapMB: round2(memory.totalJSHeapSize / 1048576),
      limitMB: round2(memory.jsHeapSizeLimit / 1048576),
    };
  }

  function installCanvasCounters(counts) {
    const proto = CanvasRenderingContext2D.prototype;
    const originals = {};
    for (const name of CANVAS_METHODS) {
      const original = proto[name];
      if (typeof original !== 'function') {
        continue;
      }
      originals[name] = original;
      proto[name] = function() {
        counts[name] = (counts[name] || 0) + 1;
        return original.apply(this, arguments);
      };
    }
    return originals;
  }

  function restoreCanvasCounters(originals) {
    const proto = CanvasRenderingContext2D.prototype;
    for (const name of Object.keys(originals)) {
      proto[name] = originals[name];
    }
  }

  function startLongTaskObserver(container) {
    if (typeof PerformanceObserver !== 'function') {
      return null;
    }
    const supportedEntryTypes = PerformanceObserver.supportedEntryTypes || [];
    if (supportedEntryTypes.indexOf('longtask') === -1) {
      return null;
    }
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          container.count++;
          container.totalMs += entry.duration;
          if (entry.duration > container.maxMs) {
            container.maxMs = entry.duration;
          }
          if (entry.duration >= 100) {
            container.over100++;
          }
          if (entry.duration >= 250) {
            container.over250++;
          }
        }
      });
      observer.observe({entryTypes: ['longtask']});
      container.supported = true;
      return observer;
    } catch (error) {
      return null;
    }
  }

  function onVisibilityChange() {
    if (!session || !session.running) {
      return;
    }
    const current = session;
    const now = performance.now();
    current.visibilityChanges++;
    if (document.hidden) {
      if (!current.hidden) {
        current.hidden = true;
        current.hiddenStart = now;
      }
    } else if (current.hidden) {
      if (current.hiddenStart !== null) {
        current.hiddenMs += now - current.hiddenStart;
      }
      current.hidden = false;
      current.hiddenStart = null;
    }
    current.lastFrameTime = null;
    current.timerExpected = null;
  }

  function onAnimationFrame() {
    if (!session || !session.running) {
      return;
    }
    const current = session;
    const now = performance.now();
    if (document.hidden) {
      current.lastFrameTime = null;
    } else {
      if (current.lastFrameTime !== null) {
        const interval = now - current.lastFrameTime;
        if (interval > 0) {
          current.frameIntervals.push(interval);
          if (interval >= STALL_THRESHOLD_MS) {
            current.stalls.push({
              atMs: round2(now - current.startTime),
              durationMs: round2(interval),
            });
          }
        }
      }
      current.lastFrameTime = now;
    }
    current.rafId = requestAnimationFrame(onAnimationFrame);
  }

  function onTimerTick() {
    if (!session || !session.running) {
      return;
    }
    const current = session;
    const now = performance.now();
    if (!document.hidden && current.timerExpected !== null) {
      const lag = now - current.timerExpected;
      current.timerLags.push(Math.max(0, lag));
    }
    current.timerExpected = document.hidden ? null : now + TIMER_INTERVAL_MS;
    current.timerId = setTimeout(onTimerTick, TIMER_INTERVAL_MS);
  }

  function buildReport(current, endTime) {
    let hiddenMs = current.hiddenMs;
    if (current.hidden && current.hiddenStart !== null) {
      hiddenMs += endTime - current.hiddenStart;
    }
    const durationMs = endTime - current.startTime;
    const activeMs = Math.max(0, durationMs - hiddenMs);
    const activeSeconds = activeMs / 1000;
    const activeMinutes = activeMs / 60000;

    const intervals = current.frameIntervals.slice().sort((a, b) => a - b);
    const frameCount = intervals.length;
    let intervalSum = 0;
    for (const value of intervals) {
      intervalSum += value;
    }

    const buckets = {
      '<=20': 0,
      '20-34': 0,
      '34-50': 0,
      '50-100': 0,
      '100-250': 0,
      '250-500': 0,
      '500-1000': 0,
      '>1000': 0,
    };
    for (const value of intervals) {
      if (value <= 20) {
        buckets['<=20']++;
      } else if (value <= 34) {
        buckets['20-34']++;
      } else if (value <= 50) {
        buckets['34-50']++;
      } else if (value <= 100) {
        buckets['50-100']++;
      } else if (value <= 250) {
        buckets['100-250']++;
      } else if (value <= 500) {
        buckets['250-500']++;
      } else if (value <= 1000) {
        buckets['500-1000']++;
      } else {
        buckets['>1000']++;
      }
    }

    const over = {};
    for (const threshold of FRAME_THRESHOLDS_MS) {
      let count = 0;
      for (const value of intervals) {
        if (value >= threshold) {
          count++;
        }
      }
      over[`>=${threshold}ms`] = {
        count,
        perMinute: activeMinutes > 0 ? round2(count / activeMinutes) : 0,
      };
    }

    const worstStalls = current.stalls
        .slice()
        .sort((a, b) => b.durationMs - a.durationMs)
        .slice(0, 15);

    const lags = current.timerLags.slice().sort((a, b) => a - b);
    let eventLoopLagMs = null;
    if (lags.length > 0) {
      let over100 = 0;
      let over250 = 0;
      for (const lag of lags) {
        if (lag >= 100) {
          over100++;
        }
        if (lag >= 250) {
          over250++;
        }
      }
      eventLoopLagMs = {
        samples: lags.length,
        p50Ms: round2(percentile(lags, 50)),
        p95Ms: round2(percentile(lags, 95)),
        p99Ms: round2(percentile(lags, 99)),
        maxMs: round2(lags[lags.length - 1]),
        over100,
        over250,
      };
    }

    const longTasks = {
      supported: current.longTasks.supported,
      count: current.longTasks.count,
      totalMs: round2(current.longTasks.totalMs),
      maxMs: round2(current.longTasks.maxMs),
      over100: current.longTasks.over100,
      over250: current.longTasks.over250,
    };

    const canvasCalls = {instrumented: Boolean(current.canvasOriginals)};
    if (current.canvasOriginals) {
      const counts = {};
      const perSecond = {};
      for (const name of Object.keys(current.canvasCounts)) {
        const count = current.canvasCounts[name];
        if (!count) {
          continue;
        }
        counts[name] = count;
        perSecond[name] = activeSeconds > 0 ? round2(count / activeSeconds) : 0;
      }
      canvasCalls.counts = counts;
      canvasCalls.perSecond = perSecond;
    }

    const memoryEnd = readMemory();
    const memory = current.memoryStart || memoryEnd ?
      {start: current.memoryStart, end: memoryEnd} :
      null;

    return {
      profiler: PROFILER_NAME,
      version: PROFILER_VERSION,
      label: current.options.label,
      startedAt: current.startedAt,
      stoppedAt: new Date().toISOString(),
      durationMs: round2(durationMs),
      activeMs: round2(activeMs),
      hiddenMs: round2(hiddenMs),
      visibilityChanges: current.visibilityChanges,
      environment: current.environment,
      frames: {
        count: frameCount,
        activeFps: activeSeconds > 0 ? round2(frameCount / activeSeconds) : 0,
        meanMs: frameCount > 0 ? round2(intervalSum / frameCount) : 0,
        p50Ms: round2(percentile(intervals, 50)),
        p90Ms: round2(percentile(intervals, 90)),
        p95Ms: round2(percentile(intervals, 95)),
        p99Ms: round2(percentile(intervals, 99)),
        maxMs: frameCount > 0 ? round2(intervals[frameCount - 1]) : 0,
        buckets,
        over,
      },
      stalls: {
        thresholdMs: STALL_THRESHOLD_MS,
        count: current.stalls.length,
        perMinute: activeMinutes > 0 ?
          round2(current.stalls.length / activeMinutes) :
          0,
        worst: worstStalls,
      },
      eventLoopLagMs,
      longTasks,
      canvasCalls,
      memory,
    };
  }

  function printSummary(report) {
    const frames = report.frames;
    const label = report.label || 'arras-perf';
    console.log(
        `[${label}] ${round2(report.activeMs / 1000)}s active ` +
        `(${round2(report.durationMs / 1000)}s total, ` +
        `${round2(report.hiddenMs / 1000)}s hidden)`);
    console.log(
        `Active FPS: ${frames.activeFps} | frames: ${frames.count} | ` +
        `p50 ${frames.p50Ms}ms p95 ${frames.p95Ms}ms ` +
        `p99 ${frames.p99Ms}ms max ${frames.maxMs}ms`);
    console.log(
        `Stalls >=${STALL_THRESHOLD_MS}ms: ${report.stalls.count} ` +
        `(${report.stalls.perMinute}/min)`);
    if (report.eventLoopLagMs) {
      console.log(
          `Event loop lag: p95 ${report.eventLoopLagMs.p95Ms}ms ` +
          `max ${report.eventLoopLagMs.maxMs}ms`);
    }
    console.log(
        'Long tasks: ' +
        (report.longTasks.supported ?
          `${report.longTasks.count} (max ${report.longTasks.maxMs}ms)` :
          'not supported'));
    if (report.canvasCalls.instrumented) {
      console.log('Canvas calls/s:', report.canvasCalls.perSecond);
    }
  }

  function start(options) {
    const opts = options || {};
    if (session && session.running) {
      stop({silent: true});
    }

    const settings = {
      label: typeof opts.label === 'string' ? opts.label : null,
      canvasCalls: opts.canvasCalls !== false,
    };
    const startTime = performance.now();
    const longTasks = {
      supported: false,
      count: 0,
      totalMs: 0,
      maxMs: 0,
      over100: 0,
      over250: 0,
    };
    const newSession = {
      running: true,
      startTime,
      startedAt: new Date().toISOString(),
      options: settings,
      frameIntervals: [],
      stalls: [],
      lastFrameTime: null,
      hidden: document.hidden,
      hiddenStart: document.hidden ? startTime : null,
      hiddenMs: 0,
      visibilityChanges: 0,
      timerLags: [],
      timerId: null,
      timerExpected: null,
      rafId: null,
      longTasks,
      longTaskObserver: null,
      canvasCounts: {},
      canvasOriginals: null,
      environment: readEnvironment(),
      memoryStart: readMemory(),
    };

    session = newSession;
    if (settings.canvasCalls) {
      newSession.canvasOriginals =
          installCanvasCounters(newSession.canvasCounts);
    }
    newSession.longTaskObserver = startLongTaskObserver(longTasks);
    document.addEventListener('visibilitychange', onVisibilityChange);
    newSession.rafId = requestAnimationFrame(onAnimationFrame);
    newSession.timerExpected = startTime + TIMER_INTERVAL_MS;
    newSession.timerId = setTimeout(onTimerTick, TIMER_INTERVAL_MS);
  }

  function stop(options) {
    const opts = options || {};
    if (!session || !session.running) {
      if (!opts.silent) {
        console.warn('arrasPerf: no active measurement.');
      }
      return lastReport;
    }

    const current = session;
    const endTime = performance.now();
    current.running = false;
    cancelAnimationFrame(current.rafId);
    clearTimeout(current.timerId);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (current.longTaskObserver) {
      try {
        current.longTaskObserver.disconnect();
      } catch (error) {
        // Ignore failures while disconnecting the observer.
      }
    }
    if (current.canvasOriginals) {
      restoreCanvasCounters(current.canvasOriginals);
    }

    const report = buildReport(current, endTime);
    session = null;
    lastReport = report;

    if (!opts.silent) {
      const json = JSON.stringify(report);
      window.__arrasPerfReport = json;
      printSummary(report);
      if (typeof copy === 'function') {
        try {
          copy(json);
          console.log('JSON copied to the clipboard.');
        } catch (error) {
          console.log('Could not copy; use copy(__arrasPerfReport).');
        }
      }
      console.log(json);
    }
    return report;
  }

  const api = {start, stop};
  const previous = window.arrasPerf;
  if (previous && previous !== api && typeof previous.stop === 'function') {
    try {
      previous.stop({silent: true});
    } catch (error) {
      // Ignore a broken previous instance.
    }
  }
  window.arrasPerf = api;
  api.start();
  console.log(
      'arrasPerf active. Interact with the game and run arrasPerf.stop() to stop.');
})();
