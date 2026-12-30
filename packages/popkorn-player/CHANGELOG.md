# @popkorn/player

## 0.5.2

### Patch Changes

- f18c52e: Hover ends when the mouse leaves the player, and a tap no longer counts as a long press. A symbol copy's `:hover` or `:state()` block now adds to the symbol's own instead of replacing it. Scene length counts `time-offset`, `time-scale` and `time-remap`, and `box-shadow` blurs as sharply as in CSS. Numbers like `.5s` and `+2px` parse after a keyword. SVG import places masks correctly and clips by a `<use>` of a shape; Figma import places gradients, grouped layers and the stage correctly. Lottie import keeps similarly named images apart and accepts quotes in their names; Lottie export includes corner radii that start to change partway through.
- c1e8e3f: A `stroke-width` of 0 no longer draws a thin line on React Native, and text whose font name contains a symbol, such as `"Salt & Co"`, keeps its size and weight.
- ecd1e25: Scenes take less work per frame: nodes that never change are no longer reset, and the canvas gets a transform or opacity only when something is drawn with it. A `stroke-width` of 0 no longer draws a thin line on canvas, and an unknown color name paints black instead of the parent's color.
- Updated dependencies [f18c52e]
  - @popkorn/parser@0.5.2

## 0.5.1

### Patch Changes

- @popkorn/parser@0.5.1

## 0.5.0

### Minor Changes

- 6c29c23: Experimental `type: particles`: one node that draws thousands of grains from per-grain formulas (`count`, `x`, `y`, `size`, `grain-opacity`, `fill-position`, `emit-from`). Draws on the GPU in browsers with a CPU fallback, and also in the SVG and React Native renderers. Lottie export turns grains into keyframed dots, up to 1,000 per field.

### Patch Changes

- 0b9e24c: Unquoted font names of several words (`font-family: Arial Black, sans-serif`) draw in that font; the name used to be dropped.
- Updated dependencies [6c29c23]
  - @popkorn/parser@0.5.0

## 0.4.0

### Patch Changes

- @popkorn/parser@0.4.0

## 0.3.0

### Minor Changes

- 7e4edeb: `@function --name(--arg: default) { result: …; }` names a formula that any value can call as `--name(…)`.
- 1ab6a3a: `:root { random-seed: 1; }` keeps `random()` values stable while you edit a scene. Without it, any edit can still reroll them.
- 7e4edeb: Children of a `@define` can use `repeat:`, with the count set per instance through a scoped custom property.
- 1d0b505: Custom properties now work on any element, not just `:root`. The element and its descendants see the value, so `--i: sibling-index()` gives a repeated copy's children its index, and a symbol can take parameters: `#b { use: petal; --len: 90px; }`. Out-of-scope and self-referencing properties are reported.

### Patch Changes

- 7e4edeb: Text exports to Lottie as outlines in the browser. Without a canvas (Node, Bun) it is still dropped with a warning.
- 5a0cde7: `mask: #id` inside a repeated element or a symbol now uses that copy's own mask shape instead of failing to build.
- Updated dependencies [7e4edeb]
- Updated dependencies [1ab6a3a]
  - @popkorn/parser@0.3.0

## 0.2.13

### Patch Changes

- 90e9ade: More of the CSS you already write now works: percentage opacity, `rgb(0 0 0 / 0.2)`, `transparent`, several `:root` blocks, and `var()` in gradients, filters, hover styles and timings. An easing that overshoots no longer blanks the player, `play()` resumes after `pause()`, and idle or off-screen players stop drawing. SVG import keeps horizontal and vertical lines, Figma text and `<use>` styling; Lottie export follows fast motion more closely. `popkorn-convert` and `popkorn-minify` run on plain Node, and `<PopkornView>` reports a broken scene through `onError`.
- Updated dependencies [90e9ade]
  - @popkorn/parser@0.2.13

## 0.2.12

### Patch Changes

- @popkorn/parser@0.2.12

## 0.2.11

### Patch Changes

- b6a0c7c: Gradients take the usual CSS directions, positions and sizes: `to right`, `to top left`, `circle at 30% 30%`, `at top`, `closest-side` and the rest. Percentages in a gradient position are now relative to the shape's box instead of being read as pixels, `at` works without a radius, and an unknown word is skipped instead of stopping the scene from rendering.
- b6a0c7c: Lottie export carries box-shadows, stacked blurs and oval rect corners, keeps drop shadows from being cut off, switches `steps()` on the right frame, keeps morphs smooth and gradients painting when they change type or colour count, and applies a blend, mask or blur to a split group once. Export warnings are faster to list and name only what is really lost.
- b6a0c7c: `d` morphs between any two paths, whatever their commands or point counts.
- b6a0c7c: Blurred or stroked paths using `A`, `S` or `T` are no longer cropped, animated gradients keep their oklab or oklch blending, repeating gradient stops stay in order, and `use:` and `repeat` overrides keep every named `:state()`.
- b6a0c7c: Bundlers can drop unused player exports.
- b6a0c7c: Text strokes follow `paint-order`, `stroke-linejoin` and `stroke-miterlimit`, font names with a word that starts with a digit work unquoted, and `time-remap` accepts an easing from `var()`.
- b6a0c7c: A scene is capped at 100,000 nodes.
- @popkorn/parser@0.2.11

## 0.2.10

### Patch Changes

- ffdb0b2: `<popkorn-player>` `hitTestAt()` with a `tolerance` no longer picks the unpainted interior of a stroke-only shape, so what shows through it can be selected.
- @popkorn/parser@0.2.10

## 0.2.9

### Patch Changes

- 45c42db: `rad`, `grad` and `turn` angles now resolve to degrees in transforms, `offset-rotate`, `hue-rotate()`, `hsl()` hues and gradient angles, in static values, `@keyframes` and `var()` bindings. The player exports `getPropHandler`, and the parser exports `toCanonical`.
- 68aae44: `cubic-bezier()` easing falls back to bisection where the solver did not converge, and the Lottie importer floors layer in and out points to the millisecond.
- 45c42db: `<popkorn-player>` caps its canvas backing store at 8192 px per side and 16 MP in area, lowering the effective pixel ratio when a CSS-scaled ancestor would otherwise push it past browser canvas limits.
- 68aae44: A fading group reuses its cached raster while only its opacity changes, and the slower blend modes composite in a scratch canvas.
- 68aae44: A Lottie parity pass: `:root { duration }` sets the scene length, a group with opacity composites as one image, masks take a list of layers folded by `mask-composite`, and the Lottie importer is corrected to match.
- 68aae44: `offset-rotate: auto` follows the curve tangent along a motion path.
- f64142d: `<popkorn-player>` adds `getNodeQuad()`, `pointToNodeParent()`, `getNodeKey()` and `hitTestAt()` for editor selection and dragging, addressed by id or by a unique node key, and an `interactive` attribute that suspends pointer-driven scene behaviour. Pointer mapping now holds under a CSS scale or translate on an ancestor.
- 1166541: `<popkorn-player>` adds `pointToNodeLocal()`, a client point in a node's own local space, for editors that reshape a node's geometry.
- c74dd30: `<popkorn-player>` `hitTestAt()` takes an optional `{ tolerance }` in client px that also picks strokes and thin lines, and the new `setPreviewTransform()` and `clearPreviewTransforms()` show an editor drag on the real artwork without rewriting the scene source.
- 00251cd: `<popkorn-player>` adds `resize()`, which re-measures the element and resizes the canvas backing store, so a host that zooms it with a CSS transform can re-render it sharply once the zoom settles.
- bf80b4e: `interactive="false"` now holds the scene still: `input()` sources read their rest values instead of tracking the pointer and scroll, and every `@machine` returns to its `initial` state and stays there until interactivity is back.
  
  While non-interactive, `setPreviewState(machine, state)` and `setPreviewPointerState(ref, kind)` let an editor preview a machine state or a node's `:hover`/`:active` styles, and `getMachines()` lists every machine's states and initial state.
- 339c96b: Scene text no longer picks up the host page's font-feature, font-variation, kerning, spacing and smoothing CSS, so it renders the same while a group fades as when it is still, and the same on every page.
- e84b1b8: `<popkorn-player>` gains a `controls-end` slot, keeps its built-in controls in step with `pause()`, `resume()` and `seek()`, and adds `selector` to the `popkorn:click` detail.
- Updated dependencies [45c42db]
- Updated dependencies [68aae44]
  - @popkorn/parser@0.2.9

## 0.2.8

### Patch Changes

- fb74439: Support `matrix(a, b, c, d, e, f)` in `transform`: it decomposes onto the translate/rotate/scale/skewX channels, so it animates like the other transform functions.
- @popkorn/parser@0.2.8

## 0.2.7

### Patch Changes

- 11d3fcf: - Breaking (API cleanup): about 60 unused exports removed from `@popkorn/player` (internal factories, matrix helpers, scene-node helpers and many internal types) and a few from `@popkorn/parser` (`minify`/`format`/`crushSource`; use `serialize(sheet, { minify, crush })`). `Renderer.clear()` and `supportsRasterCache()` are gone from the renderer interface, and `RenderLoop` now takes `(renderer, scheduler?)`.
  - Crush output is much smaller: identical `@keyframes` merge, path data is written as compact relative commands, and single-use path variables are inlined.
  - Truncated path data renders up to the error instead of throwing; after `Z`, the next command starts from the subpath start in Canvas2D and Skia, as in SVG. Odd-length dash arrays render the same on all backends.
  - `random()` operands now resolve static `var()`s, fold `sibling-index()` and keep `round()`'s rounding mode; crush renames variables used inside `random()`.
  - Malformed `var()`, keyframe selectors and state-machine triggers report a positioned parse error instead of producing NaN or a null name.
  - All 148 CSS named colors are recognized everywhere, with no false unknown-color warnings; `rgb()`/`hsl()` parsing follows CSS Color 4 (percent channels, space syntax, bare-number saturation/lightness).
  - State-machine scenes hit-test once per frame instead of twice.
  - Lottie import: 3D layers flatten like lottie-web instead of losing their rotation; parented layers stack in exact Lottie order and stay visible outside their parent's in/out window; animation segments cut by the comp's in/out points keep their easing.
  - SVG import recognizes every CSS named color.
- 470421f: - `oklab()`/`oklch()` colors, with Oklab interpolation for animated colors.
  - `input(time)` follows timeline time, so seek, pause and export drive it; `sceneExportLength()` reports the frame range an offline export should cover, with a suggested length for open-ended (perpetual, state-machine, `input(time)`-driven) scenes.
  - `popkorn2lottie`: a sampled Popkorn → Lottie JSON exporter in `@popkorn/converters`.
- 0cedd58: - A `rect` with only `rx` (or only `ry`) now rounds both axes, as in SVG; Canvas2D previously drew square corners.
- ea44d08: - `:state()`/`:hover`/`:active` blocks can override `content`, `font-family`, `font-weight` and `text-anchor`/`text-align` (instant snap, reverted on exit).
  - Text bounds re-measure when content or font changes, so hit areas and filter regions no longer go stale.
- a45c92e: - A trimmed round-capped stroke no longer flashes a dot at the path start while `trim-start` retracts toward 100%.
- Updated dependencies [11d3fcf]
- Updated dependencies [470421f]
  - @popkorn/parser@0.2.7

## 0.2.6

### Patch Changes

- 2deef14: Fix published packages for strict ESM consumers: explicit `.js` extensions in all relative imports (plain Node and Webpack 5 could not resolve the dist output), and fix the publish script so `@popkorn/converters` gets its `workspace:*` deps resolved and dist-pointing entry fields applied (it was uninstallable via npm).
- Updated dependencies [2deef14]
  - @popkorn/parser@0.2.6

## 0.2.5

### Patch Changes

- 0baa141: Fix four cases where the composite region under-reported what the render walk
  paints, silently clipping or dropping content inside a filter or mask:

  - Miter joins are padded by `miterLimit x width / 2`, not a flat stroke width —
    an ordinary sharp corner at the default limit reaches twice as far and was
    being chopped.
  - A zero-area box with a stroke is kept instead of culled: a zero-length subpath
    with a round cap paints a full dot (a routine converted-Lottie idiom) and was
    being dropped entirely, not merely clipped.
  - Filter lists compose sequentially, so their reaches accumulate. Taking the
    per-side maximum truncated `blur() drop-shadow()` chains with a hard edge once
    the node sat inside another composite's clip.
  - An image sized by its `object-view-box` crop uses the crop's size; one whose
    natural size isn't known until the decode lands widens the region to the whole
    buffer rather than being culled.

  Also guards `attributeChangedCallback` against no-op writes, so a framework
  re-asserting the same attribute each render no longer rebuilds the scene and
  discards state-machine and interaction state.

- Updated dependencies [0baa141]
  - @popkorn/parser@0.2.5

## 0.2.4

### Patch Changes

- 9b3430e: Fix `renderer="svg"` being silently ignored. The component held its live backend
  in a private field named `renderer`, which shadowed the public attribute name —
  so an embedder assigning `el.renderer = "svg"` (how React passes props to custom
  elements) had it overwritten at init, and the backend never switched. The field
  is now `backend`, `renderer` is a reflecting property, and it is an observed
  attribute, so swapping backends at runtime re-initializes and restores the
  timeline position and play state instead of being read once at startup.
- Updated dependencies [9b3430e]
  - @popkorn/parser@0.2.4

## 0.2.3

### Patch Changes

- b003544: Canvas2D filter and mask composites now clear, clip and blit only the device
  region their subtree can paint into, instead of the whole backing buffer. A new
  `scene/bounds.ts` computes that region — mirroring the render walk's visibility
  gating, folding in each node's own filter bleed so a blurred descendant widens
  its ancestor, and padding for stroke, antialiasing and text ink. Mask regions
  intersect content with the mask only for non-inverted modes, since an inverted
  mask preserves content by being transparent.

  Composite cost now scales with the element rather than the viewport, which
  mainly helps browsers where canvas filters aren't GPU-backed: filter-heavy
  scenes measure 1.4x-5x faster per frame in Firefox. Rendering is unchanged.

- Updated dependencies [b003544]
  - @popkorn/parser@0.2.3

## 0.2.2

### Patch Changes

- ae3646f: Reactive `calc()` now compiles to a postfix VM with per-frame variable memoization
  and batched multi-lane runs for structurally identical programs. Adds the CSS
  Values 5 `random()` primitive, optional `round()` step, `sibling-index()`/
  `sibling-count()`, and a `repeat` property that expands into sibling nodes.
  Fixes sparse per-property keyframe interpolation, zero-length moveto gaps in
  motion paths, and `calc()` percent folding inside fractions. Adds a work-in-progress
  Figma motion export path to the converters.
- Updated dependencies [ae3646f]
  - @popkorn/parser@0.2.2

## 0.2.1

### Patch Changes

- 5c6252b: Add the css-values-4 math functions to `calc()` — `sin`, `cos`, `tan`, `asin`,
  `acos`, `atan`, `atan2`, `hypot`, `sqrt`, `pow`, `mod`, `rem`, `abs`, `sign`,
  `round` (with strategies), `log`, `exp`, and the `e`/`pi` constants — with CSS
  semantics (angle units `deg`/`grad`/`rad`/`turn`, divisor/dividend sign rules
  for `mod`/`rem`). Works in static folding and per-frame reactive expressions.

  Make `display` and `z-index` drivable per frame: `display: none` (or a
  `var()`/`calc()` binding, 0 → hidden) removes a node and its subtree from both
  rendering and hit-testing; `z-index` accepts `var()`/`calc()` bindings and
  `@keyframes` (integer-rounded), with paint order and reversed hit-test order
  staying in lockstep.

- 55d11fc: Add `object-view-box` source cropping to image nodes (sprite sheets).

  `object-view-box: xywh(<x> <y> <w> <h>)` crops an image's source to a sub-rect
  (in image pixels) before it scales into the node's box — the CSS property for
  cropping a replaced element. It's the missing piece for sprite-sheet animation:
  one bitmap, N frames, `steps(N)` @keyframes paging the crop's `x` one frame per
  step. The four components are animatable (each interpolates, so `steps()` pages
  discrete frames) and bindable via `var()`/`input()`/`calc()`, so a host can drive
  the frame with `setVariable('--frame', n)`. `none` (default) draws the whole
  bitmap; a zero/negative crop draws nothing; only the `xywh()` form is supported.

  Realized across all three backends: Canvas2D 9-arg `drawImage`, Skia
  `drawImageRect`, and SVG via a nested `<svg viewBox>` crop. The crop geometry
  lives in the shared render walk; the `Renderer.drawImage` primitive gains
  optional `sx/sy/sw/sh` source-rect args.

- Updated dependencies [5c6252b]
- Updated dependencies [55d11fc]
- Updated dependencies [c5625eb]
  - @popkorn/parser@0.2.1

## 0.2.0

### Minor Changes

- 0c68292: Make `time-remap` animatable, and report unbounded scenes honestly.

  `time-remap` can now be driven by keyframes, so a state machine can play a
  segment of a subtree's timeline. Alongside it, a scene with no honest end — a
  state machine, or one whose animations all loop `infinite` — now free-runs its
  clock instead of wrapping at a nominal duration, and `RenderLoop.duration`
  reports `Infinity` for it rather than a finite total that playback ignores.

  Breaking: `duration` can now be `Infinity`. A host reading it (to size a
  scrubber, say) must handle that; the bundled controls hide the seeker.

- 0c68292: Namespace player DOM events under `popkorn:` and add pointer interactivity.

  Events now dispatch as `popkorn:click`, `popkorn:load`, `popkorn:complete` and
  friends instead of their bare names, so a host page can tell a player event from
  a native one. Click resolution walks the full tree rather than only top-level
  nodes, and the new `cursor: pointer` property lets a node advertise itself as
  clickable.

  Breaking: listeners bound to the old un-namespaced event names must be renamed.

### Patch Changes

- 0c68292: Parse compact path data written by svgo and Illustrator.

  Runs of numbers packed without separators (`1.5.5`, `10-20`) now tokenize
  correctly, and arc flags packed against their following number (`a5 5 0 015 5`)
  are read as flags rather than swallowed into it. Both shapes are what real
  optimized SVG exports contain; they previously produced wrong geometry.

- Updated dependencies [0c68292]
  - @popkorn/parser@0.2.0

## 0.1.1

### Patch Changes

- 38bde24: Add repository/homepage/bugs metadata so npm pages link back to the source repo.
- Updated dependencies [38bde24]
  - @popkorn/parser@0.1.1
