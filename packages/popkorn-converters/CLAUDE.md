# @popkorn/converters

Repo-root `CLAUDE.md` holds the corpus regression gate and the deliberate
skips. Below: per-converter structure and mapping facts.

## Lottie converter

`src/lottie2popkorn.ts` (browser-safe core, used by the demo's Import button)
+ `src/cli.ts` (CLI: `--validate`, `--batch`, `--symbols`). Output is deduplicated on the finished
rule tree: ids drop the parent's name (`shortenIds`), equal tracks share a
`@keyframes`, paths are compact, and opt-in `extractSymbols` folds repeated groups
(never ones holding their own mask source: mask refs aren't namespaced). Structure: a **normalization layer** canonicalizes real-world/minified
bodymovin quirks (inferred `a` flags, legacy `e` keyframes, split position,
0-255 color arrays, missing names/inds) before mapping. Hard-won mapping
facts: Lottie stores both easing tangents on the *departing* keyframe; anchor
points bake into position (`translate = p − a`, origin = `a`); parenting is
transform-only (paint order preserved via nesting + `z-index`; a child is
lifted out of a parent whose opacity, blend, mask, matte or effect would reach
it); several animated props feeding one CSS value go through `mergeTracks`,
never a plain keyframe-time union (it loses each prop's easing); decimals grow
with the scale a scope is drawn at (`scoped`); sibling
contours sharing a group fill are ONE nonzero compound path (holes), not
separate fills; layer `ip`/`op` → `visible-from`/`until`; comp length →
`:root { duration }`, and each scope keeps a time origin (root `ip`; `/sr`
inside an `st`/`sr` precomp; 0 under a remap) so delays, visibility and remap
stops share one clock (jump times round DOWN, or they land a frame late); precomp time remap (layer `tm`) → `time-remap`, which
runs a subtree's inherited time through a keyframe curve (AE tm semantics); a
precomp layer's own transform/mask keyframes and parented children stay on the
PARENT clock, so time scoping goes on an inner `<id>-time` wrapper holding only
the comp content; style order and scope: a style covers only shapes before it
in its group, earlier style paints on top, absent `lc`/`lj` = round; styles outside a group
ignore that group's scale and opacity, so style-free scaled groups bake into
geometry; a trim covers only shapes before it, several compose, offsets wrap by
whole turns, and rect outlines start top-right; `tt: 0` =
no matte, and hidden layers (`hd`) still parent and matte; layer masks: all-add
stays a union `clip-path`, otherwise `mask`/`mask-composite` (Lottie array
reversed; subtract = alpha-invert + intersect; `inv` flips the mode only at
opacity 100); `bm` → `mix-blend-mode` (16 Add → `plus-lighter`); `ao` →
`offset-rotate: auto`; CSS blur radius = AE Gaussian blurriness
× 0.3 (lottie-web/thorvg; drop-shadow softness is ÷ 4); an animated text document →
one windowed `text` node per document; trailing tracking follows thorvg, not
lottie-web. Verify AE polar
conventions (e.g. drop-shadow direction) against lottie-web source, not
intuition.

## SVG converter

`src/svg2popkorn.ts` (browser-safe core; `src/svg-xml.ts` is its
dependency-free XML reader) + `src/cli.ts` (CLI: `--validate`, `--batch`,
raw-string input, matches `.svg`). Shares the same `Converter`/`convertSvg`/
`validate` contract shape as the Lottie converter, so the demo's **Import**
button branches on file type into either. **Animation imports too:** CSS
`@keyframes` from `<style>` blocks and basic SMIL `<animate>`/`<animateTransform>`
map into Popkorn `@keyframes` + `animation-*` (opacity/fill/stroke/transform/dash);
unmappable channels degrade to a warning (`@media`-wrapped keyframes, gradient
keyframes, `<set>`, `<animateMotion>`, event/sync-base begins, additive/accumulate).
Shear and skew (static and animated) map onto the node's `skewX`, never baked
into geometry. Static skips mirror Lottie's plus SVG-only ones: `<pattern>`,
`<marker>`, `<foreignObject>`, `<textPath>`. Batch gate: run `--batch
examples/svg` over the fixtures in `examples/svg/` before/after converter changes.

## Other converters

- `popkorn2lottie.ts` (export; the playground's export menu): samples the live
  runtime at every frame and half frame rather than re-mapping CSS, so it
  inherits player behavior; a turn inside a frame gets a key at `f + 0.5`. Holds → `h: 1`; eased runs are fitted to bezier
  keys with ONE shared scalar handle pair (thorvg reads only element 0 of
  per-dimension handle arrays). Blend → its own layer with `bm`; drop-shadow
  → effect 25; multi-layer masks → `masksProperties` when expressible, else
  the top layer as a matte plus a warning; `tp` on every matted layer.
  Browser-safe; returns `{ lottie, warnings }`.
- `figma2popkorn.ts`: converts a plain-JSON capture bundle (node tree +
  Motion keyframe tracks) produced by `popkorn-figma-plugin`; no Figma
  runtime access. The CLI routes `.figma.json` here, plain `.json` to Lottie.
