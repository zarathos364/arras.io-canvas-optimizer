# References

## Canvas 2D optimization

- [MDN: Optimizing canvas](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas)
- [web.dev: Canvas performance](https://web.dev/articles/canvas-performance)
- [web.dev: OffscreenCanvas](https://web.dev/articles/offscreen-canvas)
- [AG Grid: Optimising HTML5 canvas rendering](https://blog.ag-grid.com/optimising-html5-canvas-rendering-best-practices-and-techniques/)
- [Konva: Performance tips](https://konvajs.org/docs/performance/All_Performance_Tips.html)
- [Spicy Yoghurt: Canvas game performance](https://spicyyoghurt.com/tutorials/javascript/game-performance)
- [Paper.js: Path2D caching benchmark](https://github.com/paperjs/paper.js/pull/2930)
- [Chromium: Huge-path regression](https://issues.chromium.org/issues/504335767)
- [whatwg/html#11639](https://github.com/whatwg/html/issues/11639)

## Gecko / Firefox Canvas 2D

- [Bug 2097484](https://bugzilla.mozilla.org/show_bug.cgi?id=2097484) reports the canvas-source `drawImage` software fallback.
- [Bug 2070026](https://bugzilla.mozilla.org/show_bug.cgi?id=2070026) reports intermittent Canvas2D software fallback.
- [Bug 2098754](https://bugzilla.mozilla.org/show_bug.cgi?id=2098754) describes the software and accelerated Canvas2D process model.
- [Bug 1953693](https://bugzilla.mozilla.org/show_bug.cgi?id=1953693) tracks DrawTargetWebgl draw-call batching.
- [Bug 2107526](https://bugzilla.mozilla.org/show_bug.cgi?id=2107526) adds DrawTargetWebgl line batching.
- [Bug 2033361](https://bugzilla.mozilla.org/show_bug.cgi?id=2033361) reports a huge single-path fallback.
- [Bug 1977046](https://bugzilla.mozilla.org/show_bug.cgi?id=1977046) reports a blur and shadow performance regression.
- [Bug 1894847](https://bugzilla.mozilla.org/show_bug.cgi?id=1894847) reports a large-path performance cliff.
- [Bug 1829753](https://bugzilla.mozilla.org/show_bug.cgi?id=1829753) reports Canvas2D stroke performance issues.
- [Bug 1829026](https://bugzilla.mozilla.org/show_bug.cgi?id=1829026) tracks off-main-thread canvas work.
- [Bug 1826134](https://bugzilla.mozilla.org/show_bug.cgi?id=1826134) describes per-path buffer updates and draw calls.
- [Bug 1803843](https://bugzilla.mozilla.org/show_bug.cgi?id=1803843) tracks DrawTargetWebgl path cache reuse.
- [Bug 1754130](https://bugzilla.mozilla.org/show_bug.cgi?id=1754130) shares a WebGL context.
- [Bug 1739448](https://bugzilla.mozilla.org/show_bug.cgi?id=1739448) documents DrawTargetWebgl implementation notes.
- [Bug 1597937](https://bugzilla.mozilla.org/show_bug.cgi?id=1597937) reports a many-primitive Canvas2D workload.
- [Bug 1360222](https://bugzilla.mozilla.org/show_bug.cgi?id=1360222) covers historical text and save performance.
- [Bug 1110580](https://bugzilla.mozilla.org/show_bug.cgi?id=1110580) covers historical Canvas2D performance.
- [Bug 2084919](https://bugzilla.mozilla.org/show_bug.cgi?id=2084919) reports flat round caps in aa-stroke.
- [Bug 1942031](https://bugzilla.mozilla.org/show_bug.cgi?id=1942031) covers transform and cache misses.
- [Bug 1947364](https://bugzilla.mozilla.org/show_bug.cgi?id=1947364) fixes filter acceleration.
- [Bug 1993150](https://bugzilla.mozilla.org/show_bug.cgi?id=1993150) fixes blend-mode acceleration.
- [Bug 2014363](https://bugzilla.mozilla.org/show_bug.cgi?id=2014363) fixes NVIDIA/X11 canvas corruption.
- [Bug 1927647](https://bugzilla.mozilla.org/show_bug.cgi?id=1927647) tracks shadow acceleration.
- [Bug 1933202](https://bugzilla.mozilla.org/show_bug.cgi?id=1933202) covers the canvas profiling fallback.
- [Bug 1912897](https://bugzilla.mozilla.org/show_bug.cgi?id=1912897) reports the blur and shadow acceleration regression.
- [DrawTargetWebgl.cpp](https://searchfox.org/firefox-main/source/dom/canvas/DrawTargetWebgl.cpp)
- [StaticPrefList.yaml](https://searchfox.org/firefox-main/source/modules/libpref/init/StaticPrefList.yaml)

## arras.io

- [Arras.io Wiki: Options](https://arrasio.fandom.com/wiki/Options)
- [Open Source Arras](https://github.com/open-source-arras/open-source-arras)
- [Open Source Arras issue #130](https://github.com/open-source-arras/open-source-arras/issues/130)
- [Arras archive](https://github.com/TheGreenSquare/arras-archive)
- [Reverse-engineered arras.io](https://github.com/Lucrehulk/reverse-engineered-arras.io)
- [arras reverse engineering](https://github.com/P-R-2000/arras-reverse-engineering)
- [omega FPS Booster](https://greasyfork.org/en/scripts/611388-arras-io-omega-fps-booster/code)
- [FPS Booster for arras.io](https://greasyfork.org/en/scripts/505204-fps-booster-for-arras-io/code)
- Changelogs: [2022](https://arrasio.fandom.com/wiki/Changelog/2022), [2024](https://arrasio.fandom.com/wiki/Changelog/2024), [2026](https://arrasio.fandom.com/wiki/Changelog/2026)
- Event references: [Fireworks](https://arrasio.fandom.com/wiki/Arras:Fireworks), [Recursor](https://arrasio.fandom.com/wiki/Arms_Race/Recursor), [Cluster](https://arrasio.fandom.com/wiki/Arms_Race/Cluster), [Siege](https://arrasio.fandom.com/wiki/Siege)

## Rendering implementations / shims

- [CanvasKit wasm](https://www.npmjs.com/package/canvaskit-wasm)
- [CanvasKit README](https://github.com/google/skia/blob/main/modules/canvaskit/npm_build/README.md)
- [Skia quickstart](https://skia.org/docs/user/modules/quickstart/)
- [Skia Wasm performance](https://wcandillon.github.io/skia-wasm/docs/performance/)
- [webgl-2d](https://github.com/play-co/webgl-2d)
- [webgl-canvas-2d](https://github.com/greggman/webgl-canvas-2d)
- [Canvas2DtoWebGL](https://github.com/jagenjo/Canvas2DtoWebGL)
- [expo-2d-context](https://github.com/expo/expo-2d-context)
