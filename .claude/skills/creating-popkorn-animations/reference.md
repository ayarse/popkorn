# Popkorn Format Reference

<!-- repo-only -->

Source-verified against `packages/popkorn-parser/src/parser.ts` (parser),
`packages/popkorn-player/src/scene/builder.ts` (semantics), the animation/runtime
modules, and `examples/*.css`.

<!-- /repo-only -->

The parser is **generic** — it accepts any `property: value`. Meaning is assigned
downstream by the scene builder, so an unrecognized property parses fine and is
**silently ignored** at build time.

<!-- repo-only -->

Pipeline: `source → parse() → StyleSheet AST → buildSceneGraph() → SceneNode tree → RenderLoop → Canvas2DRenderer`.

<!-- /repo-only -->

---

## 1. Top-level structure

A document is a flat list of three constructs, in any order:

- `@keyframes name { … }` — animation timelines
- `@define name { … }` — reusable symbol definitions
- Rules — `selector { … }`, where one selector is special/hoisted: `:root` (stage config + globals)

### Stage config & root variables

```css
:root {
  width: 800px; /* default 800 — numeric value only, unit ignored */
  height: 600px; /* default 600 */
  background: #0f0f23; /* only a hex/color VALUE is captured here */
  overflow: hidden; /* default — crop content to the stage box */
  duration: 3s; /* optional scene length (loop point); default: latest animation end */
  random-seed: 1; /* optional; keeps random() rolls stable across edits (§3) */
  --brand: #e94560; /* custom properties live here too */
  --cursor-x: input(cursor.x);
}
```

`:root` holds both stage config (`width`/`height`/`background`/`overflow`/`duration`) and global custom properties.
Defaults `800×600`, no background. Only a color-typed value sets `background`. If `:root` declares
no `width`/`height`, `<popkorn-player>` falls back to its own `width`/`height` attributes (defaults
400×300). Only `--`-prefixed declarations become global variables (see §10, §14).

**Scene length — `duration`.** `duration: <time>` (positive; `s`, `ms`, or a bare number in ms) sets
where a looping player wraps, where a play-once player holds and fires `complete`, and how long an
export runs. Without it the length is the latest animation end (`delay + duration × iterations`; an
`infinite` animation counts one iteration). So set it when a scene should hold a static tail after
the last keyframe before looping, or when it is timed only by `visible-from`/`visible-until` (no
animation end to infer). It also makes an all-`infinite` scene wrap at `duration` instead of
free-running. In a `@machine` / `:state()` scene the clock stays unbounded and `duration` is only a
suggested export length.

**Artboard clipping.** Content is cropped to the `width`×`height` box by default (`overflow: hidden`,
like an AE comp / Lottie player) — draws past the edge are clipped and pointers outside the box miss.
Use `overflow: visible` for scenes whose content is meant to sit _outside_ the stage at rest (content
merely flying in/out from off-stage during an animation does NOT need it — the clip only crops the
resting frame). Clipping is skipped when the scene has no declared `width`/`height`.

---

## 2. Selectors, nesting, grouping

| Syntax       | Meaning                                     |
| ------------ | ------------------------------------------- |
| `#id { }`    | Node with id (`node.id`)                    |
| `.class { }` | Node with class (`node.className`; id auto) |
| `:root { }`  | Stage config + global variables (hoisted)   |

**No element/type selectors, no combinators.** A node's shape is set by a `type:` _declaration_, not the selector.

**Nesting** uses `>` as a prefix inside a rule body, followed by a full child rule:

```css
#group {
  type: group;
  transform: translate(400px, 300px);
  > #child {
    type: rect;
    width: 100px;
    height: 100px;
    fill: #4ecdc4;
  }
}
```

**Pseudo-states** use `&:` inside a rule body (only `hover`/`active` are meaningful — see §14):

```css
#btn {
  type: circle;
  r: 30px;
  fill: #e94560;
  &:hover {
    fill: #ff6b8a;
    transform: scale(1.2);
  }
  &:active {
    fill: #c73e54;
    transform: scale(0.9);
  }
}
```

---

## 3. Value types, units, colors

### Value forms

Values are lengths (`10px`), plain numbers (`0.5`), colors (`#e94560`),
keywords (`red`, `center`), strings (`"Hello"`), functions (`rgb(…)`,
`cubic-bezier(…)`, `input(…)`), and `var(--x)` references. Space-separated
values in one declaration form a **list** (e.g. `pulse 1.5s ease-in-out
infinite`); a single value is used directly. Numeric values also take `calc()`
and CSS math functions — comparison `min()`, `max()`, `clamp(MIN, VAL, MAX)`;
stepped/sign `round([<strategy>,] VAL[, STEP])` (strategy is `nearest`
(default), `up`, `down`, or `to-zero`; step defaults to `1`), `mod(A, B)`
(sign of `B`), `rem(A, B)` (sign of `A`), `abs(X)`, `sign(X)`; trig `sin()`,
`cos()`, `tan()`, `asin()`, `acos()`, `atan()`, `atan2(Y, X)`; exponential
`pow(BASE, EXP)`, `sqrt()`, `hypot(...)`, `log(X[, BASE])`, `exp()` — each arg
is a full `calc()` expr, they nest with `calc()`, and reactive operands
(`var()`/`input()`) re-evaluate per frame. Two zero-arg **structural**
functions round the set out: `sibling-index()` and `sibling-count()` (see §8
Repeat & sibling math).

### `var()` is typed; `input()` is numeric-only

A `:root` custom property carries **whatever type its value is** — number,
color, or string — and `var(--x)` re-resolves that live at render time
wherever it's used, not just on numeric props:

```css
:root {
  --brand: #e94560; /* color */
  --label: "Score"; /* string */
  --radius: 30px; /* number */
}
#chip { fill: var(--brand); }
#title { content: var(--label); }
#dot { r: var(--radius); }
```

- Numeric `var()` **interpolates** through `@keyframes` like any other number.
- Color `var()` **snaps** (no in-between blend) since the binding re-resolves
  outside the color-lerp path.
- String `var()` (driving `content`, `font-family`, and other keyword props)
  is **discrete** — it swaps, never interpolates — and re-resolves whenever
  the host calls `setVariable`.
- `input(...)` stays **numeric only** (`cursor.x`, `scroll.progress`, etc.) —
  there's no color/string input source.
- A `:root` var used in a **structural** prop (`d`, `offset-path`,
  `clip-path`, `mask`) is folded to its literal value once at build time
  instead of staying a live binding — those props need real geometry to
  build the scene graph, not a per-frame swap.

### Scoped custom properties

A `--name` declared on an element instead of `:root` is **scoped**: that element
and its descendants see it, and the nearest declaration wins. This is how a child
reads its parent's index, and how a symbol takes parameters:

```css
#craft {
  repeat: 8;
  --i: sibling-index();                     /* this copy's index, for every child */
  --size: calc(0.14 + 0.015 * var(--i));
  > #hull { type: rect; width: calc(var(--size) * 100px); height: 4px; fill: #1a0c16; }
}

@define petal { --len: 40px; > #leaf { type: rect; width: var(--len); height: 8px; fill: #e94560; } }
#a { use: petal; }
#b { use: petal; --len: 90px; }             /* overrides the default */
```

- **Computed once, on the element that declares it.** Children get the resulting
  value, so `var(--i)` above is the craft's index, not the hull's, and one
  `random()` roll is shared by every use. (Plain CSS would re-evaluate
  `sibling-index()` in each child unless the property is registered with
  `@property`.)
- Works in any property, `calc()`, `@keyframes` run by the element or its
  descendants, timings, state blocks, and a child's `repeat:` count (not the count
  of the element that declares it).
- Fixed at build time: `setVariable()` changes only `:root` properties. A scoped
  value that reads a live `:root` one (`--half: calc(var(--mx) / 2)`) stays live.
- Can't be animated in `@keyframes` or set in a state block.

### `@function` — reusable formulas

`@function` (CSS Functions and Mixins) names a formula once so several
properties can call it. Its value is `result:`:

```css
@function --ring(--i, --r <length>: 80px) returns <length> {
  --turn: calc(var(--i) / 12 * 6.2832);     /* a local, private to the call */
  result: calc(200px + cos(var(--turn)) * var(--r));
}
#dot { type: circle; r: 4px; repeat: 12; cx: --ring(sibling-index()); cy: --ring(calc(sibling-index() - 3)); }
```

- Works anywhere a value does (`:root`, `calc()`, `@keyframes`, timings), before
  or after its definition, and may call other functions but not itself.
- Parameters take defaults (`--r: 80px`); one without a default is required.
  Types and `returns` are accepted but not checked. Write arithmetic in an
  argument as `calc(…)`, except a bare math function like `sibling-index()`.
- A `var()` that names no parameter or local reads the calling element's.
- Calls are replaced by their result when the scene is parsed, so formatting,
  minifying or crushing a scene leaves the formulas in place of the calls.
- Not supported: conditional rules (`@media`, `if()`) in the body and `{…}`
  arguments that contain commas.

### `type: particles` — thousands of dots from one node (experimental)

```css
#embers {
  type: particles; count: 800; mix-blend-mode: plus-lighter;
  --life: calc(mod(input(time) / 3000 + random(per-element, 0, 1), 1));
  x: random(per-element, 200px, 600px);
  y: calc(340px - var(--life) * 300px);
  size: random(per-element, 1px, 4px);
  grain-opacity: calc(1 - var(--life));
  fill: linear-gradient(90deg, #ffe9a8, #ff7a1a, #5a1000);
  fill-position: var(--life);
}
```

- Per-grain formulas: `x`, `y` (center), `size` (diameter), `grain-opacity`,
  `fill-position` (0–1 along a gradient `fill`; its angle is ignored). There
  `sibling-index()`, `sibling-count()` and `random(per-element, …)` mean each
  grain. Move grains with `input(time)` (ms); these properties can't be keyframed.
- `emit-from: #id` breaks a node into grains and hides it: use `var(--source-x)`
  and `var(--source-y)` in `x`/`y`, and leave out `fill` to keep its colors.
- **Lottie keeps at most 1,000 grains per field**, each adding 1–5 KB, so for a
  Lottie target stay at a few hundred. MP4, GIF and the player draw them all. Use
  `repeat:` instead when the copies are not dots.

### `random()` — fixed random constants

`random()` (CSS Values 5) draws a value once and **freezes it** — it is a random
*constant*, not a live noise source. It is rolled at build time and baked into
the node's base snapshot, so it never re-evaluates per frame and the timeline
stays pure (`seek(t)` twice is identical). Use it to scatter particles, jitter
start phases, or vary sizes without hand-writing every value.

Grammar (adopt it verbatim — nothing else to learn):

```
random( [ per-element || <dashed-ident> ]? , <min> , <max> [ , by <step> ]? )
```

```css
#a  { r: random(10px, 100px); }                      /* one roll, carries px       */
#p  { cx: random(per-element, -1, 1); }              /* each element rolls its own  */
#q  { rotate: random(--k, 0deg, 360deg); }           /* ident: correlate by key     */
#g  { x: random(per-element, 0px, 100px, by 20px); } /* quantized: 0/20/…/100       */
```

- The result **carries the unit of `min`/`max`** (which must be compatible); a
  unitless range gives a plain number. `by <step>` snaps the result to
  `min + n·step`, clamped `≤ max`.
- It works **anywhere a number or `calc()` operand is accepted** (it is
  calc-compatible), but not as a color or string.

**Sharing — who shares a roll:**

- **Default** (no `per-element`, no ident): the SAME roll for every element the
  declaration applies to — e.g. 150 `use:` instances of one `@define` all get
  one value.
- **`per-element`**: each element/instance rolls independently (the
  particle-scatter knob). Keyed by the node `#id`, not tree position.
- **`<dashed-ident>`** (e.g. `--k`): calls sharing the same ident + range share
  the roll, so you can correlate two properties or share across selectors.
  Combines with `per-element` (`random(per-element --k, …)`) → shared per element.

**Deterministic, not wall-clock:** the roll is seeded from a hash of the source
plus a call-site key (and the node id for `per-element`). Re-parsing the
identical source yields the identical frame, so hot-reloading an unchanged file
never reshuffles. Without a seed, editing an unrelated part of the file *may*
reshuffle every roll. `:root { random-seed: <number> }` replaces the source hash:
edits then reroll only calls whose own range, property or node `#id` changed, and a
different number gives a different arrangement. (Crushing or
minifying counts as an edit here: it renames ids and rewrites the text, so
random rolls — `per-element` ones especially, since they key on the `#id` — can
land differently than in the un-crushed source.)

**Idiom — desynced motion with `sin()` + `random()`:** because the random is
frozen, adding it as a per-element phase offset gives each element its own,
stable phase while the animation still runs live:

```css
/* Each instance bobs on the same clock but out of phase with its neighbours. */
#bubble {
  translate: 0 calc(sin(var(--t) + random(per-element, 0, 6.3)) * 20px);
}
```

### Units

`px`, `deg`, `em`, `rem`, `ms`, `s`, `%` (longest-match: `ms` before `s`, `rem` before `em`).
**No `pt`, `vw`, `vh`, `turn`, `fr`.** A number with no unit is a `number`, not a `length`.
Number grammar `-?[0-9]+(\.[0-9]+)?` — **no exponents, no leading-dot** (`.5` invalid → `0.5`).

### Colors

- **Hex only** is a true color value: `#rgb`, `#rrggbb`, `#rrggbbaa`.
- `rgb()`/`rgba()`/`hsl()` parse as generic functions; the builder rebuilds `rgb()`/`rgba()` to CSS strings (unknown color fn → `#000000`).
- **Named colors** (`red`) parse as keywords, passed straight to canvas — any CSS named color works for fill/stroke.
- `#name` (non-hex) → keyword keeping `#`, used for node refs like `mask: #layer alpha` (builder strips `#`).

### Comments & semicolons

`/* block */` only — **no `//` line comments.** Trailing semicolons optional.

---

### Color spaces (`oklab()` / `oklch()`)

```css
fill: oklch(0.7 0.2 30deg);          /* L 0-1, chroma, hue */
fill: oklab(70% 0.1 -0.05 / 50%);    /* L, a, b, slash alpha */
```

CSS Color 4 spellings, alongside hex, `rgb()`, `hsl()` and named colors. `L`
takes `0..1` or a percentage; `oklab`'s `a`/`b` and `oklch`'s chroma take a
number or a percentage against a `0.4` reference; hue takes `deg`/`rad`/`grad`/
`turn` or a bare number (degrees).

They also decide the **interpolation space**, following CSS: a pair of legacy
sRGB colors (hex, named, `rgb()`) interpolates in sRGB, and anything with an
`oklab()`/`oklch()` endpoint interpolates in Oklab. That matters most where sRGB
collapses to grey:

```css
/* blue -> yellow through a dead grey midpoint */
@keyframes srgb  { from { fill: #0011ff; }                    to { fill: #fff300; } }
/* the same sweep, keeping its chroma */
@keyframes wide  { from { fill: oklch(0.45 0.31 264); }       to { fill: #fff300; } }
```

Gradients opt in with CSS Images 4's `in <space>`, which may sit either side of
the direction, plus an optional hue method for `oklch`:

```css
fill: linear-gradient(90deg in oklab, #0011ff, #fff300);
fill: conic-gradient(in oklch longer hue, #0011ff, #fff300, #0011ff);
```

Hue methods are `shorter` (the CSS default), `longer`, `increasing`,
`decreasing`. An unrecognized space degrades to sRGB rather than erroring.

> Only `oklab`/`oklch` are realized: sRGB is already the default, and the other
> Color 4 spaces have no demand yet. Out-of-gamut results clip per channel
> rather than gamut-mapping along constant lightness. `in <space>` gradients are
> realized by inserting intermediate sRGB stops, so all three backends show the
> same ramp.

---

## 4. Node / shape types

Set with `type: <keyword>`. Omitted → **`group`**. Read in a first pass, so declaration order doesn't matter.

| `type:`           | Geometry props                                                                                        | Per-type defaults                              |
| ----------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `group` (default) | —                                                                                                     | container only                                 |
| `rect`            | `x`, `y`, `width`, `height`, `rx`, `ry`                                                               | all `0`                                        |
| `circle`          | `cx`, `cy`, `r`                                                                                       | all `0`                                        |
| `ellipse`         | `cx`, `cy`, `rx`, `ry`                                                                                | all `0`                                        |
| `path`            | `d` (SVG path)                                                                                        | `d: ''`                                        |
| `star`            | `sides`, `outer-radius`, `inner-radius`, `outer-roundness`, `inner-roundness`, `rotation`, `cx`, `cy` | `sides: 5`, radii/roundness `0`, `rotation: 0` |
| `polygon`         | `sides`, `outer-radius`, `outer-roundness`, `rotation`, `cx`, `cy`                                    | same                                           |
| `text`            | see §6                                                                                                |                                                |
| `image`           | see §7                                                                                                |                                                |

- `rect` renders rounded corners when `rx>0` or `ry>0`; setting only one rounds both axes (SVG semantics).
- `path` commands: `M L H V C S Q T A Z` (absolute + relative).
- `star` vs `polygon`: polygon ignores `inner-radius`/`inner-roundness`. Vertex count is `sides` (**not `points`**), floored, min 2; `sides`, `outer-roundness` and `inner-roundness` animate; a tween steps between whole point counts. Star vertices start at −90° + `rotation` (0 points up). `*-roundness` are percentages; 0 = straight edges.
- Geometry props are **type-gated**: mismatched props (`r` on a rect) are silently ignored.

**`border-radius` (rect only) — CSS 1–4 value shorthand:**

```css
#uniform { type: rect; width: 200px; height: 100px; border-radius: 12px; }        /* -> rx: 12px; ry: 12px */
#corners { type: rect; width: 200px; height: 100px; border-radius: 0 12px 24px 4px; } /* -> tl 0, tr 12px, br 24px, bl 4px */
```

- **1 value** → uniform `rx`/`ry` (back-compat with the native rounded-rect path).
- **2–4 values** → CSS corner order `[top-left, top-right, bottom-right, bottom-left]`, missing values fill from the CSS shorthand rule (2 → `[tl, tr, tl, tr]`, 3 → `[tl, tr, br, tr]`). Expands to the longhands `border-top-left-radius`/`border-top-right-radius`/`border-bottom-right-radius`/`border-bottom-left-radius`, each independently **animatable**.
- **No elliptical slash form** (`10px / 20px`) — corners are always circular; a slash value warns and is dropped (use `type: path` for a custom outline).

---

## 5. Visual / style properties

| Property                                  | Values                                                                               | Default                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------- |
| `fill`                                    | hex, `rgb()`/`rgba()`, `linear-gradient()`, `radial-gradient()`, `conic-gradient()`, any `repeating-*` variant, named color, `none` | `none`                                    |
| `stroke`                                  | same as fill                                                                         | `none`                                    |
| `stroke-width`                            | number                                                                               | `1`                                       |
| `stroke-linecap`                          | `butt` \| `round` \| `square`                                                        | `butt`                                    |
| `stroke-linejoin`                         | `miter` \| `round` \| `bevel`                                                        | `miter`                                   |
| `stroke-miterlimit`                       | number (only used when join is `miter`)                                              | `4` (SVG/Lottie default, not Canvas's 10) |
| `stroke-dasharray`                        | space-separated lengths                                                              | `[]` (solid)                              |
| `stroke-dashoffset`                       | number                                                                               | `0`                                       |
| `fill-rule`                               | `nonzero` \| `evenodd`                                                               | `nonzero`                                 |
| `opacity`                                 | fraction; fades the node and its subtree as one image                                | `1`                                       |
| `trim-start` / `trim-end` / `trim-offset` | `%`→fraction, clamped 0..1                                                           | `0` / `1` / `0`                           |
| `trim-mode`                               | `simultaneous` \| `sequential` (multi-subpath paths; not animatable)                  | `simultaneous`                            |
| `box-shadow`                              | `[inset] <dx> <dy> [<blur>] [<spread>] [<color>]`, comma-separated                   | none                                      |

### `box-shadow`

```css
#card { box-shadow: 4px 6px 8px rgba(0, 0, 0, 0.4); }              /* outer, blurred */
#card { box-shadow: 0 0 0 4px #fff, 4px 6px 8px rgba(0, 0, 0, 0.4); } /* multi-shadow, first paints on top */
#well { box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.5); }            /* inset ring */
```

- Full CSS syntax: `[inset] dx dy [blur] [spread] [color]` (dx/dy required; blur/spread default `0`; color defaults black). Comma-separated for a shadow stack — the **first** listed shadow paints on top, matching CSS.
- Rides the same `filter`/drop-shadow pipeline, so every field is **animatable** in `@keyframes`.
- **Ceiling: `spread` only inflates `rect`/`circle`/`ellipse`** (their outline offsets exactly). On `path`/`star`/`polygon` the shadow falls back to a plain blurred silhouette and `spread` is ignored.
- Inset shadows clip to the shape's real outline (rounded corners included), not just its bounding box.

Gotchas:

- **A stroke only paints if a stroke color is set** — default `stroke-width: 1` alone paints nothing.
- Gradient overrides solid color if both set; a gradient with no stops → no paint.
- Trim affects only the **stroke** (fill always draws full). `trim-start`/`trim-end`/`trim-offset` are percentages clamped to 0–100% (offset does not wrap past it); `trim-start` ≥ `trim-end` hides the stroke.
- Trim + `stroke-dasharray` compose like Lottie: trim first, then dash what's left — the dash pattern starts at the visible trim start and travels with it when `trim-start`/`trim-offset` animate. A window crossing a closed shape's start point stays one continuous stroke.
- `trim-mode` only matters for a `path` with several subpaths (`M … M …`): `simultaneous` (default) trims each subpath by the same percentages at once; `sequential` runs one window across all subpaths in order (draw-on one after another).
- **`opacity` composites the group**: a node with `0 < opacity < 1` and two or more paints in its subtree (each fill, stroke, shadow, image counts) is drawn offscreen and faded once, as in CSS — overlapping children do not show through each other, and nested opacities multiply. A node that paints once just fades that paint (same pixels). So fade a whole character by putting `opacity` on its group; no per-shape alpha juggling.
- Unrecognized enum keywords drop to the default.

### Gradients

```css
fill: linear-gradient(45deg, #e94560, #4ecdc4 60%, #ffe66d);
fill: radial-gradient(#fff, #000 100%);
```

- Linear: optional leading angle or `to right` / `to top left` (**default 180 = to-bottom**; render convention `0deg = up, 90deg = right`). Stops `color [offset%]`; omitted offsets evenly distributed.
- Radial: centered on bounding box, reaching its farthest corner. `circle at 30% 30%`, `at top left` and `closest-side` / `farthest-side` / `closest-corner` work as in CSS; `%` and side keywords are bbox-relative. `ellipse` is drawn as a circle.

**Explicit geometry** (leading keyword args, before the stops; coordinates in the shape's **local space**, `px`):

```css
fill: linear-gradient(from 0px 0px to 100px 100px, #ff6b6b 0%, #4ecdc4 100%);
fill: radial-gradient(circle 40px at 150px 150px, #fff 0%, #333 100%);
fill: radial-gradient(
  circle 40px at 150px 150px from 140px 140px,
  #fff 0%,
  #333 100%
);
```

- Linear `from <x> <y> to <x> <y>` — exact endpoints instead of an angle.
- Radial `circle <r> at <cx> <cy>` — exact radius + center; optional `from <fx> <fy>` sets a **focal point** (offset inner-circle center, for off-axis highlights).
- Conic `from <angle>` start (**0deg = up, clockwise**, as CSS) and `at <cx> <cy>` center; both optional, center defaults to the bbox center.
- Angle/bbox-centered forms remain the fallback when geometry is omitted.

**Conic** sweeps its stops around a center (pie slices, sunbursts, a palette that
rides a closed outline). Stop positions may be `%` **or** an angle in `deg`
(fraction of the turn):

```css
fill: conic-gradient(from 0deg, #ff0000 0deg, #00ff00 120deg, #0000ff 240deg);
stroke: conic-gradient(from 0deg at 800px 450px, #0011ff 0deg, #ff2aff 180deg, #0011ff 360deg);
```

Make the first and last stop the same color for a seamless wrap.

**Repeating variants** — `repeating-linear-gradient`, `repeating-radial-gradient`,
`repeating-conic-gradient` — tile the stop run across the whole extent (stripes,
rings, checker sweeps):

```css
fill: repeating-linear-gradient(45deg, #222 0%, #222 10%, #eee 10%, #eee 20%);
```

- **Gradient fills/strokes ARE animatable** (§12) when the two keyframe endpoints are _compatible_ — same gradient type, same stop count, the **same `repeating` flag**, and the **same explicit-geometry presence** (both or neither give `from`/`to`, `at`/`focal`), so stops pair index-for-index. Colors, offsets, the linear angle, the conic `from`/`at`, and the radial radius/center/focal all interpolate. Incompatible endpoints step (hold departing value).

> Renderer note: conic gradients paint natively on Canvas2D and Skia; the SVG
> backend has no conic primitive and degrades a conic to a flat fill of its
> middle stop (pinned divergence).

### Blend modes

```css
#highlight { mix-blend-mode: multiply; }
```

`mix-blend-mode` takes the 16 CSS keywords — `normal`, `multiply`, `screen`,
`overlay`, `darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`,
`soft-light`, `difference`, `exclusion`, `hue`, `saturation`, `color`,
`luminosity` — plus `plus-lighter` (additive: colors add, for glows and light
beams), and maps to all three backends (Canvas2D `globalCompositeOperation`,
SVG `mix-blend-mode` style, Skia paint `BlendMode`), so nothing silently drops.
A blend on a **group** blends the composited group: its children are drawn
together offscreen first (so they never blend with each other), then the result
blends against the backdrop already painted. A shape with a single paint blends
that paint directly. Static (not animatable). Unrecognized keywords fall back to
`normal`.

---

## 6. Text nodes

```css
#label {
  type: text;
  content: "Hello Popkorn";
  x: 400px;
  y: 300px;
  font-size: 40px;
  font-family: sans-serif;
  font-weight: bold;
  text-anchor: middle;
  fill: #ffffff;
}
```

| Property         | Value                                   | Default      |
| ---------------- | ---------------------------------------- | ------------ |
| `content`        | string (`\n`/`\r`/`\t`/`\"`/`\\` unescape) | `''`         |
| `x` / `y`        | anchor x / alphabetic baseline y (of the first line) | `0`          |
| `font-size`      | number (animatable)                     | `16`         |
| `font-family`    | string                                   | `sans-serif` |
| `font-weight`    | keyword (`bold`) or number (`700`)       | `normal`     |
| `font-style`     | `normal` \| `italic` (`oblique` draws italic) | `normal` |
| `text-transform` | `none` \| `uppercase` \| `lowercase` \| `capitalize` | `none` |
| `text-anchor`    | `start` \| `middle` \| `end`             | `start`      |
| `text-align`     | `left`/`start`, `center`, `right`/`end`  | maps to `text-anchor` |
| `letter-spacing` | number, px (animatable)                  | `0`          |
| `line-height`    | number (× font-size), `px`, or `%`       | font-size    |

Text color uses **`fill`** (and `stroke`), not `color`.  Gradients work.

- `text-transform` changes only the drawn and measured string; `content` keeps its authored case. `capitalize` uppercases the first letter of each word. `font-style` and `text-transform` are static keywords (overridable in `&:hover`/`:state()`).
- `text-align` is sugar for `text-anchor` (`left`/`start` → `start`, `center` → `middle`, `right`/`end` → `end`) — set either one, not both.
- `letter-spacing` is realized on Canvas2D (`ctx.letterSpacing`) and SVG; **it's a no-op on the RN/Skia backend** (pinned divergence).
- `line-height` resolves once against the `font-size` present at that point in the declarations — it doesn't re-resolve if `font-size` animates later.
- **Multi-line**: a `\n` inside a `content` string splits it into multiple lines (each laid out per `line-height`); `\r`, `\t`, `\"`, and `\\` also unescape now.

```css
#caption {
  type: text;
  content: "Line one\nLine two";
  text-align: center;
  letter-spacing: 2px;
  line-height: 1.4;
}
```

---

## 7. Image nodes

```css
#photo {
  type: image;
  content: url("data:image/png;base64,…"); /* or url("https://…") */
  x: 100px;
  y: 100px;
  width: 200px;
  height: 150px;
}
```

| Property           | Value                       | Default |
| ------------------ | --------------------------- | ------- |
| `content`          | `url('<URL or data: URI>')` | `''`    |
| `x` / `y`          | number                      | `0`     |
| `width` / `height` | number                      | `0`     |
| `object-view-box`  | `xywh(<x> <y> <w> <h>)` \| `none` | `none` |

Source property is **`content: url(...)`** (the CSS spelling — not `href`/`src`). **No `object-fit`.** `width`/`height` of `0` → natural size. Nothing paints until the image decodes.

`object-view-box: xywh(...)` crops the source to a sub-rect (in image pixels)
before it scales into the box — the CSS property for cropping a replaced
element. It's **animatable** (each component interpolates, so `steps(N)` pages
discrete frames) and **bindable**, which is how a sprite sheet is paged:

```css
@keyframes walk {
  from { object-view-box: xywh(0 0 64px 64px); }
  to   { object-view-box: xywh(512px 0 64px 64px); }  /* 8 frames x 64px */
}
#hero { type: image; width: 64px; height: 64px; animation: walk 800ms steps(8) infinite; }
```

Only the `xywh()` form is supported. A zero/negative crop size draws nothing; an
out-of-bounds crop draws only the overlapping region.

---

## 8. Symbols / reusable components

```css
@define star {
  type: circle;
  r: 10px;
  fill: #fbbf24;
  transform-origin: center;
  animation: twinkle 2s ease-in-out infinite;
}

#star1 {
  use: star;
  cx: 250px;
  cy: 320px;
}
#star2 {
  use: star;
  cx: 400px;
  cy: 320px;
  fill: #60a5fa;
} /* fill overrides */
```

- `use:` is a merge directive resolved before build (not a node type).
- **Merge order:** definition declarations first, then use-site (use-site wins on conflicts).
- **Children:** definition children (deep-cloned, ids namespaced `<instance>.<child>`) first, then use-site children.
- **State blocks** (`&:hover`, `&:active`, `&:state()`) merge the same way: a use-site block adds to the definition's and wins on conflicts.
- Definitions may `use:` other definitions (recursive). Cycles throw `cyclic symbol definition`. Unknown name throws `unknown symbol '…' referenced by use:`.

### Repeat & sibling math

`repeat: <positive-integer>` on any node rule stamps it N times as consecutive
siblings, before the scene graph is built.

```css
#tick { type: rect; width: 2px; height: 8px; repeat: 60; }  /* any node */
#field { use: dot; repeat: 150; }                           /* or a symbol */
```

- Ids derive as `#field` → `field-1` … `field-N`; descendants re-suffix under
  the copy id. `repeat: 1` ≡ absent (no suffix). `0`/negative/non-integer is a
  build error.
- Count is **static** — a plain integer or a foldable `calc()`, never `input()`
  (node count is fixed over the timeline). Nested repeats multiply.
- A `@define`'s children may repeat, with a parameter as the count: `@define burst
  { --n: 8; > #ray { repeat: var(--n); … } }`, then `#b { use: burst; --n: 12; }`
  gives `#b.ray-1` … `#b.ray-12`. The `@define` body itself can't.
- Copies are identical; differentiate them with `sibling-index()` /
  `sibling-count()` (zero-arg, 1-based position / total among **all** siblings,
  so give a repeated family its own group) and `random(per-element, …)`:

```css
/* row */      cx: calc(100px + sibling-index() * 50px);
/* ring */     cx: calc(400px + cos(sibling-index() / sibling-count() * 6.2832) * 180px);
/* grid */     cx: calc(mod(sibling-index() - 1, 10) * 40px);
               cy: calc(round(down, (sibling-index() - 1) / 10) * 40px);
/* stagger */  animation-delay: calc(sibling-index() * -0.15s);
/* jitter */   translate: random(per-element, -8px, 8px) random(per-element, -8px, 8px);
/* re-stack */ z-index: calc(0 - sibling-index());
```

To read a copy's index from its children, store it on the copy: `--i: sibling-index()`,
then `var(--i)` below it (§3 Scoped custom properties).

---

## 9. Compositing — clip-path & masks

### clip-path

```css
clip-path: circle(80 at 200 200);
clip-path: inset(10 20 10 20); /* CSS shorthand: 1/2/4 values */
clip-path: path("M0 0 L100 0 L50 100 Z");
clip-path: path("M…Z") path("M…Z"); /* multi-shape mask: union (nonzero) */
```

`circle(r at x y)`, `inset(t [r b l])` (resolved against bounding box), `path('…')`. A space-separated list of `path()` values unions into one clip region (Lottie mask add-mode). Applied with the node's `fill-rule`. Default: no clip.

### Masks

```css
mask: #maskLayer alpha; /* alpha | alpha-invert | luminance | luminance-invert */
```

Inside a repeated element or a symbol, `#id` means that copy's own node when it has
one, else the node of that name elsewhere in the scene.

- References another node by id (`#id`, `#` stripped). Default mode `alpha`.
- The source node becomes mask-only (never painted on its own). Its own `opacity` (and its ancestors') scales its coverage: a source at `opacity: 0.5` lets half the content through.
- Luminance modes convert alpha to luminance (`0.2126R + 0.7152G + 0.0722B`); `*-invert` uses `destination-out` vs `destination-in`.
- Unknown source id throws `mask on '…' references unknown node '#…'`.

**Several layers.** `mask` takes a comma-separated list, **top layer first**, each with its own mode;
`mask-composite` says how each layer combines with the layers listed *after* it, one keyword per layer
(a shorter list repeats; the last layer's keyword is unused; default `add`): `add` (union),
`subtract` (this layer minus the ones below), `intersect`, `exclude` (either but not both; exact only
for hard-edged sources). Punch a hole — a card with a circle cut out of it:

```css
#card { type: rect; x: 100px; y: 100px; width: 300px; height: 200px; fill: #1a1a2e; }
#hole { type: circle; cx: 250px; cy: 200px; r: 50px; fill: #fff; }
#panel {
  type: group;
  mask: #card alpha, #hole alpha; /* #card on top, #hole below it */
  mask-composite: subtract;       /* card minus hole */
  > #art { type: rect; x: 100px; y: 100px; width: 300px; height: 200px; fill: #e94560; }
}
```

Equivalent with the cutter listed first: `mask: #hole alpha-invert, #card alpha; mask-composite: intersect;`.

### Filters

```css
#glow {
  filter: blur(12px);
}
#card {
  filter: blur(2px) drop-shadow(4px 6px 8px rgba(0, 0, 0, 0.4));
}
```

- Two functions only: `blur(<len>)` and `drop-shadow(<dx> <dy> <blur> <color>)`; applies to the node **and its whole subtree** (a group filters its composited output).
- The blur **radius is animatable** in `@keyframes` (`filter: blur(...)`); drop-shadow is static.
- Renderers without filter support (old Safari) skip filters and draw unfiltered (warned once). Maps to the AE blur/drop-shadow effects the converter emits.

---

## 10. Transforms & motion paths

### transform

```css
transform: translate(400px, 300px) rotate(45deg) scale(1.2);
```

Supported: `translate(x[,y])`, `translateX`, `translateY`, `rotate(deg)`, `scale(s)` or `scale(sx,sy)`, `scaleX`, `scaleY`, `skew(ax[,ay])`, `skewX`, `skewY`, `matrix(a,b,c,d,e,f)`.
`matrix()` decomposes onto the translate/rotate/scale/skewX channels, so it animates like any other transform and pairs with numeric `transform-origin` for a free-form affine placement (map a rectangle onto any parallelogram, e.g. a slanted screen). There is **no perspective** (no `matrix3d`/`perspective`): a true 4-corner quad needs the points projected into the path data.

Composition (outermost first): motion-path offset (path point, then `offset-rotate`) → the `transform:` translate → transform-origin sandwich (`T(origin)·R·S·K·T(-origin)`, K = skew). Rotation is a plain numeric lerp — **no shortest-arc**, so `rotate(0deg)→rotate(360deg)` spins a full turn. World matrix = parentWorld × local.

### Individual transform properties

The CSS individual transform properties are also accepted as standalone
declarations — in a rule body, in `@keyframes`, and in `&:hover`/`&:active`:

```css
translate: 40px 10px; /* <x> [<y>]  (y defaults to 0) */
rotate: 45deg; /* <angle> */
scale: 1.2; /* <n> [<n>]  (single value = uniform) */
```

NOTE: unlike CSS, these are **not** a separate transform layer — they write
the **same** channels (`translateX/translateY/rotate/scaleX/scaleY`) as
`transform:`. So mixing `transform:` and `translate:`/`rotate:`/`scale:` on one
node is **last-declaration-wins per channel**, not additive layering.

### transform-origin

```css
transform-origin: center; /* both axes 50% */
transform-origin: 50% 100%; /* x then y */
transform-origin: left top;
```

Keywords `left/right/top/bottom/center`; `%` resolves against the bounding box. Groups/paths have no intrinsic box → `%` origins resolve to 0. Default `0 0`. `transform-origin` **is** the anchor (no separate `anchor` property).

### Shape replacement gotcha

Three facts above combine into a trap when reshaping a node: geometry props
are type-gated (§4), so swapping `type: rect` → `path` silently drops `x`/`y`
and the node jumps to the origin; if `@keyframes` animate `transform`, each
frame replaces the **whole** transform, wiping any placement added via
`transform: translate(...)` (or the equivalent `translate:` property — same
channels, per above); and keyword/`%` `transform-origin` resolves to `(0, 0)`
on paths/groups, not their visual center. The safe pattern: put static
placement on an **outer group** (`transform: translate(...)`), and put the
animated `transform`/keyframes on an **inner shape** authored in local
coordinates with its pivot at the origin (or a numeric px `transform-origin`).

### Motion paths

```css
offset-path: path("M0 0 C50 -80 150 -80 200 0");
offset-distance: 50%; /* animatable; normalized 0..1 */
offset-rotate: auto; /* auto | <deg> | auto <deg> */
```

Animate `offset-distance` to move along the path (positioned by arc length). At `offset-distance: 0` the node sits at the path's **first point** (per CSS), not at its bare anchor — so a node whose `offset-distance` animation hasn't started yet still rides the path start. `offset-rotate: auto` follows the tangent; a fixed angle orients rigidly; `auto <deg>` = tangent + offset.

The offset is the **outermost** step: the path point and `offset-rotate` place the node's local frame, and the node's own `transform:` (translate, rotate, scale, skew about `transform-origin`) acts inside it. So:

- `offset-path` coordinates are in the **parent's** space; to move the whole path, translate a wrapper group, not the node.
- `offset-rotate: auto` spins the node about the placed anchor (the path point), and a `transform: translate(-20px, -10px)` on the same node keeps local point (20, 10) on the path while it turns.
- The offset animates its own channel (`offset-distance`), so keyframes on `offset-distance` never overwrite a static `transform:`; author the shape around its own origin so it pivots on the path point.
- `translate:` is the same channel as `transform:`'s translate, so it also sits inside the offset (unlike CSS, where it would sit outside).

### Time scoping (precomps)

`time-offset` and `time-scale` retime a node **and its whole subtree** — its own
animations plus every descendant's. The local timeline is rewritten to
`(t − time-offset) · time-scale`, so all downstream timing (delays, iterations,
fill modes, motion-path distance) follows along.

```css
#slow-mo {
  type: group;
  time-offset: 2s; /* subtree starts 2s later on the parent timeline */
  time-scale: 0.5; /* ...and runs at half speed (2 = double, must be > 0) */
  > #a {
    type: circle;
    r: 10px;
    fill: #e94560;
    animation: pulse 1s ease-in-out infinite;
  }
}
```

- `time-offset: <time>` — `s`/`ms` (bare number = ms). Default `0`.
- `time-scale: <number>` — playback rate. Must be `> 0` (else warns, falls back to `1`). Default `1`.
- `time-remap: <in> <out> [easing], …` — maps inherited time through an explicit
  curve instead of a linear offset/scale (this is how imported After Effects time
  remapping plays). Outside the input domain the endpoints hold. When present it
  **replaces** `time-offset`/`time-scale`.

```css
#clip { type: group; time-remap: 0s 0s, 1s 2s ease-out, 2s 0s; } /* forward, then rewind */
```

Unlike `time-offset`/`time-scale`, `time-remap` **is animatable**: given a single
time value in `@keyframes` or a `:state()`, it becomes a scalar the animation
drives, scrubbing the subtree to that instant of its local timeline. That's how a
`@machine` plays, loops, or reverses a segment of a subtree's master timeline.

```css
@keyframes seg { from { time-remap: 1.017s; } to { time-remap: 1.483s; } }
```
- Both are **static** (not animatable). Nested scopes compose — each applies to the local time it inherits. This is how imported compositions (Lottie precomps, with per-instance start time and stretch) keep independent clocks.

### Paint order — `z-index`

By default siblings paint in **document order** (later = on top). `z-index: <int>`
overrides this: siblings paint in ascending z-index, document order breaking ties.

```css
#shadow { type: ellipse; …; z-index: -1; }   /* behind its siblings */
#hat    { type: path;    …; z-index: 10; }    /* in front */
```

- Static integer; **negatives are valid** (the common case — push a node behind its siblings).
- Default `0`. Only orders **within one parent's children** (not across the whole tree).
- The same order drives **hit-testing**, so painted stacking and click priority always agree.

### Visibility window — `visible-from` / `visible-until`

Show a node (and its whole subtree) only during a time window on its **parent's**
clock. An ancestor's `time-offset`/`time-scale` shifts the window; the node's own
doesn't, so a node with `time-offset: 5s` that plays for 2s needs `visible-from: 5s;
visible-until: 7s`.

```css
#flash { type: circle; …; visible-from: 1s; visible-until: 3s; }  /* on screen 1s–3s only */
```

- `s`/`ms` (bare number = ms). Outside `[visible-from, visible-until)` the node + subtree are skipped by **both** render and hit-testing.
- Defaults `-Infinity` / `+Infinity` (always visible). Static (not animatable).

---

## 11. Animation

Set with the `animation:` shorthand and/or the `animation-*` longhands
(`-name`, `-duration`, `-timing-function`, `-iteration-count`, `-direction`,
`-delay`, `-fill-mode`), composing per standard CSS: source order wins per
sub-property; the shorthand resets the whole list, a longhand overrides only
its own sub-property; comma-separated longhands match positionally (shorter
lists cycle).

```css
animation: pulse 1.5s ease-in-out infinite;
animation: spin 3s linear infinite;
animation: slide 1s cubic-bezier(0.42, 0, 0.58, 1) 2 reverse 0.5s;

/* longhands, alone or refining a shorthand */
animation-name: pulse;
animation-duration: 1.5s;
animation: fade 1s;
animation-duration: 2s; /* duration → 2s (later wins) */
```

### Shorthand tokens (parsed by type, order-independent except time values)

| Token                                                                      | Effect            | Default    |
| -------------------------------------------------------------------------- | ----------------- | ---------- |
| keyword matching a `@keyframes` name                                       | animation `name`  | required   |
| `linear`/`ease`/`ease-in`/`ease-out`/`ease-in-out`/`step-start`/`step-end` | timing fn         | `ease`     |
| `cubic-bezier(x1,y1,x2,y2)` / `steps(n, pos)` / `linear(stops)`            | timing fn         |            |
| `infinite`                                                                 | iteration count ∞ | `1`        |
| bare integer `0 < n < 100`                                                 | iteration count   | `1`        |
| `normal`/`reverse`/`alternate`/`alternate-reverse`                         | direction         | `normal`   |
| `none`/`forwards`/`backwards`/`both`                                       | fill mode         | `forwards` |
| first `s`/`ms` value                                                       | duration          | `1000ms`   |
| second `s`/`ms` value                                                      | delay             | `0`        |

**Time-value order rule:** first time value is always duration, second always delay, regardless of magnitude. `s` × 1000; `ms` as-is.

### fill-mode (deliberate CSS divergence)

Defaults to **`forwards`** (CSS defaults to `none`) so scenes hold their final frame. The longhand composes by source order like any other sub-property — put it after the shorthand to override the shorthand's fill mode:

```css
#node {
  animation: fade 1s ease;
  animation-fill-mode: both;
} /* → both */
```

### animation-composition

`animation-composition: replace | add | accumulate` — how an animation's sampled
value composites with what earlier layers already wrote this frame (base +
`var()`/`input()` bindings + earlier animations). **Longhand only — NOT part of
the `animation` shorthand** (which resets it to `replace`), and matched
positionally against the animation list like the other longhands.

```css
#node {
  animation: shake 0.4s linear infinite;
  animation-composition: add;
}
```

- `add` / `accumulate` — numeric channels (`translateX/Y`, `rotate`, `scaleX/Y`,
  `opacity`, `stroke-width`, geometry, trim, …) are **added** onto the underlying
  value, so an `add` animation reads as a delta on top of the base pose. For
  plain `<number>`/`<length>` the two are identical (Popkorn doesn't model
  cross-iteration accumulation). A keyframe that omits an additive property
  contributes `0` (the additive identity), never the base.
- `replace` (default) — overwrite, the classic behaviour.
- **Color / gradient / path** properties fall back to `replace` under `add`/
  `accumulate` (no meaningful numeric sum).

### No duration sentinel

`1000ms` is a real, author-reachable duration — not an "unset" marker. The builder tracks assignment with a `durationSet` boolean, so `animation: spin 1s linear 1 2s` → duration `1000`, delay `2000`. `iterationCount = Infinity` is the genuine value for `infinite`.

### Negative delay

Supported (standard CSS seek-forward). `animation: slide 1s linear -0.5s` starts already 500ms in.

---

## 12. @keyframes

```css
@keyframes pulse {
  0% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.3);
    opacity: 0.7;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}

@keyframes twinkle {
  0%,
  100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.6);
    opacity: 0.5;
  }
}
```

- Selectors: `from` (=0), `to` (=100), or `<n>%`, normalized to a 0–1 timeline. A multi-selector block takes its first selector's offset.
- **`transform:` in a keyframe is decomposed** into `translateX/translateY/rotate/scaleX/scaleY` so it merges with (not replaces) the base transform.
- Each property animates off its own keyframes, per CSS: a property omitted from an intermediate keyframe interpolates straight across it (`0% { opacity: 0; r: 10px } 50% { opacity: 1 } 100% { opacity: 0; r: 50px }` sweeps `r` 10 → 50 over the whole timeline). The node's authored base value is only used at the edges — if a property's earliest keyframe isn't `0%` (or its latest isn't `100%`), the missing edge is synthesized from base.

### Animatable properties

Numeric (lerp): `translateX`, `translateY`, `rotate`, `scaleX`, `scaleY`, `opacity`, `stroke-width`, `x`, `y`, `width`, `height`, `rx`, `ry`, `cx`, `cy`, `r`, `outer-radius`, `inner-radius`, `outer-roundness`, `inner-roundness`, `sides`, `rotation`, `stroke-dashoffset`, `trim-start`, `trim-end`, `trim-offset`, `offset-distance`, `font-size`, `border-top-left-radius`, `border-top-right-radius`, `border-bottom-right-radius`, `border-bottom-left-radius` (the `border-radius` per-corner longhands), `letter-spacing`, `line-height`.
Color (rgb/rgba lerp): `fill`, `stroke` (solid colors).
Gradient paint: `fill`, `stroke` — interpolated when endpoints are **compatible** (same gradient type + stop count); otherwise step.
Path shape: **`d` morphs** between any two paths. The **same command sequence** (same letters, same order/counts) pairs points as written; other pairs are matched automatically (points added, start and direction lined up, extra subpaths grow from their centre). Trim, fill-rule, hit-testing keep working on the morphing path.
Filter/shadow: `box-shadow` — each shadow's `dx`/`dy`/`blur`/`spread`/color animates through the same object-endpoint path as `filter`.
`sides` is a number like the rest, but the point count is its floor, so a tween steps between whole counts. **Not animatable:** `time-offset`, `time-scale`, `mix-blend-mode`, `font-style`, `text-transform`. (`time-remap` **is** animatable — see §10.)

```css
@keyframes recolor {
  /* gradient stop animation (compatible endpoints) */
  0% {
    fill: linear-gradient(45deg, #ff6b6b 0%, #4ecdc4 100%);
  }
  100% {
    fill: linear-gradient(45deg, #ffe66d 0%, #a855f7 100%);
  }
}
@keyframes blob {
  /* path morph — same commands, so points pair as written */
  0% {
    d: "M 400 150 C 483 150 550 217 550 300 C 550 383 483 450 400 450 Z";
  }
  100% {
    d: "M 400 130 C 520 180 580 240 560 320 C 540 400 460 470 380 460 Z";
  }
}
```

### Per-keyframe easing & step-end (hold) keyframes

Put `animation-timing-function:` **inside** a keyframe block — controls the transition **from that keyframe to the next**:

```css
@keyframes move {
  0% {
    transform: translateX(0);
    animation-timing-function: ease-out;
  }
  50% {
    transform: translateX(100px);
    animation-timing-function: step-end;
  } /* HOLD */
  100% {
    transform: translateX(200px);
  }
}
```

`step-end` holds the _from_ value and jumps at the next keyframe. No easing → falls back to the animation-level timing function.

Keyframe intervals are half-open: at a keyframe's exact time that keyframe's value applies, so a `step-end` hold switches **exactly** at the next keyframe, and two stops at the same offset resolve to the later one. `time-remap` stops follow the same rule: a `step-end` on a stop holds its output until the next stop's input time, then jumps.

---

## 13. Easing functions

The standard CSS named easings — `linear`, `ease`, `ease-in`, `ease-out`,
`ease-in-out` — all work as in CSS. Beyond those:

| Name                        | Curve                                             |
| --------------------------- | ------------------------------------------------- |
| `step-start`                | jump to 1 at t=0, hold (= `steps(1, jump-start)`) |
| `step-end`                  | hold 0 until t=1, then 1 (= `steps(1, jump-end)`) |
| `cubic-bezier(x1,y1,x2,y2)` | custom (Newton-Raphson solve)                     |
| `steps(<n>, <position>?)`   | staircase of `n` intervals                        |
| `linear(<stop-list>)`       | piecewise-linear (springs/bounces)                |

**`steps(<n>, <position>?)`** — CSS Easing L1 step function. `position` is one of
`jump-start`/`jump-end` (default)/`jump-none`/`jump-both`, plus the aliases
`start` (= jump-start) and `end` (= jump-end). `step-start`/`step-end` are the
one-step shorthands.

**`linear(<stop-list>)`** — CSS Easing L2 piecewise-linear curve. Comma-separated
control points, each `<number>` (the output) with optional 1–2 `<percentage>`
input positions; two percentages make a flat segment. Missing input positions
distribute evenly between neighbours. Outputs may exceed 1 to overshoot, so
linear() is the way to approximate a spring or bounce with two plain keyframes,
e.g. `animation-timing-function: linear(0, 1 33%, 0.55 46%, 1 62%, 0.78 74%, 1)`.

All easings work in the `animation` shorthand, the `animation-timing-function`
longhand, and per-keyframe (inside a keyframe block).

Direction semantics: `normal` → progress; `reverse` → 1−progress; `alternate` → forward on even iterations, back on odd; `alternate-reverse` → opposite parity. The held final frame under `forwards`/`both` accounts for direction and iteration parity.

---

## 14. Interactivity

### Runtime inputs via `input(...)` + `var(...)`

```css
:root {
  --cursor-x: input(cursor.x);
  --cursor-y: input(cursor.y);
}
#follower {
  type: circle;
  r: 30px;
  fill: #e94560;
  cx: var(--cursor-x);
  cy: var(--cursor-y);
}
```

Input paths: `cursor.x`, `cursor.y` (canvas-local px), `cursor.isDown` (1/0), `scroll.x`, `scroll.y`, `time` (ms). Unknown → `0`.
**`input()` is numeric only** — `cursor`/`scroll`/`time` feed numbers, no color/string input source. `var()` is typed (see §3): it can carry a number, a color, or a string, and re-resolves live wherever it's used. Any value containing `var()`/`input()` is deferred to render-time (except structural props, folded at build time — see §3).

### Pseudo-states

```css
#btn {
  type: circle;
  r: 30px;
  fill: #e94560;
  &:hover {
    fill: #ff6b8a;
    transform: scale(1.2);
  }
  &:active {
    fill: #c73e54;
    transform: scale(0.9);
  }
}
```

- Hit-testing uses the inverse world matrix (regions match paint exactly), respects clip regions, returns the topmost interactive node.
- A state block (`&:hover`/`&:active`/`:state()`) can override any animatable property as an instant snap, plus the text strings `content`, `font-family`, `font-weight`, `text-anchor`/`text-align` (always snap, never tween).
- `active` falls back to `hover` styles if no `&:active` block.
- **Transform overrides layer on top of running animations:** `translate`/`rotate` additive, `scale` multiplicative.

**Hit-testing bubbles like the DOM.** Any shape whose _geometry_ contains the
pointer credits its **nearest interactive ancestor-or-self**:

- A `&:hover`/`&:active` on a `type: group` now works — hovering **any**
  descendant shape flips the group's state (groups have no geometry of their own,
  so this is the only way they get hit).
- An interactive shape's hover region **includes descendant geometry that pokes
  outside its own outline** (e.g. a leaf overhanging its stem group).
- **Nearest wins:** a directly-interactive child still beats an interactive
  ancestor inside the child's own geometry; topmost paint depth breaks ties, so
  hit priority stays "paint order, reversed" (matches `z-index`).
- Hit-testing is **geometry-only** — an unpainted shape (`fill: none`, no stroke)
  still hits, and now bubbles to its interactive ancestor too. Give a purely
  decorative-but-invisible child `pointer-events: none` if you don't want it
  enlarging the parent's hit region.

**`pointer-events: none | auto`** (default `auto`) removes a node **and its whole
subtree** from hit-testing: its geometry neither hits it nor bubbles to an
ancestor. Simplification vs. CSS: we do **not** support re-enabling — a
`pointer-events: auto` on a descendant of a `none` node is ignored. Static
property: not animatable, not overridable inside a `&:hover`/`&:active` block.
Mask sources are likewise never hit-testable (skipped whole, same as `none`).

**Styling a child on the parent's state** — put a `> #child` rule inside the
state block (the DSL spelling of CSS `#card:hover > #icon { … }`):

```css
#card {
  type: rect;
  width: 200px;
  height: 120px;
  fill: #1a1a2e;
  > #icon {
    type: circle;
    cx: 100px;
    cy: 60px;
    r: 20px;
    fill: #888;
  }
  &:hover {
    fill: #2a2a4a; /* the card itself */
    > #icon {
      fill: #fff;
      transform: rotate(15deg);
    } /* that child */
  }
}
```

- Targets a **direct child** by `#id`/`.class`; consumes the same properties as any
  state block. Overrides apply/unapply exactly when
  the parent's own do (same frame-walk point, same additive/multiplicative
  transform composition), and `&:active` falls back to `&:hover` for children too.
- Being targeted does **not** make the child hit-testable — only the parent
  reacts to the pointer; the child rides the parent's state.
- **Transition fallback for a targeted child:** its own node-level `transition:`
  (declared in its normal `> #child` body) wins; else the `transition:` declared
  inside the parent's state block governs the children it lists; else the change
  snaps. Either way the tween is anchored on the _parent's_ state flip.
- One level is the supported depth: a child driven this way does not re-cascade
  its own state-child rules.

### Transitions

`transition` makes a state flip **tween** its overridable properties (`fill`,
`stroke`, `stroke-width`, `opacity`, `transform`) from the currently displayed
value to the target instead of snapping — on both enter and exit.

```css
#btn {
  type: circle;
  r: 30px;
  fill: #e94560;
  transition:
    fill 0.3s ease,
    transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
  &:hover {
    fill: #ff6b8a;
    transform: scale(1.2);
  }
}
```

- Syntax: `transition: <property> <duration> [<easing>] [<delay>]`, comma-list;
  plus `transition-property` / `-duration` / `-timing-function` / `-delay`
  longhands composing positionally like the animation longhands. `all` is the
  default property; a zero-duration transition is instant (no tween).
- Declarable at node level (governs enter and exit) or inside a state block
  (governs entering that state — CSS asymmetric timing).
- Runtime only, driven by wall-clock in the interaction layer. The animation
  **timeline stays a pure function of time** — `seek(t)` twice is identical
  whenever no interaction state changes.
- Color tweens interpolate; a null↔color paint change snaps (nothing to lerp).

### State machines — `@machine` / `:state()`

For interaction a `:hover`/`:active` override **can't** express — a state that
outlives the pointer (toggles, "intro once then loop", timeouts, app-state
driven looks). `:hover`/`:active` still cover plain hover/press buttons; reach
for `@machine` only when a state must persist.

<!-- repo-only -->

**Full spec + rationale:
[docs/state-machines.md](../../../docs/state-machines.md); worked scenes:
`examples/popkorn/10-state-machine--lamp.css` and
`11-state-machine--app-shell.css`.**

<!-- /repo-only -->

```css
:root {
  --energy: 0;
  --tap: trigger;
} /* inputs = custom props; trigger auto-resets */

@machine cat {
  initial: idle;
  state idle {
    to: excited on click(#hitbox);
    to: hyper when style(--energy > 80) mix 300ms ease-in-out;
  }
  state excited {
    to: idle on complete;
  } /* this state's animations finished */
  state hyper {
    to: idle when style(--energy <= 80);
    emit: overheat;
  }
  state * {
    to: idle on event(reset);
  } /* any-state, checked before current */
}

#cat:state(idle) {
  animation: breathe 2s ease-in-out infinite;
}
#cat:state(excited) {
  animation: jump 600ms ease-out;
} /* restarts on entry */
```

- One `@machine` = one graph; **multiple blocks run concurrently** (a blink loop
  and button logic don't share a graph). Declare `initial:`.
- `to: <state> [on <trigger>] [when <guard> [and <guard>]*] [mix <dur> [<easing>]]`.
  **Declaration order = priority** (first passing transition wins). Guards ANDed
  only.
- **Triggers (`on …`), zero host code:** `click(#id)` `pointerdown/up(#id)`
  `hoverstart/end(#id)` (or `(:root)` for anywhere) · `complete` (state's
  animations done) · `event(name)` (host escape hatch — `player.fire('name')`).
- **Guards (`when style(…)`):** MQ-range comparisons over `--vars` and `input()`
  paths: `--energy > 80`, `--mood: happy` (equality), `input(cursor.x) < 400`,
  `state-time > 2s` (reserved per-machine timer → timeouts), plus `media.*`
  (`prefers-reduced-motion`, `hover`, `width`, `height`).
- **`:state(name)` is a full rule** — including `animation:`, which is the
  capability jump over `:hover` (a state can _start_ an animation, re-anchored at
  entry time). Namespace as `:state(cat.idle)` if two machines share a name.
- **Machine scenes are unbounded** (no loop-wrap / play-once clamp); a one-shot
  `:state()` animation holds its final frame — `:state()` animations default to
  `animation-fill-mode: both`, not the node-level `forwards`.
- **Host API:** `player.setVariable('--energy', 80)` / `player.fire('--tap')` /
  `player.getVariable(...)`; events out are `emit: name` (on entry) →
  `popkorn:machine-event` CustomEvent, plus `popkorn:statechange` on every
  transition. (All player DOM events are namespaced under `popkorn:`.)
- Seek stays pure as a function of `(time, machineState)` — machine state lives
  off the timeline (invariant 4 holds). `mix` currently hard-cuts (tween parses
  but isn't wired yet).

### Scrubbing — `animation-timeline`

Drive an animation by a **0..1 value** instead of the clock — the same
`var()`/`input()` vocabulary used everywhere else:

```css
#bar {
  animation: fill-up 1s linear;
  animation-timeline: var(--progress);
} /* host-fed 0..1 */
#hero {
  animation: reveal 1s ease-out;
  animation-timeline: input(scroll.progress);
}
```

- `scroll.progress` is scroll position normalized to 0..1 (raw offset stays
  `scroll.y`). Orthogonal to `@machine`; web scenes need zero host code, native
  hosts feed `var(--progress)`.

---

## 15. Embedding — `<popkorn-player>`

Auto-registered custom element wrapping a shadow-DOM canvas.

- **Attributes:** `src` (DSL string), `width` (400), `height` (300), `background`, `loop`, `controls`, `autoplay`, `fit`.
  - `loop` (boolean attr) — timeline loops instead of holding the last frame.
  - `controls` (boolean attr) — shows a play/pause + scrubber + time overlay.
  - `autoplay` (boolean attr) — start playing on load.
  - `fit` — how the scene scales into the element box: `contain` (default, letterbox), `cover` (crop to fill), `fill` (stretch per-axis), `none` (1:1, top-left, may clip).
- **JS props:** `source`, `width`, `height`, `background`, `loop`, `currentTime` (ms, read-only).
- **Methods:** `play()`, `stop()`, `reset()`, `pause()` (freezes timeline, keeps interaction), `resume()`, `seek(ms)`.
- **Events** (namespaced under `popkorn:`): `popkorn:ready`
  (`detail.sceneRoot`), `popkorn:error` (`detail.error`), `popkorn:complete`,
  `popkorn:timeupdate` (`detail.time/duration`), and `popkorn:click`
  (`detail.{id,path,x,y}` — fires with no opt-in when a press+release land on the
  same shape; `id`/`path` credit the nearest `cursor: pointer`/interactive
  ancestor).
- **`cursor: pointer`** on a node marks it interactive and shows a pointer cursor
  on hover (static, not animatable).

```js
const player = document.querySelector("popkorn-player");
player.source = myDslCode; // parse + build + play
```

---

## 16. Example scene

One scene exercising the shapes that make Popkorn _not_ plain CSS — `:root`
stage config, `type:` shapes, `>` nesting, `@define`/`use:` symbols, keyframe
wiring, a motion path, and `var(--…)`/`&:hover` interactivity:

```css
:root {
  width: 800px;
  height: 600px;
  background: #0a0a1a;
  --cursor-x: input(cursor.x);
}

@keyframes twinkle {
  0%,
  100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.6);
    opacity: 0.4;
  }
}
@keyframes travel {
  0% {
    offset-distance: 0%;
  }
  100% {
    offset-distance: 100%;
  }
}

@define star {
  /* reusable symbol */
  type: circle;
  r: 8px;
  fill: #fbbf24;
  transform-origin: center;
  animation: twinkle 2s ease-in-out infinite;
}

#star1 {
  use: star;
  cx: 200px;
  cy: 120px;
}
#star2 {
  use: star;
  cx: 400px;
  cy: 120px;
  fill: #60a5fa;
} /* fill overrides */

#comet {
  /* rides a motion path */
  type: circle;
  r: 12px;
  fill: #ffffff;
  offset-path: path("M0 400 C200 200 600 200 800 400");
  offset-rotate: auto;
  animation: travel 4s linear infinite;
}

#scene {
  /* group with a > nested, interactive child */
  type: group;
  transform: translate(400px, 300px);
  > #follower {
    type: circle;
    r: 30px;
    fill: #e94560;
    cx: var(--cursor-x);
    &:hover {
      fill: #ff6b8a;
      transform: scale(1.2);
    }
    &:active {
      fill: #c73e54;
      transform: scale(0.9);
    }
  }
}
```

<!-- repo-only -->

More worked scenes (static composition, keyframe groups, state machines) live in
`examples/popkorn/`.

<!-- /repo-only -->

---

## 17. Gotchas cheat-sheet

- **`type:` omitted → `group`.** Only the `type:` declaration picks a shape; no selector does.
- **`fill` and `stroke` default to `none`** — `stroke-width: 1` alone paints nothing.
- **fill-mode defaults to `forwards`**, not CSS's `none`.
- **1000ms duration is real**, not a sentinel; the second shorthand time value is always the delay.
- **`infinite` = ∞ iterations**.
- **Rotation lerps linearly** (no shortest-arc) — intentional for full-turn spins.
- **Unsupported (parse but do nothing):** `object-fit`, `href`/`src` (use `content: url()`), `points` (use `sides`). (`steps()`/`linear()` easing **are** supported — see §13; `text-align`/`line-height`/`letter-spacing` and `mix-blend-mode` **are** supported — see §5/§6.)
- **`var()` is typed (number/color/string); `input()` stays numeric only** — see §3.
- **Gradients + path `d` ARE animatable** — gradients only between _compatible_ endpoints (same type/stop count), else they step; `d` and `clip-path: path()` between any two paths.
- **`opacity` on a group fades it as one image** (overlapping children don't show through each other); `mix-blend-mode` on a group blends the composited group.
- **`:root { duration }`** sets the loop point; set it for a static tail or a `visible-from`/`visible-until`-only scene.
- **`time-scale`/`time-offset`** retime a node + its subtree (precomp-style); static, must be `> 0` for scale.
- **Paint order = document order**, override with `z-index` (negatives allowed); it also sets hit-test priority.
- **`visible-from`/`visible-until`** gate a node + subtree to a time window on the parent's clock, unaffected by the node's own `time-offset` (skipped in render _and_ hit-test outside it).
- **Geometry props are type-gated** — `r` on a rect is ignored, etc.
- **`@machine` scenes are unbounded** — no loop-wrap/play-once clamp; `:state()` animations default to `fill-mode: both` (a one-shot holds its final frame), unlike the node-level `forwards`.
- **`filter`** supports only `blur()` (animatable) and `drop-shadow()` (static); anything else is dropped.
- **`border-radius` has no elliptical slash form** (`10px / 20px`) — corners are circular only; use `type: path` for an elliptical corner.
- **`box-shadow` `spread` only inflates `rect`/`circle`/`ellipse`** — on `path`/`star`/`polygon` it falls back to a plain `filter: drop-shadow()` and spread is ignored.
- **`letter-spacing` is a no-op on the RN/Skia backend** (pinned divergence) — Canvas2D and SVG both realize it.
- Unrecognized enum keywords silently fall back to the default.
- **No `//` comments, no `.5` numbers, no exponents** (`0.5`, not `.5`).

---

<!-- repo-only -->

## Source files

- Parser & AST: `packages/popkorn-parser/src/{parser,ast,parser.test}.ts`
- Scene builder & types: `packages/popkorn-player/src/scene/{builder,types,transform,polystar,clip,path-parser}.ts`
- Renderer: `packages/popkorn-player/src/renderer/{canvas2d,types,interface}.ts`
- Animation: `packages/popkorn-player/src/animation/{easing,keyframes,scheduler,registry}.ts`
- Runtime & component: `packages/popkorn-player/src/runtime/{loop,inputs,variables,interaction,hit-test,state-machine}.ts`, `component.ts`
- Examples: `examples/*.css`, `examples/lottie/*.css`
- Lottie converter: `packages/popkorn-converters/src/lottie2popkorn.ts`
<!-- /repo-only -->
