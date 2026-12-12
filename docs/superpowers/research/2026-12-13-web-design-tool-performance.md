# Research: how fast web design and animation tools are built, and what Popkorn should take

Date: 2026-12-13. Read-only research; no code changed. Web sources were fetched
on 2026-12-12 unless marked otherwise. Local timings are single-machine bun
(JavaScriptCore) runs of `parse`, `buildSceneGraph`, Prism tokenization and
`hitTestShape`, not browser (V8) numbers, and they do not include
`RenderLoop`/backend creation or the first painted frame. Treat them as orders
of magnitude.

## 1. Summary

1. Measured in bun, `parse` plus `buildSceneGraph` takes about 25–27ms on the largest converted Lottie scenes (208–239KB, up to 675 nodes). That is small next to the code editor's re-highlight, which a comment in `source-panel.tsx` puts at about 700ms for a 340KB source in the browser, so the editor and repeated parsing are the first suspects for slow edits. The player's own re-init beyond parse and build (new `RenderLoop`, backend, first frame) is unmeasured.
2. One inspector edit (`setDeclarations` in `lib/source-edits.ts`) parses the full source 2 + 2N times for N properties, and then the player parses it once more.
3. Every serious tool keeps an ephemeral path for in-gesture feedback separate from the committed path that goes into history (Figma local apply, tldraw history marks, Excalidraw `CaptureUpdate.EVENTUALLY`), and Popkorn's ghost-on-drag plus `coalesceKey` already follows this.
4. tldraw and Excalidraw store undo as diffs, while Popkorn's `SourceHistory` keeps whole strings capped at 8M chars, about 33 steps for a 240KB scene, even though every edit is already a span splice.
5. A canvas bitmap is never re-rastered by the browser under a CSS scale, so crisp zoom needs the player to re-render at the new scale, deferred until the zoom settles the way tldraw holds a stable zoom value during camera motion and Excalidraw keys its element bitmaps by zoom.
6. Reading the code, the selection overlay calls `getBoundingClientRect` up to about 13 times per frame, interleaved with attribute and style writes, which is the read/write pattern that forces synchronous layout (inferred, not measured).
7. Hover hit-testing walks the whole tree on every pointermove, yet measured at about 0.4ms per call on the 675-node scene in bun, so it is a "measure first" item, not an urgent one.
8. Big tools scale through incremental derivation (tldraw Signia, Figma Materializer and its layers panel, Graphite's memoized graph), and each pairs it with a check that the incremental result equals a full recompute.
9. Figma, Penpot and Confluence whiteboards built custom GPU renderers for huge documents, and Rive built one for backend parity; none of that fits a zero-dependency Canvas2D player with SVG and Skia backends.
10. Popkorn's timeline is a pure function of time (invariant 4), so seek costs O(scene), while Motion Canvas replays frames from the scene start on a backward seek; this property is worth protecting.
11. Figma measures real interactions on real files, tracks average and max frame time, and uses a 20% margin on noisy CI machines with real hardware for subtle regressions; in Chrome, Long Animation Frames attribute slow frames to scripts and forced layout.

## 2. How the leading tools do it

### Figma

- **Custom renderer, not the browser's.** HTML, SVG and Canvas2D were rejected: Canvas2D re-uploads geometry to the GPU every frame, the DOM is tuned for scrolling rather than zooming, and effects differ across browsers. Figma built a tile-based WebGL renderer in C++ compiled with Emscripten, with its own text layout ("a browser inside a browser"). ([Wallace, 2015-12-07, dated](https://www.figma.com/blog/building-a-professional-design-tool-on-the-web/))
- **WASM for load time.** WebAssembly cut load time by more than 3x, and it parses about 20x faster than asm.js. ([Wallace, 2017-06-08, dated](https://www.figma.com/blog/webassembly-cut-figmas-load-time-by-3x/))
- **WebGPU.** Figma first reworked the interface layer so each draw call takes explicit resources instead of WebGL global state. Shaders are written once in GLSL and converted to WGSL with naga, uniforms are batched into one buffer per `submit()`, and a dynamic fallback switches to WebGL when WebGPU fails mid-session. Results: faster on some device classes, neutral on others, no regressions. ([Ringlein and Anderson, 2025-09-18](https://www.figma.com/blog/figma-rendering-powered-by-webgpu/))
- **Document model.** `Map<ObjectID, Map<Property, Value>>` with last-writer-wins per property, applied locally at once. The undo principle: undoing, copying and redoing back to the present must leave the document unchanged. ([Wallace, 2019-10-16, dated](https://www.figma.com/blog/how-figmas-multiplayer-technology-works/)) Child order uses fractional indices. ([Wallace, 2017-03-06, dated](https://www.figma.com/blog/realtime-editing-of-ordered-sequences/))
- **Memory.** Replacing a `BTreeMap` property map, which was over 60% of file memory, with a flat sorted `Vec` cut memory by about 25% on large files and improved p99 deserialization by 20%. ([Anand, 2025-06-18](https://www.figma.com/blog/supporting-faster-file-load-times-with-memory-optimizations-in-rust/))
- **Dynamic page loading.** Figma loads the first page plus its read and write dependencies, which a bidirectional QueryGraph tracks and which were validated in shadow mode before launch. Results: 70% fewer nodes in memory, 33% faster loads for the slowest 5%, and 33% fewer out-of-memory errors. ([Goldberg and Jung, 2024-05-22](https://www.figma.com/blog/speeding-up-file-load-times-one-page-at-a-time/))
- **Derived subtrees (Materializer).** Feature code supplies a blueprint, dependencies are recorded automatically during reads, and invalidation is push-based. The old system rebuilt whole instances and caused cascades. Variable mode changes got 40–50% faster on large files, but the dependency caches cost load time and memory, which were tracked before rollout. ([Jung, 2026-03-17](https://www.figma.com/blog/how-we-rebuilt-the-foundations-of-component-instances/))
- **Layers panel.** Two passes: one computes the visible row IDs, the next builds display data only for the 20–30 rows on screen. Derived properties are lazy and cached, and lists are composed rope-style, cutting memory by up to 99% against the naive cache. ([Wu and Hayes, 2026-06-11](https://www.figma.com/blog/improving-performance-in-the-layers-panel/))
- **React at 60fps.** Viewport data moved out of Redux into an event emitter. Comment pins were placed once in an overlay container, and only the container moves with a CSS translate during pan and zoom. The comments view went from 19fps to 60fps. ([Lam, 2020-08-19, dated](https://www.figma.com/blog/improving-scrolling-comments-in-figma/))
- **Performance testing.** Figma runs real interactions on real files and records FPS including p90, frame lengths and a CPU profile. Every PR runs on GPU cloud VMs with a 20% pass margin, which catches only large regressions; a lab of old laptops catches subtle ones. Each check must finish within 10 minutes. ([Kim and Woods, 2023-08-29](https://www.figma.com/blog/keeping-figma-fast/)) An earlier post tracked average and max frame time while dragging and zooming, and targeted any UI lock over 100ms; drag hitches fell from 120ms to 30ms. ([Wong, 2018-08-13, dated](https://www.figma.com/blog/figma-faster/))
- **Plugins.** An iframe sandbox was rejected: copying a large document took 14s, and every call became async. Plugins run on the main thread behind a small handle-based API, and a round-trip message costs about 0.1ms. ([Chen, 2019-08-22, dated](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/)) Popkorn's MCP relay already edits text inside the tab, which is the cheap path.
- **Fonts and text.** Not researched beyond the 2015 note that browsers lacked access to glyph outlines and kerning tables, which Figma needed for its own text layout.

### tldraw

- **Signals.** Signia uses a global logical clock, so derived values stay cached even when unobserved, and diffs let derived collections update incrementally. ([Ruiz, 2023-03-02](https://tldraw.dev/blog/introducing-signia)) The API offers `historyLength`, `getDiffSince(epoch)` and `RESET_VALUE`. The docs recommend generative tests that compare incremental and full results. ([signia docs, undated](https://signia.tldraw.dev/docs/incremental))
- **Culling.** Shapes outside the viewport, found through a spatial index, get `display: none` but stay in the store, so they can still be hit-tested and exported. Selected and edited shapes are never culled. ([tldraw docs, edited 2025-12-20](https://tldraw.dev/sdk-features/culling)) "Culled" and "not visible" are different questions; mixing them hid a bug for 20 months. ([Ruiz and Krishnan, 2026-01-10](https://tldraw.dev/blog/back-to-content))
- **Practices.** Batch store updates with `editor.run`. Hold a stable zoom value during camera motion on pages with more than 500 shapes (`getEfficientZoomLevel`). Cache per-shape geometry (bounds, hit regions, outlines) and invalidate it only when props change. Simplify drawing at low zoom. ([tldraw docs, edited 2026-01-31](https://tldraw.dev/sdk-features/performance))
- **R-tree and canvas indicators.** SDK 4.4 moved shape queries to RBush ("O(log n) lookups instead of O(n) iteration"; no benchmark given). Selection and hover indicators moved from SVG to a 2D canvas, "up to 25x faster" with many shapes. ([v4.4.0 notes, page edited 2026-02-18](https://tldraw.dev/releases/v4.4.0))
- **History.** The stacks hold diffs and marks. `markHistoryStoppingPoint` starts an interaction, `squashToMark` merges it into one step, and `history: 'ignore'` keeps a change out of history. ([tldraw docs, edited 2025-12-20](https://tldraw.dev/sdk-features/history))

### Excalidraw ([source](https://github.com/excalidraw/excalidraw), `master` read 2026-12-12)

- **Three canvases.** One draws static elements (`renderer/staticScene.ts`), one draws selection, handles, snaps and cursors (`interactiveScene.ts`), and one draws only the element being created (`renderNewElementScene.ts`). The static and new-element renders can be throttled to one per animation frame with `throttleRAF`; the interactive canvas's scheduling was not confirmed.
- **Per-element bitmap cache keyed by zoom.** `packages/element/src/renderElement.ts` regenerates an element's bitmap when zoom, theme, device scale or crop changes, unless `shouldCacheIgnoreZoom` is set. Bitmaps are capped at 32767px per side and 16,777,216px in area, with the scale reduced to fit.
- **Delta undo.** `packages/history/src/history.ts` stores `HistoryDelta` entries, which are inverse deltas, not snapshots. `captureUpdate.ts` defines `IMMEDIATELY`, `NEVER` (remote edits, scene init) and `EVENTUALLY` (ephemeral steps such as dragging, captured with the next immediate update).

### Penpot

- **SVG/DOM to Rust + Skia in WASM**, built with Emscripten. ([render-wasm README, `develop`](https://raw.githubusercontent.com/penpot/penpot/develop/render-wasm/README.md))
- **Tiles.** 512×512 logical-unit tiles are cached as textures with LRU-like eviction. A two-way tile↔shape hash map invalidates only the tiles under an edited shape. Tiles render nearest-first within a per-frame budget of about 5–10, and the renderer re-renders at a new scale when zoom crosses a threshold. ([tile_rendering.md, `develop`](https://raw.githubusercontent.com/penpot/penpot/develop/render-wasm/docs/tile_rendering.md); [Moreno Melcón, 2025-11-19](https://penpot.app/blog/penpots-new-rendering-system/))
- **Caveat.** Community threads report heavy files performing badly on the new path. These were search snippets only. **Not verified.**

### Rive

- The Rive Renderer reduces antialiased paths to GPU triangle patches. Rive left Skia and Canvas2D because a feature missing from one backend could not ship anywhere, which is the same drift Popkorn's invariant 7 guards against. ([Veteto, 2024-03-19 byline](https://rive.app/blog/rive-renderer-now-open-source-and-available-on-all-platforms))
- One C++ runtime is "the foundation" of the iOS, Android and Flutter runtimes, and its `Renderer` knows nothing about Rive content. ([Rive C++ docs, undated](https://rive.app/docs/runtimes/cpp/overview)) **Not verified:** whether the Rive editor runs the same runtime.

### Lottie Creator, Jitter, Cavalry

- Lottie Creator is "powered by ThorVG for real-time vector rendering in the browser"; no architecture detail is published. ([LottieFiles help, 2026-01-21](https://help.lottiefiles.com/hc/en-us/articles/15417977526041-what-is-lottie-creator))
- **Jitter:** no primary engineering source was found. **Not verified.**
- **Cavalry:** the web player is described as a WASM runtime with a WebGL surface, from search snippets of [cavalry.studio/docs/web-player](https://cavalry.studio/docs/web-player/). **Not verified.**

### Motion Canvas and Theatre.js

- **Motion Canvas:** a backward seek resets to the start of the containing scene and steps forward frame by frame. `recalculate` replays every scene to get durations. ([`PlaybackManager.ts`, `main`](https://raw.githubusercontent.com/motion-canvas/motion-canvas/main/packages/core/src/app/PlaybackManager.ts))
- **Theatre.js:** the runtime (`@theatre/core`) is separate from the editor (`@theatre/studio`), and production bundles include only core. ([README, undated](https://github.com/theatre-js/theatre)) **Not verified:** the dataverse reactive layer.

### Others

- **Confluence whiteboards.** Atlassian moved from DOM/React to raw WebGL. In a 50K-element pan/zoom benchmark, DOM ran at p50 9.5ms and WebGL at 2.9ms. They chose a sparse 2048×2048 tile map over quadtrees because elements move often. Other techniques: visibility culling, instancing, sub-buffer uploads only when dirty, and lazy shaders that cut startup from 3s to 0.5s or less. ([Kishore, 2023-08-08](https://www.atlassian.com/engineering/rendering-like-butter-a-confluence-whiteboards-story))
- **Canva drawing tool.** Uses pointer capture, native input buffering while the JS VM is busy, stroke segmenting to cap per-point recompute, and path shrinking (relative commands, 2-decimal rounding, RDP simplification). ([Gemberg, 2024-03-14](https://www.canva.dev/blog/engineering/behind-the-draw/))
- **Framer.** A new canvas renderer took layer resizes in auto-sized stacks from over 300ms to 90ms per frame; the internals are not published. ([Framer, 2023-09-14 byline](https://www.framer.com/updates/canvas-editing-performance)) The DOM-canvas design page returned 404. **Not verified.**
- **Graphite.** The graph executor caches node outputs so only changed branches recompute; a JIT is planned. ([Graphene guide, undated](https://graphite.art/volunteer/guide/graphene/))
- **Photopea.** The fetched post has no technical content. ([Kutskir, 2017-12-14, dated](https://blog.photopea.com/creating-photopea.html)) Stack claims are secondary. **Not verified.**
- **Linear.** The post only links a talk. ([Artman, 2023-06-29](https://linear.app/blog/scaling-the-linear-sync-engine)) Its architecture is **not verified**, and it is not relevant without multiplayer.

### Browser platform

- **Input.** Chrome 60+ dispatches pointermove and other continuous events just before rAF, and `getCoalescedEvents()` (Chrome 58) recovers the full path. Coalesced events are not hit-tested. ([Tapuska, Chrome 60 era, about 2017, dated](https://developer.chrome.com/blog/aligning-input-events)) `getPredictedEvents()` became Baseline in December 2024. ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getPredictedEvents))
- **Rasterization.** In Chrome 53+, DOM content without `will-change: transform` is re-rastered on scale change; with it, the content stays a fixed bitmap. ([Harrelson, Chrome 53 era, about 2016, dated](https://developer.chrome.com/blog/re-rastering-composite)) This applies to DOM layers; a canvas backing store is a page-owned bitmap.
- **Canvas.** Layer canvases by update rate, pre-render offscreen, round coordinates, batch calls, avoid state churn, and redraw only diffs. ([MDN, modified 2026-08-25](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas))
- **Layout thrash.** Read before you write. Alternating reads and writes forces synchronous layout, which shows up in DevTools' Forced Reflow insight and in LoAF's `forcedStyleAndLayoutDuration`. ([web.dev, updated 2025-05-07](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing))
- **Workers.** `transferControlToOffscreen()` hands a canvas to a worker (Chrome 69, Firefox 105, Safari 16.4), which has no DOM. ([Dresser, undated](https://web.dev/articles/offscreen-canvas))
- **Measurement.** LoAF (Chrome 123+, not Firefox or Safari) reports frames over 50ms with `blockingDuration` and per-script attribution for scripts over 5ms. ([Chrome docs](https://developer.chrome.com/docs/web-platform/long-animation-frames)) INP is good at 200ms or less at p75 and poor above 500ms. ([web.dev, updated 2025-09-02](https://web.dev/articles/inp))
- **Spatial index.** RBush bulk loading is 2–3x faster than inserting one by one and gives 20–30% faster queries. ([README](https://github.com/mourner/rbush))
- **Text editors.** CodeMirror renders only the visible part of a big document and describes changes as values (ranges replaced by text) that map positions and support undo outside the core. ([guide](https://codemirror.net/docs/guide/)) Lezer re-parses by reusing pieces of the old tree and keeps small nodes in flat 16-bit arrays without reusing them. ([Haverbeke, 2019 from memory, date not shown in fetched text](https://marijnhaverbeke.nl/blog/lezer.html))
- **Patches.** Immer's `produceWithPatches` returns forward and inverse patches, which are not guaranteed minimal. ([Immer docs](https://immerjs.github.io/immer/patches/))
- **React.** `useSyncExternalStore` re-renders only when the cached snapshot changes by `Object.is`. ([react.dev](https://react.dev/reference/react/useSyncExternalStore))

## 3. What this means for Popkorn

### What the code does today

Read from the 2026-12-12 working tree.

- **Per committed edit.** `setDeclarations` runs `parseCurrent` (1 parse). Then, for each property, `editOne` calls `locate` on the source and on the edited result (2 parses each). Finally `commitValidated` parses once more. That is 2 + 2N parses. `replaceSource` then sets `player.source`, and `initializePlayer` runs `parse`, `buildSceneGraph`, a new `RenderLoop`, a new backend, `inputTracker.attach` and `syncSize`.
- **Editor.** The source editor (`react-simple-code-editor` + Prism, `source-panel.tsx`) re-tokenizes the whole text on every change. It stays mounted, set to `display:none`, even while collapsed. Other memoized readers of `source`, such as `describeMovability`, may add more parses; I did not trace them.
- **Timings** (bun, median of 7 runs, one machine). For the converted `FIFA world cup preloader…json` (239KB): `parse` 15.1ms, `buildSceneGraph` 11.4ms, Prism tokenization 54.9ms. For the converted `Interactive volume.json` (208KB, 675 nodes, the most in `examples/lottie`): `parse` 12.5ms, `buildSceneGraph` 14.1ms. Untimed: `RenderLoop` and backend creation and the first frame with cold caches.
- **Overlay.** `edit-layer.tsx` `draw()` runs its own rAF loop while anything is selected or hovered. It reads `svg.getBoundingClientRect()` and writes `points`. It then calls `getNodeQuad` up to three times, and each call makes four `sceneToClient` calls that each read `canvas.getBoundingClientRect()` (`runtime/inputs.ts`). It finishes by writing handle styles.
- **Hover.** `hitTestAt` runs on every pointermove with the Select tool (`edit-layer.tsx:742`). It is a full walk with a matrix inverse per node, and measured about 0.39ms per call on the 675-node scene (`hitTestShape`, bun, base state).
- **Undo.** `lib/source-history.ts` stores whole-text snapshots, capped at 100 entries and 8M chars.
- **Zoom.** `components/edit/view.ts` CSS-scales the player wrapper. `syncSize` sizes the backing store from `getBoundingClientRect()`, which includes ancestor transforms, and `initializePlayer` resets `_lastSize` before calling it. Reading the code, after any edit made while zoomed, the backing store is reallocated at zoom × DPR, so it is sharp but unbounded in size at 16x. A zoom change without an edit leaves the old resolution in place, because ResizeObserver does not fire on transforms. This is inferred from the code and was not checked in a browser.

### Do now (cheap, high value)

**1. Stop the editor re-highlighting on every programmatic edit.**
- *Problem:* each commit (canvas, inspector, timeline or agent) makes the mounted editor re-tokenize the whole source and rewrite its DOM. Tokenization alone is about 55ms on 240KB in bun. While visible, the editor also re-lays-out, which the repo comment puts at about 700ms for 340KB.
- *Technique:* while the editor is collapsed, or the change came from outside typing, skip highlighting and run it once on expand or at idle. Later, swap in an editor that renders only its viewport and highlights incrementally, such as CodeMirror 6 with Lezer, which also brings change-set undo.
- *Used by:* CodeMirror (viewport rendering), Lezer (tree reuse), tldraw (do no work for what is not visible).
- *Benefit:* likely the largest single cut per edit on imported scenes. *Cost:* S for the deferral, M for the editor swap.
- *Constraint:* none. The playground may add dependencies (plan decision E1); the parser stays hand-rolled.

**2. Parse once per committed edit.**
- *Problem:* 2 + 2N full parses in `source-edits.ts` plus one in the player. A two-property inspector change on 240KB costs about 7 parses, roughly 90–105ms in bun.
- *Technique:* parse once and apply all splices against that parse's spans, in descending offset order. Validate with one parse of the result, and hand that sheet to the player so it skips its own parse. Do this either through a small `<popkorn-player>` method that accepts a parsed sheet, or a one-entry memo keyed by the source string. First confirm that `buildSceneGraph` does not mutate the AST.
- *Used by:* Figma and CodeMirror, which apply an edit as a value to one current model.
- *Benefit:* saves about (2N + 1) × parse time per edit. *Cost:* S in the playground, S–M for the player handoff.
- *Constraint:* none. The text stays the source of truth.

**3. Read layout once per overlay frame and draw from the player's frame.**
- *Problem:* up to about 13 `getBoundingClientRect` reads per tick, interleaved with writes, likely forcing layout (unmeasured). A second rAF loop means the box can trail the pixels by a frame.
- *Technique:* read the SVG and canvas rects once at the top of `draw()`, and pass them in or get all quads from one player call. Drive `draw()` from the player's frame callback or `popkorn:timeupdate`.
- *Used by:* Figma comment pins (one container transform), the web.dev read-then-write rule. Verify with LoAF `forcedStyleAndLayoutDuration`.
- *Benefit:* no forced layout per frame, and the box moves in the same frame as the shape. *Cost:* S.
- *Constraint:* none. The math stays in the player (invariant 1).

**4. Undo as splices, grouped per gesture and per agent run.**
- *Problem:* each snapshot costs the full scene. The cap leaves about 33 steps for 240KB, and an agent run undoes one edit at a time (an open item in the plan).
- *Technique:* store `{at, removed, inserted}`, derived for any change by trimming the common prefix and suffix (O(n)). Inverting a step is a swap. Group with the existing `coalesceKey`, one key per agent turn.
- *Used by:* tldraw (diffs plus `squashToMark`), Excalidraw (`HistoryDelta`, `EVENTUALLY`), CodeMirror (change sets). Figma's undo principle makes a good test case.
- *Benefit:* thousands of steps in the memory of a few snapshots, and one-step undo for an agent turn. *Cost:* S.
- *Constraint:* none.

**5. Crisp, bounded zoom.**
- *Problem:* the bitmap is soft until the next edit and stale after it. After an edit at high zoom, the reallocated backing store can exceed browser limits: 16x × DPR 2 on an 800px scene is a 25,600px side, while Excalidraw caps at 32767px per side and 16.7M px area.
- *Technique:* put the host's pan and zoom into the player's viewport matrix, where fit and DPR already live (`computeViewport`/`viewportMatrix`, `InputTracker.setViewport`). Size the backing store to the visible area. Keep the CSS transform only during the gesture, then re-render at the new view about 150ms after it settles. Measure the surface without ancestor transforms.
- *Used by:* tldraw (camera, stable zoom during motion), Excalidraw (zoom-keyed bitmaps with caps), Penpot (re-render past a zoom threshold), Figma (tiles).
- *Benefit:* sharp at any zoom, with frame cost bounded by viewport size. *Cost:* M.
- *Constraint:* none. It stays within invariant 6, and `getNodeQuad` and input mapping keep working without a CSS-transform special case.

### Do when it hurts (measure first)

**6. Hover hit-test pre-reject.**
- *Problem:* a full walk per pointermove, about 0.4ms on 675 nodes in bun. This could matter on slower machines or animated large scenes.
- *Technique:* skip the walk when the scene point has not moved, and pre-reject subtrees with cached local AABBs (`getShapeBounds`).
- *Used by:* tldraw (cached geometry and hit regions).
- *Benefit:* cost follows the shapes near the pointer. *Cost:* S.
- *Constraint:* stay on `computeWorldMatrix` and the walk's gating (invariants 1 and 5).

**7. Live preview of the real shape during drag.**
- *Problem:* the ghost shows a quad, not the rendered result, and writing the source on every move rebuilds the player.
- *Technique:* a transient per-node override, applied as a named step in `RenderLoop.resolveNode` next to the `:hover` overrides and cleared on commit, rebuild or Escape.
- *Used by:* Figma (local apply), Excalidraw (new-element canvas, `EVENTUALLY`), tldraw (ephemeral changes squashed into one step).
- *Benefit:* WYSIWYG drag with no source churn. *Cost:* M.
- *Constraint:* must be a step inside the invariant 2 order, never a write to `base`. Add it to the invariant.

**8. Incremental scene patch for value-only edits.**
- *Problem:* a full re-init per edit. Parse and build measured 25–27ms in bun; the rest of re-init is unmeasured.
- *Technique:* when only declaration values in one rule change, update `base` on that rule's nodes and skip `initializePlayer`. Any structural change takes the full path.
- *Used by:* Signia, Figma Materializer, Graphite.
- *Benefit:* keeps time, machine state and caches across edits. *Cost:* L.
- *Constraint:* the text stays the truth only if the patched graph equals a fresh build. Add a test comparing patch-then-snapshot with a full rebuild over gallery and corpus scenes (Signia's advice), plus a dev-mode idle rebuild that asserts equality.

**9. Rule-level re-parse.**
- *Problem:* parsing is O(source) per edit even after item 2.
- *Technique:* re-parse only the rule whose span changed and shift later spans, which is Lezer's reuse idea at rule granularity.
- *Used by:* Lezer, CodeMirror.
- *Benefit:* parse cost follows rule size, not file size. *Cost:* M–L.
- *Constraint:* stays in the hand-rolled parser. No Lezer or tree-sitter in the player.

**10. Virtualize the timeline.**
- *Problem:* `timeline-panel.tsx:272` renders every track, which is costly on imports with hundreds of animated nodes.
- *Technique:* two passes, row IDs first, then data and DOM only for visible rows.
- *Used by:* Figma's layers panel.
- *Benefit:* timeline cost follows the visible rows. *Cost:* M.
- *Constraint:* none.

**11. Spatial index for hit-testing and marquee select.**
- *Problem:* O(n) queries once scenes reach thousands of shapes, or once box select arrives.
- *Technique:* a bulk-loaded R-tree, hand-written to keep zero dependencies. Animated bounds move every frame, so index each node's union of bounds over the timeline, or rebuild per seek.
- *Used by:* tldraw 4.4 (RBush). Atlassian chose a tile hash because its elements move often.
- *Benefit:* O(log n) queries. *Cost:* M.
- *Constraint:* hit tests must still match paint order (invariant 5).

**12. Canvas-drawn overlay.**
- *Problem:* many simultaneous outlines once multi-select or marquee hover lands.
- *Technique:* draw indicators on one overlay canvas instead of SVG elements.
- *Used by:* tldraw 4.4 ("up to 25x" with many shapes), Excalidraw's interactive canvas.
- *Benefit:* overlay cost no longer grows with DOM node count. *Cost:* M.
- *Constraint:* none. Not needed for single selection, where item 3 is the fix.

**13. Parse large agent rewrites in a worker.**
- *Problem:* a 200KB+ `rewrite_scene` parses on the main thread, once in the playground and once in the player.
- *Technique:* the parser is DOM-free, so parse in a worker and transfer the result. This is only useful together with the item 2 handoff.
- *Used by:* Figma (server-side parallel decoding, a distant analogue).
- *Benefit:* takes about 15ms per parse off the main thread. *Cost:* M.
- *Constraint:* none, if the player still builds on the main thread.

### Do not do (does not fit this app)

- **WebGL, WebGPU or WASM renderer (Figma, Rive, Penpot).** It conflicts with the zero-dependency Canvas2D player and with parity across the SVG and Skia backends. Penpot's migration shows the risk.
- **Tile caches (Figma, Penpot).** An animating scene invalidates tiles every frame. The existing group raster cache (`loop.ts` `cacheComposite`) is the right granularity.
- **OffscreenCanvas worker for the live player.** The `getNodeQuad`, `hitTestAt` and input-mapping APIs are synchronous main-thread calls. Export already uses a worker.
- **CRDT, OT or a property-map document model (Figma, Linear).** No multiplayer is planned, and the text stays the source of truth. Take Figma's undo principle as a test case only.
- **Immer or other patch libraries.** The state is one string, and a splice is the minimal patch.
- **Coalesced or predicted pointer events for drag.** A move needs only the latest point. Revisit coalesced events if a freehand pen arrives.
- **A signals library in the player.** It breaks the zero-dependency rule and the pure-time model. Keep the registry's dirty flags.

## 4. What to measure

Use `performance.mark`/`measure` in the playground and LoAF in Chrome. Follow the existing protocol: interleaved A/B, a seek loop rather than rAF in hidden tabs, and `tools/bench-calc.ts`. Reference scenes: the converted `Interactive volume.json` (675 nodes), `FIFA world cup preloader…json` (239KB) and one gallery scene.

| Budget | Target | How |
|---|---|---|
| First painted frame after `initializePlayer` (new `RenderLoop`, backend, cold caches) on the two large scenes | Know the number. It is the unmeasured half of every edit | mark at `source` set, at `popkorn:ready`, and at the first `onFrame` after it |
| Commit-to-frame: pointerup or inspector change → painted frame | ≤ 100ms (Figma's UI-lock line), split into source-edit parses, React commit, highlight, player init | marks at each boundary; LoAF `blockingDuration` |
| Drag-to-paint: `pointermove` `timeStamp` → the rAF that draws the ghost | ≤ 1 frame, with ≤ 4ms of work | `performance.now()` in the draw tick minus `e.timeStamp` |
| Overlay cost per frame while playing with a selection | ≤ 1ms, forced layout 0 | DevTools Forced Reflow insight; LoAF `forcedStyleAndLayoutDuration` |
| Hover hit-test per pointermove | ≤ 1ms p95 in Chrome (0.4ms in bun today) | marks around `hitTestAt` |
| Frame time while playing at 1x, 4x and 16x zoom | p95 ≤ 16.7ms; track max separately (hitches) | seek loop; mean, p95 and max, as Figma does |
| Agent `apply_edit` → painted frame | ≤ 150ms on the large scenes | marks from `executeTool` to the first frame |
| Memory per undo step | splice-sized; 1,000 steps ≤ a few MB | sum of retained string lengths in `SourceHistory`, or heap snapshots before and after 100 edits |
| Parse and build | trend only (12–15ms and 11–14ms in bun today) | the inline bun timing used here, plus one V8 run in Chrome |

For CI, copy Figma's split: a coarse per-change check with a generous margin (20%) to catch O(n) → O(n²) mistakes, and fine comparisons in interleaved local A/B runs.

## 5. Sources

"Dated" means older than about 5 years; platform details may have moved on.

| Source | Org/author | Date | What it gave |
|---|---|---|---|
| https://www.figma.com/blog/building-a-professional-design-tool-on-the-web/ | Figma, Evan Wallace | 2015-12-07 (dated) | Why not DOM, SVG or Canvas2D; tiled WebGL; C++ to asm.js; text-layout gap |
| https://www.figma.com/blog/webassembly-cut-figmas-load-time-by-3x/ | Figma, Evan Wallace | 2017-06-08 (dated) | WASM load time |
| https://www.figma.com/blog/realtime-editing-of-ordered-sequences/ | Figma, Evan Wallace | 2017-03-06 (dated) | Fractional indexing |
| https://www.figma.com/blog/figma-faster/ | Figma, Jamie Wong | 2018-08-13 (dated) | Average and max frame time; 100ms UI-lock targets |
| https://www.figma.com/blog/how-we-built-the-figma-plugin-system/ | Figma, Rudi Chen | 2019-08-22 (dated) | Sandbox tradeoffs; message cost |
| https://www.figma.com/blog/how-figmas-multiplayer-technology-works/ | Figma, Evan Wallace | 2019-10-16 (dated) | Property-map model; undo principle |
| https://www.figma.com/blog/improving-scrolling-comments-in-figma/ | Figma, Kiko Lam | 2020-08-19 (dated) | Store outside Redux; one container transform |
| https://www.figma.com/blog/keeping-figma-fast/ | Figma, Slava Kim and Laurel Woods | 2023-08-29 | Perf CI, 20% margin, hardware lab |
| https://www.figma.com/blog/speeding-up-file-load-times-one-page-at-a-time/ | Figma, Isaac Goldberg and Naomi Jung | 2024-05-22 | Dynamic page loading |
| https://www.figma.com/blog/supporting-faster-file-load-times-with-memory-optimizations-in-rust/ | Figma, Raghav Anand | 2025-06-18 | Flat property vectors |
| https://www.figma.com/blog/figma-rendering-powered-by-webgpu/ | Figma, Alex Ringlein and Luke Anderson | 2025-09-18 | WebGPU migration |
| https://www.figma.com/blog/how-we-rebuilt-the-foundations-of-component-instances/ | Figma, Naomi Jung | 2026-03-17 | Materializer |
| https://www.figma.com/blog/improving-performance-in-the-layers-panel/ | Figma, Shannen Wu and Peter Hayes | 2026-06-11 | Two-pass virtualized panel |
| https://www.figma.com/blog/incremental-frame-loading/ | Figma | snippet only | **Not verified** |
| https://tldraw.dev/blog/introducing-signia | tldraw, Steve Ruiz | 2023-03-02 | Logical clock, incremental derivations |
| https://signia.tldraw.dev/docs/incremental | tldraw | undated | Diff API, generative testing |
| https://tldraw.dev/sdk-features/performance | tldraw | edited 2026-01-31 | Culling, batching, efficient zoom, geometry cache |
| https://tldraw.dev/sdk-features/culling | tldraw | edited 2025-12-20 | Spatial-index culling |
| https://tldraw.dev/sdk-features/history | tldraw | edited 2025-12-20 | Diffs, marks, squash |
| https://tldraw.dev/releases/v4.4.0 | tldraw | edited 2026-02-18 | RBush; canvas indicators |
| https://tldraw.dev/blog/back-to-content | tldraw, Steve Ruiz and Ani Krishnan | 2026-01-10 | Culled vs not visible |
| https://github.com/excalidraw/excalidraw (renderer, `renderElement.ts`, `history.ts`, `captureUpdate.ts`) | Excalidraw | `master`, 2026-12-12 | Three canvases, zoom-keyed cache and caps, delta undo |
| https://penpot.app/blog/penpots-new-rendering-system/ | Penpot, Aitor Moreno Melcón | 2025-11-19 | Tile cache and eviction |
| https://raw.githubusercontent.com/penpot/penpot/develop/render-wasm/docs/tile_rendering.md | Penpot | `develop` | Tile size, invalidation, progressive render |
| https://raw.githubusercontent.com/penpot/penpot/develop/render-wasm/README.md | Penpot | `develop` | Rust, Skia, Emscripten |
| community.penpot.app WebGL-renderer threads | Penpot community | 2025–2026 | **Snippets only, not verified** |
| https://rive.app/blog/rive-renderer-now-open-source-and-available-on-all-platforms | Rive, Valerie Veteto | 2024-03-19 (byline) | GPU paths; why they left Skia and Canvas2D |
| https://rive.app/docs/runtimes/cpp/overview | Rive | undated | One C++ runtime |
| https://help.lottiefiles.com/hc/en-us/articles/15417977526041-what-is-lottie-creator | LottieFiles | 2026-01-21 | ThorVG in Creator |
| https://cavalry.studio/docs/web-player/ | Scene Group | snippet only | **Not verified** |
| https://raw.githubusercontent.com/motion-canvas/motion-canvas/main/packages/core/src/app/PlaybackManager.ts | Motion Canvas | `main` | Seek by replay |
| https://github.com/theatre-js/theatre | Theatre.js | undated | core/studio split |
| https://www.atlassian.com/engineering/rendering-like-butter-a-confluence-whiteboards-story | Atlassian, Abhi Kishore | 2023-08-08 | WebGL numbers, tile index, culling |
| https://www.canva.dev/blog/engineering/behind-the-draw/ | Canva, Alex Gemberg | 2024-03-14 | Input buffering, stroke segmenting |
| https://www.framer.com/updates/canvas-editing-performance | Framer | 2023-09-14 (byline) | Renderer numbers only |
| https://graphite.art/volunteer/guide/graphene/ | Graphite | undated | Memoized graph |
| https://blog.photopea.com/creating-photopea.html | Photopea, Ivan Kutskir | 2017-12-14 (dated) | No technical content |
| https://linear.app/blog/scaling-the-linear-sync-engine | Linear, Tuomas Artman | 2023-06-29 | Talk link only |
| https://developer.chrome.com/blog/aligning-input-events | Chrome, Dave Tapuska | Chrome 60 era, about 2017 (dated) | rAF-aligned input, coalesced events |
| https://developer.chrome.com/blog/re-rastering-composite | Chrome, Chris Harrelson | Chrome 53 era, about 2016 (dated) | Re-raster on scale (DOM only) |
| https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getPredictedEvents | MDN | Baseline Dec 2024 | Predicted events |
| https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas | MDN | modified 2026-08-25 | Canvas optimization list |
| https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing | web.dev | updated 2025-05-07 | Read-then-write |
| https://web.dev/articles/offscreen-canvas | web.dev, Tim Dresser | undated | OffscreenCanvas |
| https://developer.chrome.com/docs/web-platform/long-animation-frames | Chrome | undated (Chrome 123) | LoAF |
| https://web.dev/articles/inp | web.dev | updated 2025-09-02 | INP |
| https://github.com/mourner/rbush | Vladimir Agafonkin | undated | R-tree numbers |
| https://codemirror.net/docs/guide/ | CodeMirror | undated | Viewport rendering, change values |
| https://marijnhaverbeke.nl/blog/lezer.html | Marijn Haverbeke | 2019 (from memory) | Incremental re-parse |
| https://immerjs.github.io/immer/patches/ | Immer | undated | Patches |
| https://react.dev/reference/react/useSyncExternalStore | React | undated | External stores |

Not confirmed from a fetched primary page:
- whether the Rive editor runs the shared runtime;
- Jitter's engine, Cavalry's web internals and Photopea's stack;
- Framer's DOM canvas, Theatre's dataverse and Linear's object pool;
- the Penpot community performance reports;
- the Lezer post's date;
- Figma's font handling (not researched);
- whether `buildSceneGraph` mutates the AST (item 2 depends on it);
- the zoom-resize behavior in "Zoom" under "What the code does today", which comes from reading the code, not from a browser;
- browser timings: all local timings are bun/JSC, not Chrome.
