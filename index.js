// ==UserScript==
// @name         arras.io canvas optimizer
// @namespace    https://github.com/zarathos364/arras.io-canvas-optimizer
// @version      0.0.2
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

  /** @type {!WeakMap<!CanvasRenderingContext2D, !PathTrack>} */
  const pathTracks = new WeakMap();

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
    let track = pathTracks.get(ctx);
    if (!track) {
      track = createPathTrack();
      pathTracks.set(ctx, track);
    }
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
    if (track.kind !== 'unknown') {
      track.hasCurrentPoint = true;
    }
  }

  /**
   * @param {!PathTrack} track
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   */
  function recordArc(track, x, y, radius) {
    if (track.kind === 'unknown') {
      return;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(radius)) {
      track.kind = 'unknown';
      return;
    }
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
    if (track.kind === 'unknown') {
      return;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        !Number.isFinite(radiusX) || !Number.isFinite(radiusY)) {
      track.kind = 'unknown';
      return;
    }
    const extent = Math.max(Math.abs(radiusX), Math.abs(radiusY));
    addPathBounds(track, x - extent, y - extent, x + extent, y + extent);
    track.hasCurrentPoint = true;
  }

  /**
   * @param {!CanvasRenderingContext2D} ctx
   * @param {!PathTrack} track
   * @param {number} margin User-space padding around the tracked bounds.
   * @return {{minX: number, minY: number, maxX: number, maxY: number}}
   */
  function screenBounds(ctx, track, margin) {
    const matrix = ctx.getTransform();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const xs = [track.minX - margin, track.maxX + margin];
    const ys = [track.minY - margin, track.maxY + margin];
    for (const x of xs) {
      for (const y of ys) {
        const tx = matrix.a * x + matrix.c * y + matrix.e;
        const ty = matrix.b * x + matrix.d * y + matrix.f;
        minX = Math.min(minX, tx);
        maxX = Math.max(maxX, tx);
        minY = Math.min(minY, ty);
        maxY = Math.max(maxY, ty);
      }
    }
    return {minX, minY, maxX, maxY};
  }

  /**
   * @param {!CanvasRenderingContext2D} ctx
   * @param {{minX: number, minY: number, maxX: number, maxY: number}} bounds
   * @return {boolean}
   */
  function isOffscreen(ctx, bounds) {
    return bounds.maxX < 0 || bounds.maxY < 0 ||
      bounds.minX > ctx.canvas.width || bounds.minY > ctx.canvas.height;
  }

  /**
   * Stroke joins and caps can extend painted pixels beyond the path bounds.
   *
   * @param {!CanvasRenderingContext2D} ctx
   * @return {number}
   */
  function strokeCullMargin(ctx) {
    const halfWidth = Math.abs(ctx.lineWidth) / 2;
    if (ctx.lineJoin !== 'miter') {
      return halfWidth;
    }
    return halfWidth * Math.max(1, ctx.miterLimit);
  }

  /**
   * @param {!CanvasRenderingContext2D} ctx
   * @return {boolean}
   */
  function hasShadowOrFilter(ctx) {
    return ctx.shadowBlur !== 0 || ctx.shadowOffsetX !== 0 ||
      ctx.shadowOffsetY !== 0 ||
      (typeof ctx.filter === 'string' && ctx.filter !== 'none');
  }

  /**
   * @param {!CanvasRenderingContext2D} ctx
   * @param {number} margin
   * @return {boolean}
   */
  function shouldCullPath(ctx, margin) {
    const track = getPathTrack(ctx);
    if (track.kind !== 'known' || hasShadowOrFilter(ctx)) {
      return false;
    }
    return isOffscreen(ctx, screenBounds(ctx, track, margin));
  }

  /**
   * Skips fill/stroke when all tracked path geometry is offscreen.
   */
  function installPathCullingHooks() {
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
    const originalStroke = proto.stroke;
    const originalFill = proto.fill;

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
        return originalReset.call(this);
      };
    }

    proto.fill = function() {
      if (arguments.length === 0 && shouldCullPath(this, 0)) {
        return;
      }
      return Reflect.apply(originalFill, this, arguments);
    };

    proto.stroke = function() {
      if (arguments.length === 0 &&
          shouldCullPath(this, strokeCullMargin(this))) {
        return;
      }
      return Reflect.apply(originalStroke, this, arguments);
    };
  }

  installPathCullingHooks();
})();
