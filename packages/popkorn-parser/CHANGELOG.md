# @popkorn/parser

## 0.5.2

### Patch Changes

- f18c52e: Hover ends when the mouse leaves the player, and a tap no longer counts as a long press. A symbol copy's `:hover` or `:state()` block now adds to the symbol's own instead of replacing it. Scene length counts `time-offset`, `time-scale` and `time-remap`, and `box-shadow` blurs as sharply as in CSS. Numbers like `.5s` and `+2px` parse after a keyword. SVG import places masks correctly and clips by a `<use>` of a shape; Figma import places gradients, grouped layers and the stage correctly. Lottie import keeps similarly named images apart and accepts quotes in their names; Lottie export includes corner radii that start to change partway through.

## 0.5.1

No changes in this release.

## 0.5.0

### Minor Changes

- 6c29c23: Experimental `type: particles`: one node that draws thousands of grains from per-grain formulas (`count`, `x`, `y`, `size`, `grain-opacity`, `fill-position`, `emit-from`). Draws on the GPU in browsers with a CPU fallback, and also in the SVG and React Native renderers. Lottie export turns grains into keyframed dots, up to 1,000 per field.

## 0.4.0

No changes in this release.

## 0.3.0

### Minor Changes

- 7e4edeb: `@function --name(--arg: default) { result: …; }` names a formula that any value can call as `--name(…)`.
- 1ab6a3a: `:root { random-seed: 1; }` keeps `random()` values stable while you edit a scene. Without it, any edit can still reroll them.

## 0.2.13

### Patch Changes

- 90e9ade: More of the CSS you already write now works: percentage opacity, `rgb(0 0 0 / 0.2)`, `transparent`, several `:root` blocks, and `var()` in gradients, filters, hover styles and timings. An easing that overshoots no longer blanks the player, `play()` resumes after `pause()`, and idle or off-screen players stop drawing. SVG import keeps horizontal and vertical lines, Figma text and `<use>` styling; Lottie export follows fast motion more closely. `popkorn-convert` and `popkorn-minify` run on plain Node, and `<PopkornView>` reports a broken scene through `onError`.

## 0.2.12

No changes in this release.

## 0.2.11

No changes in this release.

## 0.2.10

No changes in this release.

## 0.2.9

### Patch Changes

- 45c42db: `rad`, `grad` and `turn` angles now resolve to degrees in transforms, `offset-rotate`, `hue-rotate()`, `hsl()` hues and gradient angles, in static values, `@keyframes` and `var()` bindings. The player exports `getPropHandler`, and the parser exports `toCanonical`.
- 68aae44: A Lottie parity pass: `:root { duration }` sets the scene length, a group with opacity composites as one image, masks take a list of layers folded by `mask-composite`, and the Lottie importer is corrected to match.

## 0.2.8

No changes in this release.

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

## 0.2.6

### Patch Changes

- 2deef14: Fix published packages for strict ESM consumers: explicit `.js` extensions in all relative imports (plain Node and Webpack 5 could not resolve the dist output), and fix the publish script so `@popkorn/converters` gets its `workspace:*` deps resolved and dist-pointing entry fields applied (it was uninstallable via npm).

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

## 0.2.4

### Patch Changes

- 9b3430e: Fix `renderer="svg"` being silently ignored. The component held its live backend
  in a private field named `renderer`, which shadowed the public attribute name —
  so an embedder assigning `el.renderer = "svg"` (how React passes props to custom
  elements) had it overwritten at init, and the backend never switched. The field
  is now `backend`, `renderer` is a reflecting property, and it is an observed
  attribute, so swapping backends at runtime re-initializes and restores the
  timeline position and play state instead of being read once at startup.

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

## 0.2.2

### Patch Changes

- ae3646f: Reactive `calc()` now compiles to a postfix VM with per-frame variable memoization
  and batched multi-lane runs for structurally identical programs. Adds the CSS
  Values 5 `random()` primitive, optional `round()` step, `sibling-index()`/
  `sibling-count()`, and a `repeat` property that expands into sibling nodes.
  Fixes sparse per-property keyframe interpolation, zero-length moveto gaps in
  motion paths, and `calc()` percent folding inside fractions. Adds a work-in-progress
  Figma motion export path to the converters.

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

- c5625eb: Warn (`unit-has-no-effect`) when a declaration value uses `em`/`rem` — Popkorn
  lengths are unitless scene coordinates, not font-relative, so these units
  parse and round-trip but were silently implying behavior that doesn't exist.

## 0.2.0

### Minor Changes

- 0c68292: Namespace player DOM events under `popkorn:` and add pointer interactivity.

  Events now dispatch as `popkorn:click`, `popkorn:load`, `popkorn:complete` and
  friends instead of their bare names, so a host page can tell a player event from
  a native one. Click resolution walks the full tree rather than only top-level
  nodes, and the new `cursor: pointer` property lets a node advertise itself as
  clickable.

  Breaking: listeners bound to the old un-namespaced event names must be renamed.

## 0.1.1

### Patch Changes

- 38bde24: Add repository/homepage/bugs metadata so npm pages link back to the source repo.
