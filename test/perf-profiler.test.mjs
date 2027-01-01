import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const PROFILER_SOURCE = readFileSync(
    new URL('../scripts/arras-perf-profiler.js', import.meta.url), 'utf8');

function createEnvironment(options = {}) {
  let now = 0;
  let nextRafId = 1;
  const rafCallbacks = new Map();
  const timers = new Map();
  const documentListeners = new Map();
  const observers = [];
  let nativeFillCalls = 0;

  class MockContext2D {
    fill() {}
  }
  const originalFill = function() {
    nativeFillCalls++;
  };
  MockContext2D.prototype.fill = originalFill;

  class MockPerformanceObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      this.observed = null;
      observers.push(this);
    }
    observe(observed) {
      this.observed = observed;
    }
    disconnect() {
      this.disconnected = true;
    }
    deliver(entries) {
      this.callback({getEntries: () => entries});
    }
  }
  MockPerformanceObserver.supportedEntryTypes =
      options.longTasks ? ['longtask'] : [];

  const sandbox = {
    CanvasRenderingContext2D: MockContext2D,
    PerformanceObserver: MockPerformanceObserver,
    console: {
      log() {},
      warn() {},
    },
    document: {
      hidden: false,
      addEventListener(type, listener) {
        if (!documentListeners.has(type)) {
          documentListeners.set(type, new Set());
        }
        documentListeners.get(type).add(listener);
      },
      removeEventListener(type, listener) {
        const listeners = documentListeners.get(type);
        if (listeners) {
          listeners.delete(listener);
        }
      },
    },
    location: {host: 'arras.io'},
    navigator: {
      userAgent: 'mock-browser',
      hardwareConcurrency: 8,
    },
    performance: {
      now: () => now,
    },
    screen: {width: 1920, height: 1080},
    window: null,
  };
  sandbox.window = sandbox;
  sandbox.devicePixelRatio = 1;
  sandbox.requestAnimationFrame = (callback) => {
    const id = nextRafId++;
    rafCallbacks.set(id, callback);
    return id;
  };
  sandbox.cancelAnimationFrame = (id) => {
    rafCallbacks.delete(id);
  };
  sandbox.setTimeout = (callback, delay) => {
    const id = nextRafId++;
    timers.set(id, {callback, at: now + delay});
    return id;
  };
  sandbox.clearTimeout = (id) => {
    timers.delete(id);
  };

  vm.createContext(sandbox);
  vm.runInContext(PROFILER_SOURCE, sandbox, {
    filename: 'arras-perf-profiler.js',
  });

  function advanceTime(ms) {
    now += ms;
  }

  function fireAnimationFrame() {
    const callbacks = Array.from(rafCallbacks.values());
    rafCallbacks.clear();
    for (const callback of callbacks) {
      callback();
    }
  }

  function fireDueTimers() {
    for (const [id, timer] of Array.from(timers.entries())) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
  }

  function setHidden(hidden) {
    sandbox.document.hidden = hidden;
    const listeners = documentListeners.get('visibilitychange') || new Set();
    for (const listener of listeners) {
      listener();
    }
  }

  return {
    sandbox,
    MockContext2D,
    originalFill,
    observers,
    getNativeFillCalls: () => nativeFillCalls,
    advanceTime,
    fireAnimationFrame,
    fireDueTimers,
    setHidden,
  };
}

test('profiler records frame times, stalls, timer lag and canvas calls', () => {
  const env = createEnvironment();
  const {sandbox, MockContext2D} = env;

  env.advanceTime(16);
  env.fireAnimationFrame();
  env.advanceTime(16);
  env.fireAnimationFrame();
  env.advanceTime(16);
  env.fireAnimationFrame();

  MockContext2D.prototype.fill();
  MockContext2D.prototype.fill();
  MockContext2D.prototype.fill();

  env.advanceTime(62);
  env.fireDueTimers();
  env.advanceTime(238);
  env.fireAnimationFrame();
  env.fireDueTimers();

  const report = sandbox.arrasPerf.stop();

  assert.equal(report.frames.count, 3);
  assert.equal(report.frames.p50Ms, 16);
  assert.equal(report.frames.maxMs, 300);
  assert.equal(report.frames.activeFps, 8.62);
  assert.equal(report.frames.buckets['<=20'], 2);
  assert.equal(report.frames.buckets['250-500'], 1);
  assert.equal(report.frames.over['>=250ms'].count, 1);
  assert.equal(report.stalls.count, 1);
  assert.equal(report.stalls.worst[0].durationMs, 300);
  assert.equal(report.eventLoopLagMs.samples, 2);
  assert.equal(report.eventLoopLagMs.maxMs, 138);
  assert.equal(report.eventLoopLagMs.over100, 1);
  assert.equal(report.longTasks.supported, false);
  assert.equal(report.canvasCalls.instrumented, true);
  assert.equal(report.canvasCalls.counts.fill, 3);
  assert.equal(MockContext2D.prototype.fill, env.originalFill);
});

test('profiler excludes hidden time and resets frame and timer state', () => {
  const env = createEnvironment();
  const {sandbox, MockContext2D} = env;

  sandbox.arrasPerf.stop({silent: true});
  env.advanceTime(10);
  sandbox.arrasPerf.start({label: 'hidden-test', canvasCalls: false});
  env.advanceTime(16);
  env.fireAnimationFrame();
  env.setHidden(true);
  env.advanceTime(1000);
  env.setHidden(false);
  env.advanceTime(16);
  env.fireAnimationFrame();
  env.advanceTime(16);
  env.fireAnimationFrame();
  env.fireDueTimers();

  assert.equal(MockContext2D.prototype.fill, env.originalFill);
  MockContext2D.prototype.fill();

  const report = sandbox.arrasPerf.stop({silent: true});

  assert.equal(report.label, 'hidden-test');
  assert.equal(report.frames.count, 1);
  assert.equal(report.frames.p50Ms, 16);
  assert.equal(report.frames.maxMs, 16);
  assert.equal(report.stalls.count, 0);
  assert.equal(report.hiddenMs, 1000);
  assert.equal(report.activeMs, 48);
  assert.equal(report.frames.activeFps, 20.83);
  assert.equal(report.eventLoopLagMs, null);
  assert.equal(report.canvasCalls.instrumented, false);
  assert.equal(env.getNativeFillCalls(), 1);
  assert.equal(MockContext2D.prototype.fill, env.originalFill);
});

test('profiler ignores hidden callbacks and stop while hidden', () => {
  const env = createEnvironment();
  const {sandbox} = env;

  sandbox.arrasPerf.stop({silent: true});
  env.advanceTime(10);
  sandbox.arrasPerf.start({label: 'hidden-stop', canvasCalls: false});
  env.advanceTime(16);
  env.fireAnimationFrame();
  env.setHidden(true);
  env.advanceTime(500);
  env.fireAnimationFrame();
  env.fireDueTimers();

  const report = sandbox.arrasPerf.stop({silent: true});

  assert.equal(report.frames.count, 0);
  assert.equal(report.stalls.count, 0);
  assert.equal(report.hiddenMs, 500);
  assert.equal(report.activeMs, 16);
  assert.equal(report.eventLoopLagMs, null);
});

test('profiler ignores timer lag when started hidden', () => {
  const env = createEnvironment();
  const {sandbox} = env;

  sandbox.arrasPerf.stop({silent: true});
  sandbox.document.hidden = true;
  sandbox.arrasPerf.start({label: 'started-hidden', canvasCalls: false});
  env.advanceTime(100);
  env.fireDueTimers();

  const report = sandbox.arrasPerf.stop({silent: true});

  assert.equal(report.eventLoopLagMs, null);
  assert.equal(report.hiddenMs, 100);
  assert.equal(report.activeMs, 0);
});

test('profiler records long tasks when supported', () => {
  const env = createEnvironment({longTasks: true});

  assert.equal(env.observers.length, 1);
  const observer = env.observers[0];
  observer.deliver([
    {duration: 60},
    {duration: 120},
    {duration: 300},
  ]);

  const report = env.sandbox.arrasPerf.stop({silent: true});

  assert.equal(report.longTasks.supported, true);
  assert.equal(report.longTasks.count, 3);
  assert.equal(report.longTasks.totalMs, 480);
  assert.equal(report.longTasks.maxMs, 300);
  assert.equal(report.longTasks.over100, 2);
  assert.equal(report.longTasks.over250, 1);
  assert.equal(observer.observed.entryTypes.length, 1);
  assert.equal(observer.observed.entryTypes[0], 'longtask');
  assert.equal(observer.disconnected, true);
});
