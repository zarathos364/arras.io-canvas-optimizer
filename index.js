// ==UserScript==
// @name         arras.io canvas optimizer
// @namespace    https://github.com/zarathos364/arras.io-canvas-optimizer
// @version      0.0.1
// @description  Optimizes Canvas 2D rendering on arras.io via caching, state memoization, and draw-call reduction.
// @match        *://arras.io/*
// @run-at       document-start
// @grant        none
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/zarathos364/arras.io-canvas-optimizer/refs/heads/main/index.js
// @downloadURL  https://raw.githubusercontent.com/zarathos364/arras.io-canvas-optimizer/refs/heads/main/index.js
// ==/UserScript==

(() => {
  'use strict';

  // Tolerance so arcs with floating-point rounded angles still count as full
  // circles.
  const FULL_CIRCLE_RADIANS = Math.PI * 2 - 0.01;

  // Single power-of-two atlas texture, large enough for common sprites while
  // staying within safe GPU texture sizes.
  const ATLAS_SIZE = 2048;

  // Gap between shelf-packed sprites to avoid bilinear filtering bleed; each
  // sprite also keeps a 2px inner margin.
  const ATLAS_PADDING = 2;

  // Stroke width is stored as lineWidth/radius quantized to 1/16, so sprites
  // stay proportional when scaled and the cache key space stays bounded.
  const STROKE_RATIO_STEPS = 16;

  // Power-of-two radius buckets: the smallest bucket >= radius is used, so
  // growing entities do not force a new sprite every frame.
  const RADIUS_BUCKETS = [8, 16, 32, 64, 128];

  // Larger radii use the native canvas path.
  const MAX_CACHED_RADIUS = RADIUS_BUCKETS[RADIUS_BUCKETS.length - 1];

  // Properties the game assigns repeatedly per frame; cached per context and
  // invalidated on restore, reset and canvas resize.
  const CACHED_STATE_PROPS = [
    'fillStyle',
    'strokeStyle',
    'lineWidth',
    'globalAlpha',
    'lineJoin',
    'lineCap',
  ];

  /**
   * Any of these calls can change the current path after an arc, so the
   * circle fast path must be abandoned until the next beginPath() + arc().
   */
  const PATH_MUTATING_METHODS = [
    'moveTo',
    'lineTo',
    'rect',
    'roundRect',
    'ellipse',
    'arcTo',
    'quadraticCurveTo',
    'bezierCurveTo',
    'closePath',
  ];

  /** @typedef {{sx: number, sy: number, size: number, halfSize: number, bucketR: number}} AtlasSprite */

  /** @typedef {'none'|'empty'|'circle'|'other'} PathKind */

  /** @typedef {{kind: PathKind, x: number, y: number, r: number}} PathState */

  const proto = CanvasRenderingContext2D.prototype;
  const origBeginPath = proto.beginPath;
  const origArc = proto.arc;
  /**
   * Typed as variadic because checkJs rejects .call() on the DOM overloads.
   * @type {(this: CanvasRenderingContext2D, ...args: any[]) => void}
   */
  const origFill = proto.fill;
  /**
   * Typed as variadic because checkJs rejects .call() on the DOM overloads.
   * @type {(this: CanvasRenderingContext2D, ...args: any[]) => void}
   */
  const origStroke = proto.stroke;
  const origDrawImage = proto.drawImage;
  const origRestore = proto.restore;
  const origGetLineDash = proto.getLineDash;
  const origGetContext = HTMLCanvasElement.prototype.getContext;

  /** @type {!Map<string, !AtlasSprite>} */
  const spriteCache = new Map();

  /** @type {!WeakMap<!CanvasRenderingContext2D, !Object<string, *>>} */
  const stateCache = new WeakMap();

  /** @type {!WeakMap<!CanvasRenderingContext2D, !PathState>} */
  const pathState = new WeakMap();

  /** @type {!WeakMap<!HTMLCanvasElement, !Set<!CanvasRenderingContext2D>>} */
  const canvasContexts = new WeakMap();

  /** @type {?HTMLCanvasElement} */
  let atlasCanvas = null;

  /** @type {?CanvasRenderingContext2D} */
  let atlasCtx = null;

  let atlasX = 0;
  let atlasY = 0;
  let shelfHeight = 0;
  let atlasFull = false;

  /**
   * Lazily initializes the single offscreen texture atlas.
   *
   * @return {!CanvasRenderingContext2D}
   */
  function ensureAtlas() {
    if (atlasCanvas && atlasCtx) {
      return atlasCtx;
    }
    atlasCanvas = document.createElement('canvas');
    atlasCanvas.width = ATLAS_SIZE;
    atlasCanvas.height = ATLAS_SIZE;
    atlasCtx = /** @type {!CanvasRenderingContext2D} */ (
      atlasCanvas.getContext('2d'));
    return atlasCtx;
  }

  /**
   * Returns the smallest power-of-2 bucket >= radius, or 0 if out of range.
   *
   * @param {number} radius
   * @return {number}
   */
  function pickRadiusBucket(radius) {
    for (let i = 0; i < RADIUS_BUCKETS.length; i++) {
      if (radius <= RADIUS_BUCKETS[i]) {
        return RADIUS_BUCKETS[i];
      }
    }
    return 0;
  }

  /**
   * Returns the mutable path state object for a context, creating it once.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @return {!PathState}
   */
  function getPathState(ctx) {
    let state = pathState.get(ctx);
    if (!state) {
      state = {kind: 'none', x: 0, y: 0, r: 0};
      pathState.set(ctx, state);
    }
    return state;
  }

  /**
   * Marks the tracked current path as no longer a plain isolated circle.
   *
   * @param {!CanvasRenderingContext2D} ctx
   */
  function invalidateCirclePath(ctx) {
    const state = pathState.get(ctx);
    if (state) {
      state.kind = 'other';
    }
  }

  /**
   * Drops all cached state after operations that reset a context externally.
   *
   * @param {!CanvasRenderingContext2D} ctx
   */
  function resetContextTracking(ctx) {
    stateCache.delete(ctx);
    const state = pathState.get(ctx);
    if (state) {
      state.kind = 'none';
    }
  }

  /**
   * Locks shadowBlur to 0 to avoid expensive Canvas 2D blur passes.
   */
  function installShadowBlurHook() {
    Object.defineProperty(proto, 'shadowBlur', {
      get() {
        return 0;
      },
      set() {},
      configurable: true,
    });
  }

  /**
   * Caches selected context properties per instance to skip redundant sets.
   */
  function installStateCacheHooks() {
    for (const prop of CACHED_STATE_PROPS) {
      const desc = Object.getOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.get || !desc.set) {
        continue;
      }
      const getter = desc.get;
      const setter = desc.set;

      Object.defineProperty(proto, prop, {
        get() {
          return getter.call(this);
        },
        set(value) {
          let state = stateCache.get(this);
          if (!state) {
            state = /** @type {!Object<string, *>} */ (Object.create(null));
            stateCache.set(this, state);
          }
          if (state[prop] === value) {
            return;
          }
          state[prop] = value;
          setter.call(this, value);
        },
        configurable: true,
      });
    }
  }

  /**
   * Packs and renders a circle sprite into the shared texture atlas.
   *
   * The atlas is never cleared mid-frame. Once it is full, new sprites are
   * rejected and callers fall back to the native canvas path, which avoids
   * repacking the whole atlas on every frame when the working set is too big.
   *
   * @param {'f'|'s'} mode 'f' for fill or 's' for stroke.
   * @param {number} bucketR Bucket radius in pixels.
   * @param {string} color CSS fill or stroke color.
   * @param {number} atlasLineWidth Scaled stroke width inside the atlas.
   * @param {!CanvasLineCap} lineCap Stroke line cap used for stroke sprites.
   * @param {!CanvasLineJoin} lineJoin Stroke line join used for stroke sprites.
   * @return {?AtlasSprite}
   */
  function packCircleSprite(
      mode, bucketR, color, atlasLineWidth, lineCap, lineJoin) {
    const ctx = ensureAtlas();
    const halfSize = Math.ceil(bucketR + atlasLineWidth) + 2;
    const size = halfSize * 2;
    if (size > ATLAS_SIZE) {
      return null;
    }

    let sx = atlasX;
    let sy = atlasY;
    let shelf = shelfHeight;
    if (sx + size + ATLAS_PADDING > ATLAS_SIZE) {
      sx = 0;
      sy += shelf + ATLAS_PADDING;
      shelf = 0;
    }
    if (sy + size + ATLAS_PADDING > ATLAS_SIZE) {
      atlasFull = true;
      return null;
    }

    atlasX = sx + size + ATLAS_PADDING;
    atlasY = sy;
    shelfHeight = Math.max(shelf, size);

    const cx = sx + halfSize;
    const cy = sy + halfSize;
    origBeginPath.call(ctx);
    origArc.call(ctx, cx, cy, bucketR, 0, Math.PI * 2);

    if (mode === 'f') {
      ctx.fillStyle = color;
      origFill.call(ctx);
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = atlasLineWidth;
      ctx.lineCap = lineCap;
      ctx.lineJoin = lineJoin;
      origStroke.call(ctx);
    }

    return {sx, sy, size, halfSize, bucketR};
  }

  /**
   * Retrieves a cached atlas sprite or packs a new one if absent.
   *
   * @param {'f'|'s'} mode 'f' for fill or 's' for stroke.
   * @param {number} radius Circle radius in pixels.
   * @param {string} color CSS fill or stroke color.
   * @param {number} lineWidth Stroke width in pixels (stroke mode only).
   * @param {!CanvasLineCap} lineCap Stroke line cap (stroke mode only).
   * @param {!CanvasLineJoin} lineJoin Stroke line join (stroke mode only).
   * @return {?AtlasSprite}
   */
  function getOrCreateAtlasSprite(
      mode, radius, color, lineWidth = 0, lineCap = 'butt',
      lineJoin = 'miter') {
    const bucketR = pickRadiusBucket(radius);
    if (bucketR === 0) {
      return null;
    }

    let quantizedRatio = 0;
    if (mode === 's') {
      if (!Number.isFinite(lineWidth) || lineWidth <= 0) {
        return null;
      }
      quantizedRatio =
          Math.round((lineWidth / radius) * STROKE_RATIO_STEPS) /
          STROKE_RATIO_STEPS;
      if (quantizedRatio <= 0) {
        return null;
      }
    }

    const key = mode === 's' ?
        `${mode}|${bucketR}|${quantizedRatio}|${lineCap}|${lineJoin}|${color}` :
        `${mode}|${bucketR}|${color}`;

    const existing = spriteCache.get(key);
    if (existing) {
      return existing;
    }
    if (atlasFull) {
      return null;
    }

    const atlasLineWidth = mode === 's' ? quantizedRatio * bucketR : 0;
    const sprite = packCircleSprite(
        mode, bucketR, color, atlasLineWidth, lineCap, lineJoin);
    if (sprite) {
      spriteCache.set(key, sprite);
    }
    return sprite;
  }

  /**
   * Draws a cached atlas sprite scaled to the target circle radius.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {!AtlasSprite} sprite
   * @param {number} x
   * @param {number} y
   * @param {number} r
   */
  function blitAtlasSprite(ctx, sprite, x, y, r) {
    if (!atlasCanvas) {
      return;
    }
    const scale = r / sprite.bucketR;
    const drawHalf = sprite.halfSize * scale;
    const drawSize = sprite.size * scale;
    origDrawImage.call(
        ctx,
        atlasCanvas,
        sprite.sx,
        sprite.sy,
        sprite.size,
        sprite.size,
        x - drawHalf,
        y - drawHalf,
        drawSize,
        drawSize);
  }

  /**
   * Wraps a path-mutating method so calling it invalidates the circle path.
   *
   * @param {(...args: any[]) => any} original
   * @return {(this: CanvasRenderingContext2D, ...args: any[]) => any}
   */
  function createPathInvalidationHook(original) {
    return function(...args) {
      invalidateCirclePath(this);
      return original.apply(this, args);
    };
  }

  /**
   * Invalidates the circle fast path when other path methods are called.
   */
  function installPathInvalidationHooks() {
    const methods = /** @type {!Object<string, *>} */ (proto);
    for (const name of PATH_MUTATING_METHODS) {
      const original = methods[name];
      if (typeof original !== 'function') {
        continue;
      }
      methods[name] = createPathInvalidationHook(original);
    }
  }

  /**
   * Replaces isolated beginPath -> arc -> fill/stroke sequences with atlas
   * drawImage blits.
   */
  function installCircleSpriteCacheHooks() {
    proto.beginPath = function() {
      const state = getPathState(this);
      state.kind = 'empty';
      return origBeginPath.call(this);
    };

    proto.arc = function(x, y, radius, startAngle, endAngle, ccw) {
      const state = getPathState(this);
      const isFullCircle = Math.abs(endAngle - startAngle) >=
          FULL_CIRCLE_RADIANS;
      const isCacheableSize = radius >= 1 && radius <= MAX_CACHED_RADIUS;

      if (state.kind === 'empty' && isFullCircle && isCacheableSize) {
        state.kind = 'circle';
        state.x = x;
        state.y = y;
        state.r = radius;
      } else {
        state.kind = 'other';
      }
      return origArc.call(this, x, y, radius, startAngle, endAngle, ccw);
    };

    // checkJs types rest params against fill/stroke overloads, so these hooks
    // read `arguments` directly.
    proto.fill = function() {
      const state = pathState.get(this);
      if (state && state.kind === 'circle' && arguments.length === 0) {
        const color = this.fillStyle;
        if (typeof color === 'string') {
          const sprite = getOrCreateAtlasSprite('f', state.r, color);
          if (sprite) {
            blitAtlasSprite(this, sprite, state.x, state.y, state.r);
            return;
          }
        }
      }
      return Reflect.apply(origFill, this, arguments);
    };

    proto.stroke = function() {
      const state = pathState.get(this);
      if (state && state.kind === 'circle' && arguments.length === 0 &&
          origGetLineDash.call(this).length === 0) {
        const color = this.strokeStyle;
        if (typeof color === 'string') {
          const sprite = getOrCreateAtlasSprite(
              's', state.r, color, this.lineWidth, this.lineCap, this.lineJoin);
          if (sprite) {
            blitAtlasSprite(this, sprite, state.x, state.y, state.r);
            return;
          }
        }
      }
      return Reflect.apply(origStroke, this, arguments);
    };
  }

  /**
   * Invalidates cached state when ctx.restore(), ctx.reset() or canvas
   * resizing resets the underlying context state.
   */
  function installContextResetHooks() {
    proto.restore = function() {
      stateCache.delete(this);
      return origRestore.call(this);
    };

    if (typeof proto.reset === 'function') {
      const origReset = proto.reset;
      proto.reset = function() {
        resetContextTracking(this);
        return origReset.call(this);
      };
    }

    for (const prop of ['width', 'height']) {
      const desc =
          Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, prop);
      if (!desc || !desc.get || !desc.set) {
        continue;
      }
      const getter = desc.get;
      const setter = desc.set;
      Object.defineProperty(HTMLCanvasElement.prototype, prop, {
        get() {
          return getter.call(this);
        },
        set(value) {
          setter.call(this, value);
          const contexts = canvasContexts.get(this);
          if (!contexts) {
            return;
          }
          for (const ctx of contexts) {
            resetContextTracking(ctx);
          }
        },
        configurable: true,
      });
    }
  }

  /**
   * Records which contexts belong to each canvas so resizing can invalidate
   * their cached state.
   */
  function installCanvasContextTracking() {
    /**
     * @this {!HTMLCanvasElement}
     * @param {...*} args
     * @return {*}
     */
    const getContextHook = function(...args) {
      const ctx = Reflect.apply(origGetContext, this, args);
      if (ctx && args[0] === '2d') {
        let contexts = canvasContexts.get(this);
        if (!contexts) {
          contexts = new Set();
          canvasContexts.set(this, contexts);
        }
        contexts.add(/** @type {!CanvasRenderingContext2D} */ (ctx));
      }
      return ctx;
    };
    HTMLCanvasElement.prototype.getContext =
        /** @type {typeof origGetContext} */ (getContextHook);
  }

  installShadowBlurHook();
  installStateCacheHooks();
  installPathInvalidationHooks();
  installCircleSpriteCacheHooks();
  installContextResetHooks();
  installCanvasContextTracking();
})();
