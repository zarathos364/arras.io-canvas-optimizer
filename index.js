// ==UserScript==
// @name         arras.io canvas optimizer
// @namespace    https://github.com/zarathos364/arras.io-canvas-optimizer
// @version      0.0.1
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

  /**
   * @see https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext#desynchronized
   */
  function installDesynchronizedContextHook() {
    const originalGetContext = HTMLCanvasElement.prototype.getContext;

    /**
     * @this {!HTMLCanvasElement}
     * @param {...*} args
     * @return {*}
     */
    const getContextHook = function(...args) {
      if (args[0] !== '2d') {
        return Reflect.apply(originalGetContext, this, args);
      }
      const options = Object.assign(
          {}, args[1] || {}, {desynchronized: true});
      return Reflect.apply(originalGetContext, this, [args[0], options]);
    };

    HTMLCanvasElement.prototype.getContext =
        /** @type {typeof originalGetContext} */ (getContextHook);
  }

  installDesynchronizedContextHook();
})();
