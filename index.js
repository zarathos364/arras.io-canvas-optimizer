// ==UserScript==
// @name         arras.io canvas optimizer
// @namespace    https://github.com/zarathos364/arras.io-canvas-optimizer
// @version      0.0.5
// @description  Experimental Canvas 2D optimization userscript for arras.io.
// @match        *://arras.io/*
// @run-at       document-start
// @grant        none
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/zarathos364/arras.io-canvas-optimizer/refs/heads/main/index.js
// @downloadURL  https://raw.githubusercontent.com/zarathos364/arras.io-canvas-optimizer/refs/heads/main/index.js
// ==/UserScript==

(() => {
  'use strict';

  const proto = CanvasRenderingContext2D.prototype;
  const globalScope = /** @type {*} */ (globalThis);

  // ==========================================================================
  // Configuration
  // ==========================================================================

  const config = {
    offscreenCulling: true,
    drawImageCache: true,
  };
  globalScope.ARRAS_CANVAS_OPTIMIZER_CONFIG = config;

  // ==========================================================================
  // Offscreen culling
  // ==========================================================================

  /** @typedef {'empty'|'known'|'unknown'} PathKind */

  /** @typedef {!HTMLCanvasElement|!OffscreenCanvas} CanvasLike */

  /** @typedef {{kind: !PathKind, hasCurrentPoint: boolean, minX: number, minY: number, maxX: number, maxY: number}} PathTrack */

  /** @typedef {{a: number, b: number, c: number, d: number, e: number, f: number, width: number, height: number, valid: boolean, canvas: ?CanvasLike}} TransformCache */

  const TRANSFORM_INVALIDATING_METHODS = [
    'setTransform',
    'resetTransform',
    'transform',
    'translate',
    'scale',
    'rotate',
    'restore',
  ];

  /** @type {!WeakMap<!CanvasRenderingContext2D, !PathTrack>} */
  const pathTracks = new WeakMap();

  /** @type {!WeakMap<!CanvasRenderingContext2D, !TransformCache>} */
  const transformCaches = new WeakMap();

  /** @type {?CanvasRenderingContext2D} */
  let lastPathContext = null;

  /** @type {?PathTrack} */
  let lastPathTrack = null;

  /** @type {!PathTrack} */
  const EMPTY_PATH_TRACK = {
    kind: 'empty',
    hasCurrentPoint: false,
    minX: 0,
    minY: 0,
    maxX: 0,
    maxY: 0,
  };

  /**
   * @return {!PathTrack}
   */
  function createPathTrack() {
    return {...EMPTY_PATH_TRACK};
  }

  /**
   * @param {!PathTrack} track
   */
  function resetPathTrack(track) {
    Object.assign(track, EMPTY_PATH_TRACK);
  }

  /**
   * @param {!CanvasRenderingContext2D} ctx
   * @return {!PathTrack}
   */
  function getPathTrack(ctx) {
    if (ctx === lastPathContext && lastPathTrack) {
      return lastPathTrack;
    }
    let track = pathTracks.get(ctx);
    if (!track) {
      track = createPathTrack();
      pathTracks.set(ctx, track);
    }
    lastPathContext = ctx;
    lastPathTrack = track;
    return track;
  }

  /**
   * Returns null while culling is disabled, and invalidates any existing track
   * so geometry drawn during the disabled period cannot be culled later.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @return {?PathTrack}
   */
  function getWritablePathTrack(ctx) {
    if (!config.offscreenCulling) {
      const track = pathTracks.get(ctx);
      if (track) {
        track.kind = 'unknown';
      }
      return null;
    }
    return getPathTrack(ctx);
  }

  /**
   * Resets the current path track; while culling is disabled, existing
   * tracking is invalidated instead of recording untracked geometry.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/beginPath
   */
  function resetPathForNewPath(ctx) {
    if (!config.offscreenCulling) {
      const track = pathTracks.get(ctx);
      if (track) {
        resetPathTrack(track);
      }
      return;
    }
    resetPathTrack(getPathTrack(ctx));
  }

  /**
   * Widens the tracked bounds, or marks them unknown if a coordinate is not
   * finite or the path already contains untracked geometry.
   *
   * @param {!PathTrack} track
   * @param {number} minX
   * @param {number} minY
   * @param {number} maxX
   * @param {number} maxY
   */
  function addPathBounds(track, minX, minY, maxX, maxY) {
    if (track.kind === 'unknown') {
      return;
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY) ||
        !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      track.kind = 'unknown';
      return;
    }
    if (track.kind === 'empty') {
      track.kind = 'known';
      track.minX = minX;
      track.minY = minY;
      track.maxX = maxX;
      track.maxY = maxY;
      return;
    }
    track.minX = Math.min(track.minX, minX);
    track.minY = Math.min(track.minY, minY);
    track.maxX = Math.max(track.maxX, maxX);
    track.maxY = Math.max(track.maxY, maxY);
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   */
  function addPathPoint(track, x, y) {
    addPathBounds(track, x, y, x, y);
  }

  /**
   * Geometry that depends on the current point needs a known start point.
   * Without one, the implicit start is left untracked.
   *
   * @param {!PathTrack} track
   * @return {boolean}
   */
  function canExtendKnownPath(track) {
    if (track.kind === 'unknown') {
      return false;
    }
    if (!track.hasCurrentPoint) {
      track.kind = 'unknown';
      return false;
    }
    return true;
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   */
  function recordMoveTo(track, x, y) {
    track.hasCurrentPoint = true;
    addPathPoint(track, x, y);
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   */
  function recordLineTo(track, x, y) {
    if (!canExtendKnownPath(track)) {
      return;
    }
    addPathPoint(track, x, y);
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   * @param {number} width
   * @param {number} height
   */
  function recordRect(track, x, y, width, height) {
    const right = x + width;
    const bottom = y + height;
    addPathBounds(
        track,
        Math.min(x, right),
        Math.min(y, bottom),
        Math.max(x, right),
        Math.max(y, bottom));
    track.hasCurrentPoint = true;
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   */
  function recordArc(track, x, y, radius) {
    const extent = Math.abs(radius);
    addPathBounds(track, x - extent, y - extent, x + extent, y + extent);
    track.hasCurrentPoint = true;
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   * @param {number} radiusX
   * @param {number} radiusY
   */
  function recordEllipse(track, x, y, radiusX, radiusY) {
    const extent = Math.max(Math.abs(radiusX), Math.abs(radiusY));
    addPathBounds(track, x - extent, y - extent, x + extent, y + extent);
    track.hasCurrentPoint = true;
  }

  /**
   * Returns the cached transform for a context, refreshing it after resize or
   * transform mutations. The canvas reference is stored for cache
   * invalidation callers that already performed a bounds check.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @return {!TransformCache}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/getTransform
   */
  function getCachedTransform(ctx) {
    const canvas = ctx.canvas;
    const width = canvas.width;
    const height = canvas.height;
    let cache = transformCaches.get(ctx);
    if (!cache) {
      cache = {
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        width,
        height,
        valid: false,
        canvas,
      };
      transformCaches.set(ctx, cache);
    } else if (cache.width !== width || cache.height !== height) {
      // Dimension changes detect resize; same-value width/height assignments
      // also reset the native context but are not observable from the context.
      cache.width = width;
      cache.height = height;
      cache.valid = false;
      const track = pathTracks.get(ctx);
      if (track) {
        resetPathTrack(track);
      }
    }
    cache.canvas = canvas;
    if (!cache.valid) {
      const matrix = ctx.getTransform();
      cache.a = matrix.a;
      cache.b = matrix.b;
      cache.c = matrix.c;
      cache.d = matrix.d;
      cache.e = matrix.e;
      cache.f = matrix.f;
      cache.valid = true;
    }
    return cache;
  }

  /**
   * Marks a cached transform stale after a transform mutation.
   *
   * @param {!CanvasRenderingContext2D} ctx
   */
  function invalidateTransform(ctx) {
    const cache = transformCaches.get(ctx);
    if (cache) {
      cache.valid = false;
    }
  }

  /**
   * Allocation-free offscreen check for user-space bounds.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {number} minX
   * @param {number} minY
   * @param {number} maxX
   * @param {number} maxY
   * @param {number} margin User-space padding around the bounds.
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Transformations
   */
  function isOffscreenBounds(ctx, minX, minY, maxX, maxY, margin) {
    const cache = getCachedTransform(ctx);
    const a = cache.a;
    const b = cache.b;
    const c = cache.c;
    const d = cache.d;
    const e = cache.e;
    const f = cache.f;
    const left = minX - margin;
    const top = minY - margin;
    const right = maxX + margin;
    const bottom = maxY + margin;

    const x0 = a * left + c * top + e;
    const x1 = a * right + c * top + e;
    const x2 = a * left + c * bottom + e;
    const x3 = a * right + c * bottom + e;
    if (Math.max(x0, x1, x2, x3) < 0 ||
        Math.min(x0, x1, x2, x3) > cache.width) {
      return true;
    }

    const y0 = b * left + d * top + f;
    const y1 = b * right + d * top + f;
    const y2 = b * left + d * bottom + f;
    const y3 = b * right + d * bottom + f;
    return Math.max(y0, y1, y2, y3) < 0 ||
      Math.min(y0, y1, y2, y3) > cache.height;
  }

  /**
   * Stroke joins and caps can extend painted pixels beyond the path bounds.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @return {number}
   */
  function strokeCullMargin(ctx) {
    const halfWidth = Math.abs(ctx.lineWidth) / 2;
    let margin = halfWidth;
    if (ctx.lineCap === 'square') {
      margin = halfWidth * Math.SQRT2;
    }
    if (ctx.lineJoin === 'miter') {
      margin = Math.max(margin, halfWidth * Math.max(1, ctx.miterLimit));
    }
    return margin;
  }

  /**
   * Shadows, filters, and non-default composite modes can paint or erase
   * pixels outside the shape bounds.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/globalCompositeOperation
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/filter
   */
  function hasCullBlockingState(ctx) {
    if (ctx.globalCompositeOperation !== 'source-over' ||
        ctx.shadowBlur !== 0 || ctx.shadowOffsetX !== 0 ||
        ctx.shadowOffsetY !== 0) {
      return true;
    }
    const filter = ctx.filter;
    return typeof filter === 'string' && filter !== 'none';
  }

  /**
   * Returns true when a tracked path is completely offscreen and the context
   * state cannot paint outside its bounds.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {boolean} isStroke
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/fill
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/stroke
   */
  function shouldCullPath(ctx, isStroke) {
    const track = getPathTrack(ctx);
    if (track.kind !== 'known') {
      return false;
    }
    if (!isOffscreenBounds(
        ctx, track.minX, track.minY, track.maxX, track.maxY, 0)) {
      return false;
    }
    if (isStroke) {
      const margin = strokeCullMargin(ctx);
      if (!isOffscreenBounds(
          ctx, track.minX, track.minY, track.maxX, track.maxY, margin)) {
        return false;
      }
    }
    return !hasCullBlockingState(ctx);
  }

  /**
   * Returns true when a destination rectangle is fully outside the canvas.
   * Negative widths/heights are normalized to a bounding box. Non-finite
   * values return false so the drawing call stays native.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {number} x
   * @param {number} y
   * @param {number} width
   * @param {number} height
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage
   */
  function isOffscreenDestRect(ctx, x, y, width, height) {
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(width) || !Number.isFinite(height)) {
      return false;
    }
    const right = x + width;
    const bottom = y + height;
    return isOffscreenBounds(
        ctx,
        Math.min(x, right),
        Math.min(y, bottom),
        Math.max(x, right),
        Math.max(y, bottom),
        0);
  }

  /**
   * Resolves the intrinsic size for drawImage(image, dx, dy) and checks its
   * destination bounds. Returns false when the image size is unavailable, so
   * the call stays native.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {*} image
   * @param {number} x
   * @param {number} y
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage
   */
  function isOffscreenDrawImage3Args(ctx, image, x, y) {
    const imageWidth = image &&
      (image.naturalWidth || image.videoWidth || image.width);
    const imageHeight = image &&
      (image.naturalHeight || image.videoHeight || image.height);
    const width = Number(imageWidth);
    const height = Number(imageHeight);
    if (!(width > 0) || !(height > 0)) {
      return false;
    }
    return isOffscreenDestRect(ctx, x, y, width, height);
  }

  /**
   * Returns true when a drawImage destination rectangle is fully outside the
   * canvas, so the call can be skipped when the context state allows culling.
   *
   * Canvas supports these call layouts:
   *   3 args: (image, dx, dy)
   *   5 args: (image, dx, dy, dWidth, dHeight)
   *   9 args: (image, sx, sy, sWidth, sHeight, dx, dy, dWidth, dHeight)
   *
   * Unsupported arities, unknown image sizes, and non-finite values return
   * false so the call is forwarded to the native method unchanged.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {!IArguments} args Raw drawImage arguments.
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage
   */
  function isOffscreenDrawImageArgs(ctx, args) {
    const count = args.length;
    if (count === 9) {
      return isOffscreenDestRect(
          ctx, Number(args[5]), Number(args[6]),
          Number(args[7]), Number(args[8]));
    }
    if (count === 5) {
      return isOffscreenDestRect(
          ctx, Number(args[1]), Number(args[2]),
          Number(args[3]), Number(args[4]));
    }
    if (count !== 3) {
      return false;
    }
    return isOffscreenDrawImage3Args(
        ctx, args[0], Number(args[1]), Number(args[2]));
  }

  // ==========================================================================
  // DrawImage canvas -> ImageBitmap cache
  // ==========================================================================

  /**
   * Cache state for one source canvas.
   * bitmapVersion and pendingVersion use -1 for "none".
   * creationWindowStart uses -1 before the first window starts.
   *
   * @typedef {{
   *   version: number,
   *   calls: number,
   *   width: number,
   *   height: number,
   *   bitmap: ?ImageBitmap,
   *   bitmapVersion: number,
   *   pendingVersion: number,
   *   creationWindowStart: number,
   *   creationsInWindow: number,
   *   cacheBypassUntil: number,
   *   cacheBypassMs: number,
   *   lastBypassAt: number,
   * }} DrawImageCacheState
   */

  const DRAW_IMAGE_CACHE_CREATION_WINDOW_MS = 5000;
  const DRAW_IMAGE_CACHE_MAX_CREATIONS = 10;
  const DRAW_IMAGE_CACHE_INITIAL_BYPASS_MS = 5000;
  const DRAW_IMAGE_CACHE_MAX_BYPASS_MS = 30000;
  const DRAW_IMAGE_CACHE_BYPASS_RESET_MS = 60000;
  const DRAW_IMAGE_CACHE_INVALIDATING_METHODS = [
    'fillRect',
    'strokeRect',
    'clearRect',
    'fillText',
    'strokeText',
    'putImageData',
  ];

  /** @type {!WeakMap<!object, !DrawImageCacheState>} */
  const drawImageCacheStates = new WeakMap();

  /**
   * Returns true for canvas sources that can be snapshotted to ImageBitmap.
   *
   * @param {*} source
   * @return {boolean}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement
   * @see https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas
   */
  function isCanvasLikeSource(source) {
    if (!source) {
      return false;
    }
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

  /**
   * Releases an ImageBitmap.
   *
   * @param {?ImageBitmap} bitmap
   * @see https://developer.mozilla.org/en-US/docs/Web/API/ImageBitmap/close
   */
  function closeBitmap(bitmap) {
    if (!bitmap || typeof bitmap.close !== 'function') {
      return;
    }
    try {
      bitmap.close();
    } catch (error) {
      // Closing an already detached bitmap is safe to ignore.
    }
  }

  /**
   * Closes the current bitmap for a source state and clears its cache fields.
   *
   * @param {!DrawImageCacheState} state
   */
  function closeStateBitmap(state) {
    if (!state.bitmap) {
      return;
    }
    closeBitmap(state.bitmap);
    state.bitmap = null;
    state.bitmapVersion = -1;
  }

  /**
   * Returns the cache state for a source canvas, invalidating it when the
   * source dimensions change.
   *
   * @param {*} source
   * @return {!DrawImageCacheState}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/width
   */
  function getDrawImageCacheState(source) {
    const sourceKey = /** @type {!object} */ (source);
    const width = Number(source.width) || 0;
    const height = Number(source.height) || 0;
    let state = drawImageCacheStates.get(sourceKey);
    if (!state) {
      state = {
        version: 0,
        calls: 0,
        width,
        height,
        bitmap: null,
        bitmapVersion: -1,
        pendingVersion: -1,
        creationWindowStart: -1,
        creationsInWindow: 0,
        cacheBypassUntil: 0,
        cacheBypassMs: DRAW_IMAGE_CACHE_INITIAL_BYPASS_MS,
        lastBypassAt: 0,
      };
      drawImageCacheStates.set(sourceKey, state);
      return state;
    }
    if (state.width !== width || state.height !== height) {
      state.width = width;
      state.height = height;
      invalidateDrawImageCacheState(state);
    }
    return state;
  }

  /**
   * Marks cached pixels stale after a source mutation or resize.
   *
   * @param {!DrawImageCacheState} state
   */
  function invalidateDrawImageCacheState(state) {
    state.version++;
    closeStateBitmap(state);
  }

  /**
   * Invalidates the cache when a canvas that is used as a source is mutated.
   *
   * @param {*} canvas
   */
  function invalidateDrawImageCacheSource(canvas) {
    if (!canvas) {
      return;
    }
    const state = drawImageCacheStates.get(
        /** @type {!object} */ (canvas));
    if (state) {
      invalidateDrawImageCacheState(state);
    }
  }

  /**
   * Returns the context canvas, reusing the transform cache reference to avoid
   * an extra canvas getter read on already checked contexts.
   *
   * @param {!CanvasRenderingContext2D|!OffscreenCanvasRenderingContext2D} ctx
   * @return {!CanvasLike}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/canvas
   */
  function getContextCanvas(ctx) {
    const transformCache = transformCaches.get(
        /** @type {!CanvasRenderingContext2D} */ (ctx));
    if (transformCache && transformCache.canvas) {
      return transformCache.canvas;
    }
    return ctx.canvas;
  }

  /**
   * Invalidates the destination canvas cache entry before a drawing call.
   *
   * @param {!CanvasRenderingContext2D|!OffscreenCanvasRenderingContext2D} ctx
   */
  function invalidateDrawImageCacheForContext(ctx) {
    invalidateDrawImageCacheSource(getContextCanvas(ctx));
  }

  /**
   * Disables bitmap caching for a high-churn source, escalating the cooldown
   * from 5 seconds to 30 seconds until the source stays quiet.
   *
   * @param {!DrawImageCacheState} state
   * @param {number} now
   */
  function enterDrawImageCacheBypass(state, now) {
    if (state.cacheBypassUntil > now) {
      return;
    }
    if (state.lastBypassAt === 0 ||
        now - state.lastBypassAt > DRAW_IMAGE_CACHE_BYPASS_RESET_MS) {
      state.cacheBypassMs = DRAW_IMAGE_CACHE_INITIAL_BYPASS_MS;
    } else {
      state.cacheBypassMs = Math.min(
          state.cacheBypassMs * 2, DRAW_IMAGE_CACHE_MAX_BYPASS_MS);
    }
    state.lastBypassAt = now;
    state.cacheBypassUntil = now + state.cacheBypassMs;
    state.creationWindowStart = -1;
    state.creationsInWindow = 0;
    closeStateBitmap(state);
  }

  /**
   * Counts bitmap creations in the rolling window and starts a bypass when
   * the source is churning too quickly.
   *
   * @param {!DrawImageCacheState} state
   * @param {number} now
   * @return {boolean} True when this attempt starts a bypass.
   */
  function countDrawImageBitmapCreation(state, now) {
    if (state.creationWindowStart < 0 ||
        now - state.creationWindowStart >
          DRAW_IMAGE_CACHE_CREATION_WINDOW_MS) {
      state.creationWindowStart = now;
      state.creationsInWindow = 1;
      return false;
    }
    state.creationsInWindow++;
    if (state.creationsInWindow >= DRAW_IMAGE_CACHE_MAX_CREATIONS) {
      enterDrawImageCacheBypass(state, now);
      return true;
    }
    return false;
  }

  /**
   * Starts an asynchronous ImageBitmap snapshot; the result is discarded when
   * the source changes, resizes, or caching is disabled before completion.
   *
   * @param {!DrawImageCacheState} state
   * @param {*} source
   * @param {number} now
   * @see https://developer.mozilla.org/en-US/docs/Web/API/Window/createImageBitmap
   * @see https://developer.mozilla.org/en-US/docs/Web/API/ImageBitmap
   */
  function scheduleDrawImageBitmap(state, source, now) {
    if (state.pendingVersion === state.version ||
        state.cacheBypassUntil > now) {
      return;
    }
    if (!(state.width > 0) || !(state.height > 0)) {
      return;
    }
    if (countDrawImageBitmapCreation(state, now)) {
      return;
    }
    const version = state.version;
    const width = state.width;
    const height = state.height;
    state.pendingVersion = version;
    let promise;
    try {
      promise = createImageBitmap(
          /** @type {!CanvasImageSource} */ (source));
    } catch (error) {
      state.pendingVersion = -1;
      return;
    }
    promise.then((bitmap) => {
      if (!config.drawImageCache || state.version !== version ||
          state.cacheBypassUntil > performance.now() ||
          (Number(source.width) || 0) !== width ||
          (Number(source.height) || 0) !== height) {
        closeBitmap(bitmap);
        return;
      }
      closeStateBitmap(state);
      state.bitmap = bitmap;
      state.bitmapVersion = version;
    }).catch(() => {
      // Creation failed; the next drawImage call can retry natively.
    }).finally(() => {
      if (state.pendingVersion === version) {
        state.pendingVersion = -1;
      }
    });
  }

  /**
   * Drops a source bitmap when caching is disabled.
   *
   * @param {*} source
   */
  function discardDrawImageCacheSource(source) {
    const state = drawImageCacheStates.get(
        /** @type {!object} */ (source));
    if (state) {
      closeStateBitmap(state);
    }
  }

  /**
   * Returns a fresh cached ImageBitmap when available, schedules a snapshot
   * otherwise, and falls back to the original canvas source.
   *
   * @param {*} source
   * @return {*}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage
   * @see https://developer.mozilla.org/en-US/docs/Web/API/Window/createImageBitmap
   */
  function resolveDrawImageSource(source) {
    if (!isCanvasLikeSource(source)) {
      return source;
    }
    if (!config.drawImageCache) {
      discardDrawImageCacheSource(source);
      return source;
    }
    if (typeof createImageBitmap !== 'function') {
      return source;
    }
    const state = getDrawImageCacheState(source);
    state.calls++;
    const now = performance.now();
    if (state.cacheBypassUntil > now) {
      return source;
    }
    if (state.bitmap && state.bitmapVersion === state.version) {
      return state.bitmap;
    }
    if (state.calls >= 2) {
      scheduleDrawImageBitmap(state, source, now);
    }
    return source;
  }

  /**
   * Calls the native drawImage overload with a substituted source while
   * preserving the original argument layout.
   *
   * @param {(...args: any[]) => any} original
   * @param {!CanvasRenderingContext2D} ctx
   * @param {*} source
   * @param {!IArguments} args
   * @return {*}
   * @see https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage
   */
  function callDrawImageWithSource(original, ctx, source, args) {
    const count = args.length;
    if (count === 3) {
      return original.call(ctx, source, args[1], args[2]);
    }
    if (count === 5) {
      return original.call(
          ctx, source, args[1], args[2], args[3], args[4]);
    }
    if (count === 9) {
      return original.call(
          ctx, source, args[1], args[2], args[3], args[4],
          args[5], args[6], args[7], args[8]);
    }
    return Reflect.apply(original, ctx, args);
  }

  // ==========================================================================
  // Hook installation
  // ==========================================================================

  /**
   * Wraps a transform method so cached transforms become stale first.
   *
   * @param {(...args: any[]) => any} original
   * @return {(this: CanvasRenderingContext2D, ...args: any[]) => any}
   */
  function createTransformInvalidator(original) {
    return function() {
      invalidateTransform(this);
      return Reflect.apply(original, this, arguments);
    };
  }

  /**
   * Wraps a drawing method so any cached snapshot of the destination canvas
   * becomes stale first.
   *
   * @param {(...args: any[]) => any} original
   * @return {(this: CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D, ...args: any[]) => any}
   */
  function createDrawImageCacheInvalidator(original) {
    return function() {
      invalidateDrawImageCacheForContext(this);
      return Reflect.apply(original, this, arguments);
    };
  }

  /**
   * Installs cache invalidation hooks on OffscreenCanvas 2D contexts too, so
   * OffscreenCanvas sources cannot keep stale cached bitmaps after mutations.
   */
  function installOffscreenCanvasInvalidationHooks() {
    if (typeof OffscreenCanvasRenderingContext2D === 'undefined') {
      return;
    }
    const offscreenProto =
      /** @type {!Object<string, *>} */ (
        OffscreenCanvasRenderingContext2D.prototype);
    const methods = [
      ...DRAW_IMAGE_CACHE_INVALIDATING_METHODS,
      'fill',
      'stroke',
      'drawImage',
      'reset',
    ];
    for (const name of methods) {
      const original = offscreenProto[name];
      if (typeof original === 'function') {
        offscreenProto[name] = createDrawImageCacheInvalidator(original);
      }
    }
  }

  /**
   * Installs all Canvas 2D method hooks once and keeps feature behavior
   * controlled by the global config flags.
   */
  function installHooks() {
    const originalBeginPath = proto.beginPath;
    const originalMoveTo = proto.moveTo;
    const originalLineTo = proto.lineTo;
    const originalRect = proto.rect;
    const originalRoundRect = proto.roundRect;
    const originalArc = proto.arc;
    const originalEllipse = proto.ellipse;
    const originalArcTo = proto.arcTo;
    const originalQuadraticCurveTo = proto.quadraticCurveTo;
    const originalBezierCurveTo = proto.bezierCurveTo;
    const originalStroke =
      /** @type {(...args: any[]) => any} */ (proto.stroke);
    const originalFill =
      /** @type {(...args: any[]) => any} */ (proto.fill);
    const originalDrawImage = proto.drawImage;

    proto.beginPath = function() {
      resetPathForNewPath(this);
      return originalBeginPath.call(this);
    };

    proto.moveTo = function(x, y) {
      const track = getWritablePathTrack(this);
      if (track) {
        recordMoveTo(track, x, y);
      }
      return originalMoveTo.call(this, x, y);
    };

    proto.lineTo = function(x, y) {
      const track = getWritablePathTrack(this);
      if (track) {
        recordLineTo(track, x, y);
      }
      return originalLineTo.call(this, x, y);
    };

    proto.rect = function(x, y, width, height) {
      const track = getWritablePathTrack(this);
      if (track) {
        recordRect(track, x, y, width, height);
      }
      return Reflect.apply(originalRect, this, arguments);
    };

    if (typeof originalRoundRect === 'function') {
      proto.roundRect = function(x, y, width, height) {
        const track = getWritablePathTrack(this);
        if (track) {
          recordRect(track, x, y, width, height);
        }
        return Reflect.apply(originalRoundRect, this, arguments);
      };
    }

    proto.arc = function(x, y, radius) {
      const track = getWritablePathTrack(this);
      if (track) {
        recordArc(track, x, y, radius);
      }
      return Reflect.apply(originalArc, this, arguments);
    };

    proto.ellipse = function(x, y, radiusX, radiusY) {
      const track = getWritablePathTrack(this);
      if (track) {
        recordEllipse(track, x, y, radiusX, radiusY);
      }
      return Reflect.apply(originalEllipse, this, arguments);
    };

    proto.arcTo = function() {
      const track = getWritablePathTrack(this);
      if (track) {
        track.kind = 'unknown';
      }
      return Reflect.apply(originalArcTo, this, arguments);
    };

    proto.quadraticCurveTo = function(cpx, cpy, x, y) {
      const track = getWritablePathTrack(this);
      if (track && canExtendKnownPath(track)) {
        addPathPoint(track, cpx, cpy);
        addPathPoint(track, x, y);
      }
      return originalQuadraticCurveTo.call(this, cpx, cpy, x, y);
    };

    proto.bezierCurveTo = function(cp1x, cp1y, cp2x, cp2y, x, y) {
      const track = getWritablePathTrack(this);
      if (track && canExtendKnownPath(track)) {
        addPathPoint(track, cp1x, cp1y);
        addPathPoint(track, cp2x, cp2y);
        addPathPoint(track, x, y);
      }
      return originalBezierCurveTo.call(
          this, cp1x, cp1y, cp2x, cp2y, x, y);
    };

    if (typeof proto.reset === 'function') {
      const originalReset = proto.reset;
      proto.reset = function() {
        resetPathForNewPath(this);
        invalidateTransform(this);
        invalidateDrawImageCacheForContext(this);
        return originalReset.call(this);
      };
    }

    const methods = /** @type {!Object<string, *>} */ (proto);
    for (const name of TRANSFORM_INVALIDATING_METHODS) {
      const original = methods[name];
      if (typeof original === 'function') {
        methods[name] = createTransformInvalidator(original);
      }
    }

    proto.fill = function() {
      if (arguments.length !== 0) {
        invalidateDrawImageCacheForContext(this);
        return Reflect.apply(originalFill, this, arguments);
      }
      if (config.offscreenCulling && shouldCullPath(this, false)) {
        return;
      }
      invalidateDrawImageCacheForContext(this);
      return originalFill.call(this);
    };

    proto.stroke = function() {
      if (arguments.length !== 0) {
        invalidateDrawImageCacheForContext(this);
        return Reflect.apply(originalStroke, this, arguments);
      }
      if (config.offscreenCulling && shouldCullPath(this, true)) {
        return;
      }
      invalidateDrawImageCacheForContext(this);
      return originalStroke.call(this);
    };

    proto.drawImage = function() {
      if (config.offscreenCulling &&
          isOffscreenDrawImageArgs(this, arguments) &&
          !hasCullBlockingState(this)) {
        return;
      }
      invalidateDrawImageCacheForContext(this);
      const source = arguments[0];
      const drawSource = resolveDrawImageSource(source);
      if (drawSource === source) {
        return Reflect.apply(originalDrawImage, this, arguments);
      }
      return callDrawImageWithSource(
          originalDrawImage, this, drawSource, arguments);
    };

    for (const name of DRAW_IMAGE_CACHE_INVALIDATING_METHODS) {
      const original = methods[name];
      if (typeof original === 'function') {
        methods[name] = createDrawImageCacheInvalidator(original);
      }
    }
    installOffscreenCanvasInvalidationHooks();
  }

  installHooks();
})();
