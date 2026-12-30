# @popkorn/converters

## 0.5.2

### Patch Changes

- f18c52e: Hover ends when the mouse leaves the player, and a tap no longer counts as a long press. A symbol copy's `:hover` or `:state()` block now adds to the symbol's own instead of replacing it. Scene length counts `time-offset`, `time-scale` and `time-remap`, and `box-shadow` blurs as sharply as in CSS. Numbers like `.5s` and `+2px` parse after a keyword. SVG import places masks correctly and clips by a `<use>` of a shape; Figma import places gradients, grouped layers and the stage correctly. Lottie import keeps similarly named images apart and accepts quotes in their names; Lottie export includes corner radii that start to change partway through.
- Updated dependencies [f18c52e]
- Updated dependencies [c1e8e3f]
- Updated dependencies [ecd1e25]
  - @popkorn/parser@0.5.2
  - @popkorn/player@0.5.2

## 0.5.1

### Patch Changes

- 19fd2b1: `popkornExportWarnings` no longer runs out of memory on very large scenes: it returns a single "scene too large to check for Lottie" warning instead.
- @popkorn/parser@0.5.1
  - @popkorn/player@0.5.1

## 0.5.0

### Minor Changes

- 6c29c23: Experimental `type: particles`: one node that draws thousands of grains from per-grain formulas (`count`, `x`, `y`, `size`, `grain-opacity`, `fill-position`, `emit-from`). Draws on the GPU in browsers with a CPU fallback, and also in the SVG and React Native renderers. Lottie export turns grains into keyframed dots, up to 1,000 per field.

### Patch Changes

- 366204d: A quote or backslash in a Lottie or Figma image name no longer breaks the converted scene.
- Updated dependencies [0b9e24c]
- Updated dependencies [6c29c23]
  - @popkorn/player@0.5.0
  - @popkorn/parser@0.5.0

## 0.4.0

### Minor Changes

- 6848dff: Lottie repeaters import as `repeat:` nodes instead of being dropped, and `--symbols` now also covers parts that hold their own mask.

### Patch Changes

- @popkorn/parser@0.4.0
  - @popkorn/player@0.4.0

## 0.3.0

### Minor Changes

- 7e4edeb: `@function --name(--arg: default) { result: …; }` names a formula that any value can call as `--name(…)`.
- 7e4edeb: Text exports to Lottie as outlines in the browser. Without a canvas (Node, Bun) it is still dropped with a warning.

### Patch Changes

- 1d0b505: Custom properties now work on any element, not just `:root`. The element and its descendants see the value, so `--i: sibling-index()` gives a repeated copy's children its index, and a symbol can take parameters: `#b { use: petal; --len: 90px; }`. Out-of-scope and self-referencing properties are reported.
- Updated dependencies [7e4edeb]
- Updated dependencies [7e4edeb]
- Updated dependencies [5a0cde7]
- Updated dependencies [1ab6a3a]
- Updated dependencies [7e4edeb]
- Updated dependencies [1d0b505]
  - @popkorn/parser@0.3.0
  - @popkorn/player@0.3.0

## 0.2.13

### Patch Changes

- 90e9ade: More of the CSS you already write now works: percentage opacity, `rgb(0 0 0 / 0.2)`, `transparent`, several `:root` blocks, and `var()` in gradients, filters, hover styles and timings. An easing that overshoots no longer blanks the player, `play()` resumes after `pause()`, and idle or off-screen players stop drawing. SVG import keeps horizontal and vertical lines, Figma text and `<use>` styling; Lottie export follows fast motion more closely. `popkorn-convert` and `popkorn-minify` run on plain Node, and `<PopkornView>` reports a broken scene through `onError`.
- Updated dependencies [90e9ade]
  - @popkorn/parser@0.2.13
  - @popkorn/player@0.2.13

## 0.2.12

### Patch Changes

- ad879fd: Imported Lottie scenes are about a quarter smaller: identical animations share one `@keyframes`, paths use compact notation, nested ids no longer repeat their parent's name, and holds and linear easings are written plainly. `convertLottie(json, { symbols: true })` and `popkorn-convert --symbols` also write large repeated parts once, as `@define` symbols.
- @popkorn/parser@0.2.12
  - @popkorn/player@0.2.12

## 0.2.11

### Patch Changes

- b6a0c7c: Lottie export carries box-shadows, stacked blurs and oval rect corners, keeps drop shadows from being cut off, switches `steps()` on the right frame, keeps morphs smooth and gradients painting when they change type or colour count, and applies a blend, mask or blur to a split group once. Export warnings are faster to list and name only what is really lost.
- b6a0c7c: Lottie import matches lottie-web and thorvg much more closely. Trims, masks, parenting, stroke order, animated gradients, 3D rotation, slots, reversed precomps and mixed easing are corrected; blur and dash offset animate; and text keeps its tracking, line breaks, box wrapping and keyframed documents. Audio and unknown layers warn instead of blocking the file.
- Updated dependencies [b6a0c7c]
- Updated dependencies [b6a0c7c]
- Updated dependencies [b6a0c7c]
- Updated dependencies [b6a0c7c]
- Updated dependencies [b6a0c7c]
- Updated dependencies [b6a0c7c]
- Updated dependencies [b6a0c7c]
  - @popkorn/player@0.2.11
  - @popkorn/parser@0.2.11

## 0.2.10

### Patch Changes

- Updated dependencies [ffdb0b2]
  - @popkorn/player@0.2.10
  - @popkorn/parser@0.2.10

## 0.2.9

### Patch Changes

- 68aae44: `cubic-bezier()` easing falls back to bisection where the solver did not converge, and the Lottie importer floors layer in and out points to the millisecond.
- 68aae44: Lottie export keeps holds as hold keyframes, fits eased segments to bezier keys instead of sampling them, and now carries blend modes, drop shadows and mask lists.
- 68aae44: A Lottie parity pass: `:root { duration }` sets the scene length, a group with opacity composites as one image, masks take a list of layers folded by `mask-composite`, and the Lottie importer is corrected to match.
- Updated dependencies [45c42db]
- Updated dependencies [68aae44]
- Updated dependencies [45c42db]
- Updated dependencies [68aae44]
- Updated dependencies [68aae44]
- Updated dependencies [68aae44]
- Updated dependencies [f64142d]
- Updated dependencies [1166541]
- Updated dependencies [c74dd30]
- Updated dependencies [00251cd]
- Updated dependencies [bf80b4e]
- Updated dependencies [339c96b]
- Updated dependencies [e84b1b8]
  - @popkorn/parser@0.2.9
  - @popkorn/player@0.2.9

## 0.2.8

### Patch Changes

- af40a06: Convert skew instead of dropping it: Lottie layer skew (`sk`/`sa`, static and animated) maps onto rotate/scale/skewX matching lottie-web's matrix, and SVG shear, `skewX`/`skewY` SMIL and `skew()`/`matrix()` keyframes map onto the node's skewX instead of baking geometry.
- Updated dependencies [fb74439]
  - @popkorn/player@0.2.8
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
- Updated dependencies [11d3fcf]
- Updated dependencies [470421f]
- Updated dependencies [0cedd58]
- Updated dependencies [ea44d08]
- Updated dependencies [a45c92e]
  - @popkorn/parser@0.2.7
  - @popkorn/player@0.2.7

## 0.2.6

### Patch Changes

- 2deef14: Fix published packages for strict ESM consumers: explicit `.js` extensions in all relative imports (plain Node and Webpack 5 could not resolve the dist output), and fix the publish script so `@popkorn/converters` gets its `workspace:*` deps resolved and dist-pointing entry fields applied (it was uninstallable via npm).
- Updated dependencies [2deef14]
  - @popkorn/parser@0.2.6
  - @popkorn/player@0.2.6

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
  - @popkorn/player@0.2.5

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
  - @popkorn/player@0.2.4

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
  - @popkorn/player@0.2.3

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
  - @popkorn/player@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [5c6252b]
- Updated dependencies [55d11fc]
- Updated dependencies [c5625eb]
  - @popkorn/parser@0.2.1
  - @popkorn/player@0.2.1

## 0.2.0

### Minor Changes

- 0c68292: Convert style-carried filters, and tolerate real-world SVG quirks.

  Filters declared via `style="filter: ..."` now convert, including Adobe's
  multi-primitive drop-shadow chains, which collapse into a single Popkorn
  `box-shadow`. The reader also accepts what optimizers and editors actually
  emit: svgo-compacted numbers, CSS units on geometry, a leading BOM, and
  `!important` on declarations.

### Patch Changes

- Updated dependencies [0c68292]
- Updated dependencies [0c68292]
- Updated dependencies [0c68292]
  - @popkorn/player@0.2.0
  - @popkorn/parser@0.2.0

## 0.1.1

### Patch Changes

- 38bde24: Add repository/homepage/bugs metadata so npm pages link back to the source repo.
- Updated dependencies [38bde24]
  - @popkorn/parser@0.1.1
  - @popkorn/player@0.1.1
