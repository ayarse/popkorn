# Exporting to Lottie

Popkorn compiles scenes from its CSS-shaped intermediate language into standard
Bodymovin Lottie JSON (`v: "5.7.4"`), ready to play in `lottie-web`,
`lottie-ios`, `lottie-android`, and ThorVG.

You can export from the **Export** menu in [usepopkorn.dev](https://usepopkorn.dev),
or programmatically with `convertPopkorn` from `@popkorn/converters`:

```ts
import { convertPopkorn } from "@popkorn/converters";

const { lottie, warnings } = convertPopkorn(source, { fps: 30 });
```

## How the compile step works

Rather than trying to statically translate every CSS shorthand and expression
into Lottie syntax, the exporter runs Popkorn's own deterministic runtime
headlessly across every frame and half-frame of the scene:

1. **Resolve every frame.** Custom properties, `calc()`, `repeat:`, `@define`
   symbols, motion paths (`offset-path`), nested transforms, and stacked
   animations all evaluate through the exact same scene graph the workspace
   canvas renders.
2. **Fit compact Lottie keyframes.** Static properties stay unkeyed (`a: 0`).
   `step-end` jumps emit Lottie hold keyframes (`h: 1`). Smooth runs are fitted
   to the longest eased keyframe spans (`cubic-bezier` tangents within
   tolerance), keeping exported files compact instead of baking every frame.
3. **Emit Lottie layers.** Blend modes, masks, track mattes, Gaussian blur, and
   Drop Shadow effects split into dedicated Lottie layers in topmost-first
   paint order.

Measured parity in `tools/harness/`:

- **AI-generated scenes:** 8 of 8 zero-warning scenes matched ThorVG within
  `1.5%` mean pixel delta (`1.83` to `10.84` out of `765`); 7 of 8 matched
  `lottie-web` canvas within `2.7%` (one trim-path scene hits a known
  `lottie-web` canvas quirk while matching ThorVG).
- **Lottie round-trip (import then export):** all 160 files in the
  LottieFiles conformance corpus export with zero errors. In a visual check of
  73 of them, **69 of the 71 non-image files (97.2%)** render back visually identical or within
  subpixel anti-aliasing (`meanDelta <= 5.72 / 765`) in `lottie-web`.

## What survives Lottie export

- **Shapes and geometry:** `rect` (including uniform `rx`/`border-radius`),
  `circle`, `ellipse`, `polygon`, `star`, and full SVG `path` (including path
  `d` morphs). In a stroked morph, a subpath that grows from nothing can show as
  a dot in Lottie until it has some size.
- **Text:** drawn as shapes, one group per line, so it looks the same without the
  font installed. Outlines are traced from the browser's own canvas, so fonts,
  kerning, right-to-left scripts, `letter-spacing`, gradients and strokes all
  carry over. Expect roughly 1 KB of JSON per letter before compression. A web font that only
  the page has loaded, not installed on your computer, may export as a fallback.
- **Paint:** solid `fill` and `stroke`, `linear-gradient()` and
  `radial-gradient()` (with alpha stops and animated stops), `stroke-width`,
  caps, joins, miter limit, dashes, `fill-rule`, `paint-order`, and `opacity`.
- **Animation:** `@keyframes` with easing and `step-end` holds, multiple
  stacked animations, `offset-path` motion paths, `trim-start` / `trim-end` /
  `trim-offset` / `trim-mode`, `visible-from` / `visible-until`, and
  `time-offset` / `time-scale` / `time-remap`.
- **Particles:** each grain becomes a dot with keyframes of its own, up to 1,000
  per `type: particles` field. A denser field keeps 1,000 grains spread through
  it, which looks sparse; export MP4 or GIF to keep them all. Expect roughly 1 to
  5 KB of JSON per grain for a 4-second loop before compression.
- **Compositing and effects:** `clip-path`, `mask` (alpha/luminance track
  mattes and multi-layer `mask-composite` folds), `mix-blend-mode`,
  `filter: blur()`, and `filter: drop-shadow()` (or `blur()` followed by
  `drop-shadow()`).
- **Time-driven scenes:** scenes driven by `input(time)` export cleanly when
  you provide a length (`durationMs` in code, or the length prompt in the
  workspace).

Players differ in what they draw from a correct file, and those gaps are not
reported as warnings. For example, `mix-blend-mode: plus-lighter` exports as
Lottie's Add mode, which lottie-web draws as normal blending.

## What the warnings mean

When the workspace target is **Lottie** (the default), Popkorn runs
`convertPopkorn` as you work and returns any warnings in your agent's
`apply_edit` / `rewrite_scene` tool results. When you export to Lottie yourself,
the export dialog lists the same losses in plain words first, with the exact
node id(s) under **Details**:

| Warning | Why it happens | Works on Popkorn player? |
| --- | --- | --- |
| `interactive states not exported` | Lottie has no `:hover`, `:active`, `:state()`, or `@machine` runtime. | Yes, as-is |
| `transitions not exported` | `transition:` tweens state flips at runtime; Lottie is timeline-only. | Yes, as-is |
| `input() bindings frozen at their initial value` | Cursor/scroll `input()` bindings (or `input(time)` without a chosen export length) cannot react in Lottie. | Yes, as-is |
| `image not exported` | Raster image nodes are not emitted by the Lottie exporter today. | Yes, as-is |
| `text not exported` | Outlining text needs a browser canvas, so the exporter drops it when run in Node or Bun. | Yes, as-is |
| `emoji exported as one-color shapes` | An outline has no colors of its own. | Yes, as-is |
| `filter/box-shadow not exported` | Lottie carries `blur()` then one `drop-shadow()` (a plain `box-shadow` counts as one), not `inset` or spread shadows, several shadows, or other CSS filters. | Yes, as-is |
| `text or image used as a mask not exported` | The mask would be empty, so the element exports unmasked. | Yes, as-is |
| `dense particles exported with only some grains` | Every grain is a shape with its own keyframes, so the file keeps 1,000 per field. | Yes, as-is |
| `overlapping particles don't add up to a glow` | Lottie blends the whole field with what is behind it, so grains cover each other instead of adding their light. | Yes, as-is |
| `particles made from an image not exported` | `emit-from` points at a node that contains an image, and the exporter can't wait for images to load. | Yes, as-is |
| `particles with emit-from need a browser to export` | Reading the source shape's pixels needs a browser canvas, so the exporter drops them when run in Node or Bun. | Yes, as-is |
| `conic gradient not exported` | Lottie only defines linear and radial gradients. | Yes, as-is |
| `animated z-index uses its first-frame order` | Lottie layer order is fixed at export time. | Yes, as-is |
| `nested mix-blend-mode keeps the outermost` / `nested mask keeps only its outermost matte` | Lottie allows one blend mode and one track matte per layer. | Yes, as-is |
| `clip-path/mask under a blur exported with a sharp edge` | Lottie applies effects before masks/mattes; Popkorn blurs after clipping. | Yes, as-is |

## When to embed the Popkorn player instead

Stay with Lottie export whenever your app already runs `lottie-web`,
`lottie-ios`, or `lottie-android` and the animation is a pure timeline loop or
one-shot motion.

Consider embedding **`@popkorn/player`** (via **Export -> Popkorn player
(embed)**) when:

- **You need interactivity:** hover highlights, press states, cursor-following
  motion, scroll scrubbing, or `@machine` state machines.
- **You use images, `box-shadow`, or conic gradients** that Lottie export
  drops or warns on.
- **You want smaller raw assets or live variable control:** converted scenes on
  the LottieFiles corpus are **56.2% smaller raw / 37.7% smaller gzipped** at
  the median (53.8% smaller raw on complex real-world files, where gzipped
  sizes are closer), and the web
  component exposes `setVariable()` and `fire()` directly from your app. The
  full zero-dependency web player is **217.1 KB raw / 69.0 KB gzipped**
  (compared to `lottie.min.js` at 305.5 KB raw / 76.4 KB gzipped).

See [Player API](player-api.md) for web and React Native embedding details.
