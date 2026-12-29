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

  /** @typedef {'empty'|'known'|'unknown'} PathKind */

  /** @typedef {{kind: !PathKind, hasCurrentPoint: boolean, minX: number, minY: number, maxX: number, maxY: number}} PathTrack */

  /** @typedef {{a: number, b: number, c: number, d: number, e: number, f: number, width: number, height: number, valid: boolean}} TransformCache */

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
   * @param {!CanvasRenderingContext2D} ctx
   * @return {!TransformCache}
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
   * @param {!CanvasRenderingContext2D} ctx
   * @param {boolean} isStroke
   * @return {boolean}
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
   * Without shadows, filters, or non-default composite modes, only the
   * destination rectangle (dx, dy, dWidth, dHeight) determines visibility. For
   * the 3-arg form it comes from the image's intrinsic size. The drawImage
   * hook calls this first and checks hasCullBlockingState afterward, because
   * those effects can paint or erase outside the destination rectangle.
   * Unsupported arities, unknown image sizes, and non-finite values return
   * false so the call is forwarded to the native method unchanged.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @param {!IArguments} args Raw drawImage arguments.
   * @return {boolean}
   */
  function isOffscreenDrawImageArgs(ctx, args) {
    const count = args.length;
    if (count === 9) {
      // Args 5..8 are dx, dy, dWidth, dHeight.
      return isOffscreenDestRect(
          ctx, Number(args[5]), Number(args[6]),
          Number(args[7]), Number(args[8]));
    }
    if (count === 5) {
      // Args 1..4 are dx, dy, dWidth, dHeight.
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

  /**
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
   * Skips fill/stroke for offscreen paths and drawImage for offscreen images.
   */
  function installCullingHooks() {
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
      resetPathTrack(getPathTrack(this));
      return originalBeginPath.call(this);
    };

    proto.moveTo = function(x, y) {
      recordMoveTo(getPathTrack(this), x, y);
      return originalMoveTo.call(this, x, y);
    };

    proto.lineTo = function(x, y) {
      recordLineTo(getPathTrack(this), x, y);
      return originalLineTo.call(this, x, y);
    };

    proto.rect = function(x, y, width, height) {
      recordRect(getPathTrack(this), x, y, width, height);
      return Reflect.apply(originalRect, this, arguments);
    };

    if (typeof originalRoundRect === 'function') {
      proto.roundRect = function(x, y, width, height) {
        recordRect(getPathTrack(this), x, y, width, height);
        return Reflect.apply(originalRoundRect, this, arguments);
      };
    }

    proto.arc = function(x, y, radius) {
      recordArc(getPathTrack(this), x, y, radius);
      return Reflect.apply(originalArc, this, arguments);
    };

    proto.ellipse = function(x, y, radiusX, radiusY) {
      recordEllipse(getPathTrack(this), x, y, radiusX, radiusY);
      return Reflect.apply(originalEllipse, this, arguments);
    };

    proto.arcTo = function() {
      getPathTrack(this).kind = 'unknown';
      return Reflect.apply(originalArcTo, this, arguments);
    };

    proto.quadraticCurveTo = function(cpx, cpy, x, y) {
      const track = getPathTrack(this);
      if (canExtendKnownPath(track)) {
        addPathPoint(track, cpx, cpy);
        addPathPoint(track, x, y);
      }
      return originalQuadraticCurveTo.call(this, cpx, cpy, x, y);
    };

    proto.bezierCurveTo = function(cp1x, cp1y, cp2x, cp2y, x, y) {
      const track = getPathTrack(this);
      if (canExtendKnownPath(track)) {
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
        resetPathTrack(getPathTrack(this));
        invalidateTransform(this);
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
        return Reflect.apply(originalFill, this, arguments);
      }
      if (shouldCullPath(this, false)) {
        return;
      }
      return originalFill.call(this);
    };

    proto.stroke = function() {
      if (arguments.length !== 0) {
        return Reflect.apply(originalStroke, this, arguments);
      }
      if (shouldCullPath(this, true)) {
        return;
      }
      return originalStroke.call(this);
    };

    proto.drawImage = function() {
      if (isOffscreenDrawImageArgs(this, arguments) &&
          !hasCullBlockingState(this)) {
        return;
      }
      return Reflect.apply(originalDrawImage, this, arguments);
    };
  }

  installCullingHooks();
})();
