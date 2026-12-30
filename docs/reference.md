# Popkorn Format Reference

The complete reference for the Popkorn format. See the [README](../README.md) for setup and usage.

## Canvas Configuration

Canvas size and background go in the `:root` rule (the same rule that holds
`--variables`):

```css
:root {
  width: 800px;
  height: 600px;
  background: #1a1a2e;
  overflow: hidden; /* default: crop content to the stage box */
  duration: 3s;     /* optional clip length; default: latest animation end */
  random-seed: 1;   /* optional; keeps random() rolls stable across edits */
}
```

`duration: <time>` (positive; `s`, `ms`, or a bare number of ms) sets the scene's length: where a looping
player wraps, where a play-once player holds and fires `complete`, and the
length exporters render. Without it the length is the latest animation end
in scene time (an `infinite` animation counts one iteration), so a static tail after the
last keyframe, or a scene timed only by `visible-from`/`visible-until`, needs
an explicit `duration`. Setting it also makes an all-`infinite` scene wrap at
`duration` instead of free-running, and bounds a time-scoped scene. In a
`@machine` or `:state()` scene the clock stays unbounded; `duration` only
suggests an export length there.

Content is clipped to the `width`×`height` stage box by default (`overflow:
hidden`), matching an After Effects comp / Lottie player: anything drawn past
the edge is cropped, and a pointer outside the box hits nothing. Set `overflow:
visible` to let content spill past the artboard (clipping is also skipped when
`:root` declares no `width`/`height`, since there's no stage to clip to).

## Selectors & Values

Selectors are `#id`, `.class`, or `:root`; any other `:pseudo` selector at the
top level is a parse error. Lengths accept `px`, `em`, `rem`, `%`, and the time
units `s` / `ms`, plus the angle units `deg` / `grad` / `rad` / `turn`; many
properties also take a bare number (fractions for `trim-*`/`offset-distance`,
milliseconds for `time-*`/`visible-*`, counts for `sides`). Popkorn lengths are
unitless scene coordinates: `px` is accepted as cosmetic sugar (the number is
used as-is), and `em`/`rem` parse and round-trip but have no font-relative
effect (the parser warns (`unit-has-no-effect`) when they're used). Numeric values also
accept `calc()` (`+`/`-`/`*`/`/`, parens, `var()`/`input()` operands) and the CSS
math functions: comparison `min()`, `max()`, `clamp(MIN, VAL, MAX)`; stepped
`round([nearest|up|down|to-zero,] value, step)`, `mod()` (sign of the divisor),
`rem()` (sign of the dividend); trig `sin()`, `cos()`, `tan()` (bare operands are
radians, angle units convert) and `asin()`, `acos()`, `atan()`, `atan2(y, x)`
(returning degrees); exponential `pow(base, exp)`, `sqrt()`, `hypot(…)`,
`log(x[, base])`, `exp()`; and `abs()`, `sign()`, plus the `e` and `pi`
constants. Two zero-arg **structural** functions round it out: `sibling-index()`
and `sibling-count()` (a node's 1-based position among all its siblings, and the
total), resolved to a constant at build time per node (see [Repeat & sibling
math](#repeat--sibling-math)). Each argument is a full `calc()` expression; they
nest in and out of `calc()`, and re-evaluate per frame with reactive operands. Colors accept hex 3–8 digits (`#rgb` …
`#rrggbbaa`), `rgb()`/`rgba()`, `hsl()`/`hsla()`, `oklab()`/`oklch()`, and CSS named colors, for
both solid colors and gradient stops. Block comments (`/* … */`) and a trailing
`;` before `}` are allowed.

## CSS aliases

A handful of familiar CSS properties are accepted as write-in-only sugar and
rewritten to their canonical Popkorn names at parse time (the saved/serialized
format always uses the canonical name):

| You may write | Rewrites to | Notes |
| --- | --- | --- |
| `left` / `top` | `x` / `y` | `right` / `bottom` are rejected: there is no containing box, so position with `x`/`y`. On `circle`/`ellipse`, `x`/`y` set the bounding-box top-left and are converted to `cx`/`cy` (static only; explicit `cx`/`cy` wins). |
| `color` | `fill` | Handy for text. |
| `background` | `fill` | On `:root` this still sets the stage color. |
| `border-radius: <r>` | `rx` + `ry` | A single value stays uniform. 2–4 values expand to the per-corner longhands (`border-top-left-radius` etc., CSS shorthand fill order). The elliptical slash form (`10px / 20px`) is rejected: corners are circular, so use `type: path`. |
| `border: <w> solid <c>` | `stroke-width` + `stroke` | Only `solid` (and `none`); other styles are rejected. |

Aliases work everywhere a declaration does (rule bodies, `@keyframes`,
`&:hover`/`&:active`, and `@define`), so for example animating `border-radius` in
`@keyframes` animates `rx`/`ry`. Box-model properties (`padding`, `margin`,
`position`) are rejected with a warning: Popkorn has no box model. (`display` is
supported, with a visibility meaning; see Layering & Visibility.)

On a `rect`, setting only `rx` (or only `ry`) rounds both axes, as in SVG.

## Shapes

```css
/* Rectangle */
#rect {
  type: rect;
  x: 100px;
  y: 100px;
  width: 200px;
  height: 150px;
  rx: 10px;          /* border radius */
  fill: #4ecdc4;
  stroke: #333;
  stroke-width: 2px;
}

/* Circle */
#circle {
  type: circle;
  cx: 300px;
  cy: 200px;
  r: 50px;
  fill: #e94560;
}

/* Ellipse */
#ellipse {
  type: ellipse;
  cx: 500px;
  cy: 200px;
  rx: 60px;
  ry: 40px;
  fill: #ffe66d;
}

/* Group (for nesting) */
#group {
  type: group;
  transform: translate(100px, 100px);

  > #child {
    type: circle;
    cx: 0;
    cy: 0;
    r: 20px;
    fill: white;
  }
}

/* Path: arbitrary SVG geometry */
#path {
  type: path;
  d: 'M10 10 L50 50 L10 50 Z';
  fill: none;
  stroke: #fff;
  stroke-width: 2px;
}
```

`type: path` takes an SVG `d` string supporting the commands `M L H V C S Q T A Z`
(absolute and relative), including smooth-curve reflection (`S`/`T`) and true
elliptical arcs (`A`); a degenerate arc collapses to a straight line.

A rect's corners also take the four CSS longhands, `border-top-left-radius`,
`border-top-right-radius`, `border-bottom-right-radius`, and
`border-bottom-left-radius`, when the corners aren't uniform:

```css
#tab {
  type: rect;
  x: 0; y: 0; width: 160px; height: 48px;
  rx: 8px;                         /* uniform fallback */
  border-top-left-radius: 8px;
  border-top-right-radius: 8px;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;   /* square bottom, rounded top */
  fill: #4ecdc4;
}
```

Each longhand is independently animatable and bindable. A corner left unset
seeds from the uniform `rx`, so animating a single corner in `@keyframes`
ramps it up from that shared radius rather than from zero.

## Text

```css
#label {
  type: text;
  content: "Hello";
  x: 400px;
  y: 300px;
  font-size: 32px;        /* default 16px */
  font-family: sans-serif; /* keyword or "Quoted Family"; default sans-serif */
  font-weight: bold;       /* keyword or number (700); default normal */
  font-style: italic;      /* normal | italic (oblique draws italic); default normal */
  text-transform: uppercase; /* none | uppercase | lowercase | capitalize; default none */
  text-anchor: middle;     /* start | middle | end; default start */
  text-align: center;      /* CSS spelling of the same thing, see below */
  letter-spacing: 1px;     /* extra space between characters; default 0 */
  line-height: 1.4;        /* unitless multiplier, px, or %; default 1.2 × font-size */
  fill: #ffffff;
}
```

`text-align` is the CSS spelling of `text-anchor`: `left`/`start` maps to
`start`, `center` to `middle`, and `right`/`end` to `end`.

`content` may contain `\n`-separated lines; a multi-line text node measures
each line, takes the widest as its width, and stacks the lines by
`line-height`. `line-height` accepts a unitless number (a multiplier on
`font-size`), a `px` length, or a `%` of `font-size`. Left unset, it is
`font-size * 1.2`, matching CSS's `normal` line-height.

`text-transform` changes only the drawn and measured string; `content` keeps
its authored case. `capitalize` uppercases the first letter of each word
(apostrophes don't start a word, so "don't" becomes "Don't"). `font-style`
and `text-transform` can be overridden in `:hover`/`:state()` and driven by
`var()`, like `font-weight`.

Text nodes carry `fill`/`stroke`/gradients/opacity/transforms/clipping like any
other shape. `x`, `y`, `font-size`, `letter-spacing`, and `line-height` are
animatable and bindable.

## Star & Polygon

`type: star` and `type: polygon` are pure-geometry shapes (radius, points,
rotation) synthesized into the path pipeline, so they get fill, stroke, trim,
gradients, hit-testing and `fill-rule` like any path. Geometry matches Lottie/After
Effects: with `rotation: 0` the first point faces straight up.

```css
#star {
  type: star;
  sides: 5;              /* number of star points */
  outer-radius: 130px;   /* tip radius */
  inner-radius: 45px;    /* valley radius (star only) */
  rotation: 0deg;        /* default 0 = pointing up */
  cx: 400px;             /* center */
  cy: 300px;
  outer-roundness: 0%;   /* 0 = sharp; >0 rounds the tips into beziers */
  inner-roundness: 0%;   /* valley rounding (star only) */
  fill: #ffe66d;
}

#hexagon {
  type: polygon;         /* `sides` vertices on the outer radius, no inner */
  sides: 6;
  outer-radius: 70px;
  cx: 160px;
  cy: 150px;
  fill: #4ecdc4;
}
```

`sides`, `outer-radius`, `inner-radius`, `rotation`, `outer-roundness`,
`inner-roundness`, `cx` and `cy` are animatable and bindable. A fractional
`sides` is floored to whole points (as lottie-web does), so tweening it steps
from one point count to the next. `outer-roundness`/`inner-roundness` round
the tips and valleys (a percentage of the edge length turned into a bezier
handle), and correspond one-to-one to After Effects' star roundness.

## Symbols

`@define <name> { ... }` declares a reusable symbol whose body is an ordinary
rule body (declarations, `>` children, `&:hover`/`&:active`). Instantiate it
with `use: <name>`; use-site declarations override the definition's, in state
blocks too.

```css
@define spark {
  type: circle;
  r: 5px;
  fill: #fbbf24;
}

#spark1 { use: spark; cx: 100px; cy: 100px; }
#spark2 { use: spark; cx: 200px; cy: 140px; fill: #60a5fa; } /* recoloured */
```

Symbols are expanded at build time by deep-cloning; each instance gets its own
animation state, and cloned children get namespaced ids (`spark1.tail`) so
instances never collide.

A symbol's children may use [`repeat:`](#repeat--sibling-math), and a [scoped
property](#scoped-custom-properties) can set the count per instance. `repeat:` on
the `@define` body itself is a build error; put it on the node that `use:`s it.

```css
@define burst {
  --n: 8;
  > #ray { type: rect; width: 4px; height: 20px; fill: #fbbf24; repeat: var(--n);
           rotate: calc(sibling-index() / sibling-count() * 360deg); }
}
#small { use: burst; }
#big   { use: burst; --n: 16; }             /* #big.ray-1 … #big.ray-16 */
```

## Repeat & sibling math

`repeat: <positive-integer>` on any node rule stamps it N times as consecutive
siblings in document order. It is authoring-only sugar (not a Lottie import
target) and composes with `use:`.

```css
#tick { type: rect; width: 2px; height: 8px; repeat: 60; }   /* any node */
#field { use: dot; repeat: 150; }                            /* or a symbol */
```

Expansion happens at build time, right after `use:` merge. The copies are
ordinary scene nodes, so the render loop, transforms, animation, and
hit-testing are untouched. The count is **structural**: a static
`var()`/`calc()` folds to a literal, but a reactive `input()`/`var()` is a build
error (node count is fixed over the timeline). `repeat: 1` ≡ absent; `0`,
negative, non-integer, or a count over the cap of `10000` are build errors (hide
a node with `display: none` rather than repeating it zero times).

**Identity.** Copies derive ids from the declared id, 1-based: `#field` →
`field-1` … `field-N`. Descendants re-suffix the same way, so `#field-2`'s child
`#arm` becomes `#arm-2`, keeping every id unique and per-copy targetable, and
`popkorn:click` reports the derived id. A later pure-property rule on a derived
id overrides just that copy (`#field-3 { fill: red }`); a rule that *re-declares*
the node (its own `type:`/`use:`/children) whose id collides with a copy is a
build error. Nested repeats multiply naturally (a `repeat:`ed node inside a
`repeat:`ed subtree), up to 100,000 nodes in the whole scene.

**Variation.** `repeat:` stamps *identical* copies; differentiate them with
`sibling-index()` / `sibling-count()` (and [`random(per-element, …)`](#random-values)) in ordinary
property formulas. Both count **all** siblings, so give a repeated family its own
parent group. They resolve at build time into constants, valid anywhere a length
or number is (including `@keyframes` bound to the copies).

```css
/* row */     cx: calc(100px + sibling-index() * 50px);
/* ring */    cx: calc(400px + cos(sibling-index() / sibling-count() * 6.2832) * 180px);
/* grid */    cx: calc(mod(sibling-index() - 1, 10) * 40px);
              cy: calc(round(down, (sibling-index() - 1) / 10) * 40px);
/* stagger */ animation-delay: calc(sibling-index() * -0.15s);
/* jitter */  translate: random(per-element, -8px, 8px) random(per-element, -8px, 8px);
/* re-stack */ z-index: calc(0 - sibling-index());
```

To read a copy's index from its children, store it in a
[scoped custom property](#scoped-custom-properties): `--i: sibling-index()`.

## Random values

`random()` is the CSS Values 5 function: a value picked from a range, rolled
once when the scene is built and then held as a constant.

```
random([per-element || --ident]?, <min>, <max>[, by <step>])
```

```css
#star  { r: random(2px, 6px); }                        /* one roll */
#dot   { use: dot; repeat: 40;
         cx: random(per-element, 0px, 800px);          /* one roll per copy */
         opacity: random(per-element, 0.2, 1, by 0.2); }
#a     { cy: random(--row, 100px, 300px); }            /* #a and #b share */
#b     { cy: random(--row, 100px, 300px); }            /* one roll */
```

- `<min>` and `<max>` are numbers or lengths with the same unit; the result
  carries that unit. `by <step>` snaps the result to `min + n * step`, never
  past `max`.
- Without `per-element`, each call site rolls once, so every node that shares a
  declaration (symbol instances, `repeat:` copies) gets the same value. With
  `per-element`, each node rolls its own.
- `--ident` names a roll: calls with the same ident and range share one value
  across declarations.
- Rolls are deterministic. The seed comes from the scene source, so the same
  file always builds the same scene; editing the file can reroll values.
  `:root { random-seed: <number>; }` seeds from that number instead, so an edit
  rerolls only the calls whose own range, property or node id changed. Pick
  another number for another arrangement.
- It works anywhere a number or length does, including `@keyframes` (rolled per
  animated node) and inside `calc()`. It is static: the value doesn't change
  over the timeline.
- A malformed call raises the `invalid-random` diagnostic.

## Transforms

```css
#shape {
  transform: translate(100px, 50px);
  transform: rotate(45deg);
  transform: scale(1.5);
  transform: skew(15deg, 5deg); /* skewX(15deg) skewY(5deg) also work */
  transform: matrix(0.9, 0.2, 0.3, 1, 40, 10); /* a, b, c, d, e, f */
  transform: translate(100px, 50px) rotate(45deg) scale(1.5);
}
```

`skew(ax, ay)` / `skewX(a)` / `skewY(a)` shear the shape (angles in `deg`);
`skew(a)` skews x only. Like the other channels they pivot around
`transform-origin` and animate in `@keyframes`. Skew is a common way to fake
perspective in CSS art.

`matrix(a, b, c, d, e, f)` is the CSS 2D affine matrix. It decomposes onto the
same channels (translate, rotate, scale, skewX), so it animates in `@keyframes`
and mixes with other functions last-wins per channel. Use it to fit a rectangle
onto any parallelogram. Transforms are affine only: there is no `perspective`
or `matrix3d`.

The individual CSS transform properties `translate:`, `rotate:`, and `scale:`
also work and write the **same** channels as `transform:`, so
`translate: 100px 50px` equals `transform: translate(100px, 50px)`. Mixing them
with `transform:` on one node is last-declaration-wins per channel (not CSS's
additive layering).

`transform-origin` sets the pivot for rotation, scale, and skew (default `0 0`).
Accepts the keywords `center`/`top`/`left`/`right`/`bottom`, percentages, or
lengths; a single value fills the other axis with `50%`.

```css
#spinner {
  type: rect;
  x: -40px; y: -40px; width: 80px; height: 80px;
  transform-origin: center;        /* rotate about the middle, not the corner */
  animation: spin 2s linear infinite;
}
```

## Color spaces (`oklab()` / `oklch()`)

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

> The interpolation spaces are sRGB (the default), `oklab`, and `oklch`. Out-of-gamut results clip per channel
> rather than gamut-mapping along constant lightness. `in <space>` gradients are
> realized by inserting intermediate sRGB stops, so all three backends show the
> same ramp.

## Gradient Fills

`fill` and `stroke` accept CSS gradients. Color stops are hex, `rgb()`/`rgba()`,
`hsl()`/`hsla()`, or a named color (as are solid `fill`/`stroke` colors). Omitting a stop's percentage
auto-distributes it evenly; a `linear-gradient` with no angle defaults to
`to bottom` (180deg).

```css
#a {
  type: rect;
  /* 0deg points up, 90deg right (CSS angle convention) */
  fill: linear-gradient(90deg, #ff0000 0%, #0000ff 100%);
}

#b {
  type: circle;
  /* radial is centered on the shape's bbox and reaches its farthest corner */
  fill: radial-gradient(#ffffff 0%, #000000 100%);
}
```

The usual CSS directions and positions work too: `to right`, `to top left`,
`circle at 30% 30%`, `at top`, and the radial sizes `closest-side`,
`closest-corner`, `farthest-side` and `farthest-corner` (the default).
Percentages and side keywords are relative to the bbox, while `px` positions are
in the shape's local space. An `ellipse` is drawn as a circle.

A `linear-gradient` may instead give explicit `from`/`to` endpoints, and a
`radial-gradient` an explicit center/`radius` and a `focal` highlight point
(Lottie's highlight offset), rather than the bbox-derived defaults.

`conic-gradient` sweeps its stops around a center (pie slices, sunbursts). It
takes an optional `from <angle>` start (0deg = up, clockwise, as CSS) and an
optional `at <x> <y>` center (defaults to the bbox center). Stop positions may be `%` or an angle in `deg` (fraction of the
turn):

```css
#pie {
  type: circle;
  fill: conic-gradient(from 0deg, #ff0000 0deg, #00ff00 120deg, #0000ff 240deg);
}
```

Each gradient has a `repeating-` variant (`repeating-linear-gradient`,
`repeating-radial-gradient`, `repeating-conic-gradient`) that tiles the stop
run across the whole extent (stripes, rings, checker sweeps):

```css
#stripes {
  type: rect;
  fill: repeating-linear-gradient(45deg, #222 0%, #222 10%, #eee 10%, #eee 20%);
}
```

A gradient `fill`/`stroke` is animatable in `@keyframes`: each stop's offset and
color are interpolated, along with the linear angle, the conic `from`/`at`, and
the radial radius/center/focal. The two endpoints must be *compatible*: same
gradient type, same stop count, the same `repeating` flag, and the same
explicit geometry (both or neither specify `from`/`to`, `at`/`focal`, a radius
or a corner, with positions in the same units),
so stops pair up index-for-index. Incompatible gradients step (hold the
departing value) instead of interpolating.

> Renderer note: conic gradients paint natively on the Canvas2D and Skia
> backends; the SVG backend has no conic primitive and degrades a conic to a
> flat fill of its middle stop.

```css
@keyframes recolor {
  0%   { fill: linear-gradient(45deg, #ff6b6b 0%, #4ecdc4 100%); }
  100% { fill: linear-gradient(45deg, #ffe66d 0%, #a855f7 100%); }
}
```

## Clipping

`clip-path` clips a node and all its descendants (most useful on a group).

```css
#masked {
  type: group;
  clip-path: circle(120px at 200px 150px);      /* circle(<r> at <x> <y>) */
  /* clip-path: inset(20px);                     inset(<t r b l> | <tb lr> | <t> <r> <b> <l>) */
  /* clip-path: path('M0 0 L200 0 L100 200 Z');  arbitrary SVG path */
}
```

`inset()` takes 1, 2, or 4 lengths (CSS shorthand: 1 → all sides, 2 →
top-bottom / left-right, 4 → top right bottom left).

Multiple `path()` values are unioned into one clip region (a point inside **any**
of them is kept). This maps Lottie's additive multi-mask:

```css
#masked {
  type: group;
  clip-path: path('M0 0 L60 0 L60 60 Z') path('M80 80 L140 80 L140 140 Z');
}
```

`clip-path` is animatable in `@keyframes`, but only the `path()` form morphs
(between any two paths, as `d` does); `circle()`/`inset()` clips
can't be tweened.

## Track Mattes

`mask` masks a node by another node's **alpha** or **luminance**. The matte
source is referenced by id (it can live anywhere in the scene) and is *not*
painted on its own, only sampled as the matte:

```css
#reveal {
  type: text;
  content: "POPKORN";
  mask: #wipe luminance;   /* alpha | alpha-invert | luminance | luminance-invert */
}

#wipe {                    /* an animated white bar sweeping across = a wipe */
  type: rect;
  x: 0px; y: 0px; width: 100px; height: 120px;
  fill: #ffffff;
  animation: sweep 2s ease-in-out infinite;
}
```

Inside a repeated element or a symbol, `#id` means that copy's own node when it has
one, else the node of that name elsewhere in the scene.

- `alpha` keeps the node where the source is opaque; `alpha-invert` where it's
  transparent.
- `luminance` keeps it where the source is bright; `luminance-invert` where it's dark.
- Given only an id, the mode defaults to `alpha`.

The source's own `opacity` (and its ancestors') scales the matte: a source at
`opacity: 0.5` lets half the content through where it's opaque.

### Several mask layers (`mask-composite`)

`mask` takes a comma-separated list of layers, **top layer first**, each with
its own mode. `mask-composite` (the CSS property and keywords) says how each
layer combines with the result of the layers listed after it; give one keyword
per layer, and a shorter list repeats to fit (the last layer's keyword is
unused, since nothing lies below it). The default is `add`.

```css
#content {
  type: group;
  mask: #card alpha, #hole alpha;     /* #card on top of #hole */
  mask-composite: subtract;           /* #card with #hole punched out */
}
```

With `S` the layer's coverage (after its mode, so an `-invert` layer is
already flipped) and `D` the combined coverage of the layers below it:

| `mask-composite` | Result |
|------------------|--------|
| `add` | union: `S + D − S·D` |
| `subtract` | `S` where `D` is absent: `S·(1 − D)` |
| `intersect` | `S·D` |
| `exclude` | `S` or `D` but not both (exact for hard-edged mattes) |

Like CSS, `subtract` removes the layers *below* from the layer on top. To cut a
matte out of everything listed before it (Lottie's subtract mask), list it with
an inverted mode and `intersect`: `mask: #cut alpha-invert, #base alpha;
mask-composite: intersect;`.

Compositing is done offscreen, so both subtrees line up exactly regardless of
their transforms. A `luminance` matte silently degrades to `alpha` if the
source canvas is tainted by a cross-origin image (pixel readback is blocked).

## Filters

`filter` applies CSS filter functions to a node and its subtree. The supported
functions are the standard CSS ones:

```css
#glow {
  type: circle;
  cx: 100px; cy: 100px; r: 40px;
  fill: #ffcc00;
  filter: blur(12px);
}

#card {
  type: group;
  /* Multiple functions compose left-to-right, CSS grammar; color is optional
     on drop-shadow (defaults to black). */
  filter: blur(2px) drop-shadow(4px 6px 8px rgba(0, 0, 0, 0.4));
}

#tinted {
  type: rect;
  /* Recolor a duplicated part with the color-adjust functions. */
  filter: brightness(1.2) saturate(0.5) hue-rotate(40deg);
}
```

- `blur(<length>)`: Gaussian blur; the radius is the `stdDeviation`.
- `drop-shadow(<dx> <dy> <blur>? <color>?)`: offset, blur radius, and color
  (color optional, defaults to black).
- `brightness()`, `contrast()`, `saturate()`, `grayscale()`, `sepia()`,
  `invert()`, `opacity()`: a single `<number>` or `<percent>` (`50%` == `0.5`;
  omitted defaults to `1`).
- `hue-rotate(<angle>)`: an angle in `deg` (omitted defaults to `0`).

`blur`/`drop-shadow` lengths are authored in the node's **local** space and
**scale with the node's transform**: a scaled-up element's blur scales too,
matching CSS; the color-adjust functions are scale-free. On a node with children
the subtree is composited offscreen and blitted back through the filter; a leaf
shape is filtered the same way. **The whole filter list is animatable** in
`@keyframes` (`filter: …`): when two keyframe endpoints share the same function
sequence each parameter interpolates (blur radius, drop-shadow offset/blur/color,
color-adjust amounts); a mismatched sequence holds (steps) instead. Renderers
without filter support (e.g. old Safari canvas, the React Native/Skia backend)
skip filters and draw unfiltered (warned once).

### box-shadow

`box-shadow` is CSS's own shorthand for a shape's drop shadow, and it composes
with `filter` rather than replacing it:

```css
#card {
  type: rect;
  x: 40px; y: 40px; width: 200px; height: 120px;
  rx: 12px;
  fill: #1a1a2e;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.4);
}

#well {
  type: circle;
  cx: 100px; cy: 100px; r: 40px;
  fill: #16213e;
  box-shadow: inset 0 2px 6px 2px rgba(0, 0, 0, 0.6);
}
```

The syntax is `<dx> <dy> <blur>? <spread>? <color>? inset?`, comma-separated
for multiple shadows. `dx`/`dy` are required; `blur` and `spread` default to
`0`, `color` to black. As in CSS, `blur` is twice the number the same softness
takes in `filter: drop-shadow()`. Unlike `filter: drop-shadow()`, `box-shadow` has a
`spread` that grows or shrinks the shadow's silhouette independent of blur,
and an `inset` keyword that casts the shadow inward from the shape's own
outline instead of outward behind it. `spread` interpolates smoothly in
`@keyframes`; `inset` is discrete, it holds the departing keyframe's value
rather than crossing gradually from an outer to an inset shadow.

## Images

`type: image` draws a bitmap from a URL or `data:` URI into an x/y/width/height
box. Omit width/height to use the image's natural size once it loads. The source
is `content: url('…')`. Scenes published to the gallery may only use `data:` URIs.

```css
#logo {
  type: image;
  content: url('data:image/png;base64,iVBORw0…');   /* or 'https://…/logo.png' */
  x: 0px; y: 0px; width: 120px; height: 120px;
}
```

Images load asynchronously; the node is transparent until the bitmap decodes,
then the running loop paints it in. A decode failure logs a warning and the node
renders nothing.

### Source cropping & sprite sheets

`object-view-box: xywh(<x> <y> <w> <h>)` crops the source to a sub-rect (in image
pixels) before it's scaled into the box (the CSS property for cropping a
replaced element). The four numbers are the frame's top-left and size on the
sheet, so paging a sprite sheet is just moving `x`:

```css
@keyframes walk {
  from { object-view-box: xywh(0 0 64px 64px); }
  to   { object-view-box: xywh(512px 0 64px 64px); }   /* 8 frames × 64px */
}

#hero {
  type: image;
  content: url('sheet.png');
  width: 64px; height: 64px;                    /* dest box */
  animation: walk 800ms steps(8) infinite;       /* one frame per step */
}
```

`object-view-box: none` (the default) draws the whole bitmap. The crop is
**animatable** (each `xywh` component interpolates, so `steps(N)` pages discrete
frames) and **bindable**, so a host can drive the frame with `var()`/`input()`:

```css
#hero { object-view-box: xywh(calc(var(--frame) * 64px) 0 64px 64px); }
```

then `player.setVariable('--frame', 3)` shows column 3. A zero/negative crop size
draws nothing; an out-of-bounds crop draws only the overlapping region. Only the
`xywh()` form is supported (its offsets map straight onto frames); `inset()` is
not.

## Particles (experimental)

`type: particles` draws thousands of dots ("grains") from one node. You write one
formula per property and every grain works it out for itself. The property names
may still change.

```css
#embers {
  type: particles;
  count: 12000;
  mix-blend-mode: plus-lighter;                  /* overlapping grains add up to a glow */

  --offset: random(per-element, 0, 1);           /* one roll per grain */
  --life: calc(mod(input(time) / 3000 + var(--offset), 1));  /* 0 → 1, on repeat */

  x: calc(400px + random(per-element, -200px, 200px));
  y: calc(340px - var(--life) * 300px);
  size: random(per-element, 1px, 4px);
  grain-opacity: calc(1 - var(--life));
  fill: linear-gradient(90deg, #ffe9a8, #ff7a1a, #5a1000);
  fill-position: var(--life);                    /* where on the gradient this grain is */
}
```

| Property | Per grain | Default |
| --- | --- | --- |
| `count` | no: how many grains | 0 |
| `x`, `y` | center of the grain | 0 |
| `size` | diameter | 1 |
| `grain-opacity` | 0 to 1, or a percentage | 1 |
| `fill-position` | 0 to 1, or a percentage, along a gradient `fill` | 0 |
| `emit-from` | no: `#id` of a node to break into grains | none |

- Inside these formulas `sibling-index()` is the grain's number (from 1),
  `sibling-count()` is `count`, and `random(per-element, …)` rolls once per grain
  and keeps that value. A `random()` without `per-element` is one roll for the
  whole field.
- `input(time)` is the node's own clock in milliseconds. A grain's place depends
  only on the time, so seeking and looping are exact, and there is no simulation:
  grains can't collide or remember where they were. Without `input(time)` (or
  another input) in a formula, the grains stand still.
- `fill` is a color, or a gradient that `fill-position` reads from start to end;
  the gradient's angle and shape don't matter. `opacity`, `transform`, `mask`,
  `filter`, `clip-path` and `@keyframes` on the node apply to the field as a
  whole. The grain properties themselves can't go in `@keyframes`.
- `emit-from: #id` spreads the grains over that node's opaque pixels and stops
  drawing the node itself. The node is read once, at rest: its own animation,
  visibility window and `opacity` don't change the grains. Each grain gets its
  spot as `var(--source-x)` and `var(--source-y)`. Leave out `fill` and each
  grain keeps the color of the pixel it came from.
- `:root` variables in a formula are read when the scene loads, so `setVariable`
  doesn't change them. `input(pointer.x)` and other inputs are live.

```css
#word { type: text; content: "POPKORN"; x: 400px; y: 210px; text-anchor: middle; font-size: 120px; fill: #ffc14d; }
#dust {
  type: particles;
  count: 40000;
  emit-from: #word;
  --t: calc(clamp(0, input(time) / 2000 - var(--source-x) / 800px, 1));
  x: calc(var(--source-x) + var(--t) * random(per-element, 20px, 160px));
  y: calc(var(--source-y) - var(--t) * random(per-element, 0px, 120px));
  size: 1.5px;
  grain-opacity: calc(1 - var(--t));
}
```

**How many grains?** That is your call; nothing lowers `count` for you. The
ceiling is 2,000,000 for the whole scene, `repeat:` copies included. In a browser the graphics card does
the work where it can, and the CPU takes over where it can't. React Native works out every grain in
JavaScript, so use far fewer there. MP4 and GIF exports contain every grain. A
Lottie file gets each grain as its own shape, at most 1,000 per field, so a dense
field comes out thin; see [Exporting to Lottie](exporting-to-lottie.md).

## Trim Paths

Trim paths reveal only part of a node's **stroke** (the fill is always drawn in
full). This is the effect behind Lottie-style progressive line drawing. Valid on any
strokeable node (`path`, `circle`, `ellipse`, `rect`, `star`, `polygon`). The trims are percentages
of the outline length and are animatable.

```css
@keyframes draw {
  0% { trim-end: 0%; }
  100% { trim-end: 100%; }
}

#signature {
  type: path;
  d: 'M100 300 C200 120 300 480 400 300';
  fill: none;
  stroke: #4ecdc4;
  stroke-width: 8px;
  stroke-linecap: round;          /* butt | round | square */
  animation: draw 2s ease-in-out infinite;
}
```

- `trim-start` (default `0%`) and `trim-end` (default `100%`) select the visible
  window of the outline.
- `trim-offset` (default `0%`) rotates the start point around the outline;
  animate it for a "marching" dash on a closed shape (circle/ellipse/rect).
- `trim-mode` (default `simultaneous`) decides how a path with several
  subpaths is trimmed. `simultaneous` trims each subpath on its own, so every
  piece draws in at once. `sequential` treats the subpaths as one long outline
  in document order, so they draw in one after another. Shapes with a single
  outline look the same either way. Matches Lottie's "Trim Multiple Shapes".
- `stroke-linecap` sets the stroke's end caps: `butt` (default), `round`, or `square`.

```css
#three-lines {
  type: path;
  d: 'M0 0 h40 M0 20 h40 M0 40 h40';
  stroke: #4ecdc4;
  trim-end: 50%;
  trim-mode: sequential;   /* the first line, then half of the second */
}
```

`trim-start >= trim-end` hides the stroke entirely. The trim properties accept a
bare number as a `0..1` fraction as well as a percentage; values clamp to range.

## Stroke Dashes

`stroke-dasharray` sets a repeating dash/gap pattern (in local units, like SVG);
`stroke-dashoffset` shifts the pattern along the stroke and is animatable.

```css
#dashed {
  type: polygon;
  sides: 3;
  outer-radius: 70px;
  cx: 400px;
  cy: 300px;
  fill: none;
  stroke: #f472b6;
  stroke-width: 5px;
  stroke-dasharray: 16px 10px;   /* one or more lengths: dash gap dash gap … */
  stroke-dashoffset: 0px;        /* animate for a marching-ants effect */
}
```

Trim paths and dashes compose the way Lottie does: the trim cuts the stroke
first, then the dash runs along what's left. The pattern starts at the visible
start of the trim, so it travels with the window as `trim-start` or
`trim-offset` animate. On a closed shape a window that crosses the outline's
start point keeps one continuous dash pattern through it. This works
identically on all three backends.

Other stroke properties:

- `stroke-linejoin`: corner join: `miter` (default), `round`, or `bevel`.
- `stroke-miterlimit`: miter cap ratio, default `4` (SVG/Lottie, not Canvas's
  10); only affects miter joins.
- `paint-order: stroke`: draw the stroke *behind* the fill (so only its outer
  edge shows). Default `normal` is fill first, stroke on top.

## Fill Rule

`fill-rule` chooses the winding rule for `path`, `star` and `polygon` fills (and
their hit-testing and clipping): `nonzero` (default) or `evenodd`. With
`evenodd`, an inner subpath punches a hole out of an outer one.

```css
#donut {
  type: path;
  d: 'M0 0 H100 V100 H0 Z M35 35 H65 V65 H35 Z';
  fill: #4ecdc4;
  fill-rule: evenodd;   /* inner square becomes a hole */
}
```

The Lottie importer leans on this to turn merged shapes into a single `nonzero`
path with one subpath per shape, a union of fills. Fills union exactly; a
**stroke** on a merged path shows interior seams (subpath outlines aren't
booleaned away). Subtract/intersect/exclude merge modes don't convert (see
[Importing Lottie and SVG](importing.md)).

## Animations

```css
@keyframes bounce {
  0% { transform: translateY(0); }
  50% { transform: translateY(-50px); }
  100% { transform: translateY(0); }
}

@keyframes colorCycle {
  0% { fill: #e94560; }
  50% { fill: #4ecdc4; }
  100% { fill: #e94560; }
}

#ball {
  type: circle;
  animation: bounce 1s ease-in-out infinite;
}
```

Animation shorthand: `name duration timing-function iteration-count direction fill-mode delay`
(tokens are matched by type, so order is flexible; of two time values the first
is duration and the second is delay). Duration defaults to `1s`. A **bare
number** in the shorthand is read as iteration-count only when it's a positive
integer below 100; for any other count use the `animation-iteration-count`
longhand. Multiple animations can be comma-separated in one declaration
(`animation: spin 2s linear infinite, fade 1s ease`).

```css
#shape {
  animation: spin 2s linear infinite;
  animation: pulse 1s ease-in-out infinite alternate;
  animation: fadeIn 0.5s ease-out 1 normal 0.2s;
}
```

`animation-direction` is `normal` (default), `reverse`, `alternate`, or
`alternate-reverse`.

**Fill mode.** `animation-fill-mode` is `none`, `forwards`, `backwards`, or
`both`, and it **defaults to `forwards`** (unlike CSS's `none`) so a finished
animation holds its final frame rather than snapping back to base.
`backwards`/`both` also hold the first keyframe during the start `delay`.

**Composition.** `animation-composition` is `replace` (default), `add`, or
`accumulate`. With `add`/`accumulate`, numeric channels are *added* onto what
base + bindings + earlier animations already wrote this frame (an omitted
property contributes 0, not the base value); color/gradient/path channels always
replace. It is a longhand only: the `animation` shorthand resets it to
`replace`.

Timing functions: `linear`, `ease`, `ease-in`, `ease-out`, `ease-in-out`,
`cubic-bezier(x1, y1, x2, y2)`, `steps(n, <position>)`, `linear(<stops>)`,
`step-start`, and `step-end` (a step/hold that keeps the departing keyframe's
value until the next keyframe, then jumps). `steps()` positions are
`jump-start`/`start`, `jump-end`/`end` (default), `jump-none`, and `jump-both`.
`linear()` (CSS Easing L2) is *not* clamped, so control points above 1 give
spring/overshoot curves.
Any of these works as the shorthand default easing or per-keyframe via
`animation-timing-function`:

```css
@keyframes blink {
  0%   { opacity: 1; animation-timing-function: step-end; }
  50%  { opacity: 0; animation-timing-function: step-end; }
  100% { opacity: 1; }
}
```

Keyframe intervals are half-open, `[from, to)`: at a keyframe's exact time that
keyframe's value applies, so a `step-end` hold switches on the very frame of the
next keyframe, not one later. Two keyframes at the same offset resolve to the
later one. `time-remap` stops follow the same rule.

Keyframe blocks need not be authored in ascending order (they're sorted). Each
property animates off the keyframes that declare it, so a property omitted from
an intermediate keyframe interpolates straight across it, per CSS. If a
property's earliest keyframe isn't at 0% or its latest isn't at 100%, the
missing edge is synthesized from the element's base value, per CSS. The
implicit keyframe uses the animation's default timing function (an explicit
edge keyframe's own easing still wins when one is authored).

A path's `d` is animatable (**path morphing**), between any two paths. Paths
with the same command sequence (same letters in the same order, same counts)
interpolate their numbers pairwise, exactly as written; arc (`A`) boolean flags
step to the departing value. Other pairs are matched when the scene loads:
curves are split until both have the same number of points, start points and
directions are lined up, and a subpath with no partner grows from, or shrinks
to, its centre. Write matching sequences yourself when you need to control which
point goes where. A path that draws nothing, or one with thousands of points,
steps (holds the departing path) instead.
Trim, fill-rule and hit-testing all keep working on the morphing path.

```css
@keyframes blob {
  0%   { d: 'M 400 150 C 483 150 550 217 550 300 C 550 383 483 450 400 450 Z'; }
  100% { d: 'M 400 130 C 520 180 580 240 560 320 C 540 400 460 470 380 460 Z'; }
}
```

A **negative delay** starts an animation as if it had already been running for
that long (the first `|delay|` of the timeline is skipped, iteration counting
included). Use it to stagger copies of the same animation:

```css
#a { animation: drift 3s linear infinite; }
#b { animation: drift 3s linear infinite -1s; }   /* one second ahead of #a */
```

## Motion Paths

Move a node along an arbitrary curve with the CSS Motion Path idiom. `offset-path`
is an SVG path in the node's parent space (the space `x`/`y` are in); `offset-distance` is the position along
it by arc length (`0%`–`100%`, animatable); `offset-rotate` orients the node.

```css
@keyframes fly {
  0%   { offset-distance: 0%; }
  100% { offset-distance: 100%; }
}

#plane {
  type: path;
  d: "M -8 -6 L 8 0 L -8 6 L -4 0 Z";
  fill: #ffe66d;
  offset-path: path("M 100 400 C 250 100, 550 100, 700 400");
  offset-rotate: auto;              /* face along the path tangent */
  animation: fly 4s ease-in-out infinite;
}
```

- `offset-path: path("<svg d>")`: the motion path (static).
- `offset-distance: <pct>`: arc-length position, `0%` by default; animate it to
  travel the path. With a path set, even `0%` places the node at the path's
  first point (the path point is added to the node's own `transform`), so a
  path that doesn't start at the origin moves the node there; with no path
  nothing moves.
- `offset-rotate: auto | <angle>deg | auto <angle>deg`: `auto` follows the
  tangent, an angle is a fixed orientation, `auto <angle>` is tangent plus a
  fixed offset. Default `auto`.

The offset is applied outside the node's own `transform` (CSS order): the path
point and `offset-rotate` place the node's local frame, then `transform`
(including its `translate()`) acts inside it. So `transform: translate(-20px,
-10px)` with `offset-rotate: auto` keeps local point (20, 10) on the path and
spins around it. The individual `translate:` property writes the same channel
as `transform:`, so it also acts inside the offset (CSS applies it outside).

## Time Scoping

`time-offset` and `time-scale` retime a node **and its whole subtree**: the
node's own animations plus every descendant's. They rewrite the local timeline
to `(t - time-offset) * time-scale`, so all timing downstream (delays,
iterations, fill modes, motion-path distance) just follows along.

```css
#slow-mo {
  type: group;
  time-scale: 0.5;        /* this subtree runs at half speed */
  time-offset: 2s;        /* ...and starts 2s later on the parent timeline */
  > #a { type: circle; r: 10px; animation: pulse 1s ease-in-out infinite; }
}
```

- `time-offset: <time>`: delay the subtree's timeline (`s` / `ms`), default `0`.
- `time-scale: <number>`: playback rate; `0.5` is half speed, `2` is double.
  Must be `> 0` (invalid values warn and fall back to `1`), default `1`.

Both are static (not animatable). Nested scopes compose, each applying to the
local time it inherits. This is how imported compositions (Lottie precomps,
with per-instance start time and stretch) keep independent clocks.

`time-remap` maps inherited time through an explicit curve instead of a linear
offset/scale. This is how imported After Effects time remapping plays.
It's a comma list of stops, each `<input-time> <output-time> [easing]` (times in
`s`/`ms`, easing governs the segment to the next stop); outside the input domain
the endpoints hold. When present it **replaces** `time-offset`/`time-scale`.

```css
#clip {
  type: group;
  time-remap: 0s 0s, 1s 2s ease-out, 2s 0s;   /* play forward then rewind */
}
```

Unlike `time-offset`/`time-scale`, `time-remap` is **animatable**. Given a
single time value in `@keyframes` or a `:state()`, it becomes a scalar the
animation drives, scrubbing the subtree to that instant of its local timeline.
This is how a `@machine` plays, loops, or reverses a segment of a subtree's
master timeline (e.g. stepping between levels):

```css
@keyframes seg { from { time-remap: 1.017s; } to { time-remap: 1.483s; } }
```

## Layering & Visibility

By default siblings paint in document order (first child behind, last in front).
`z-index` overrides that: siblings paint in **ascending** z-index, with document
order breaking ties, and hit-testing uses the same order. Negative values are
valid, and their main use is painting a nested child *behind* its parent's
other children. Groups have no geometry of their own, so parent-vs-child
layering reduces to sibling ordering. An integer, default `0`. It is bindable
(`z-index: var(--depth)`, calc) and animatable in `@keyframes`, re-evaluated per
frame; driving one via a host `setVariable()` re-sorts the siblings live (a
depth-sorted sprite field). CSS animates z-index as an `<integer>`, so a sampled
value is rounded.

`display: none` removes a node **and its subtree** from both the render walk and
hit-testing, exactly like being outside a visibility window (nothing to paint,
nothing to hover). Any other value (`block`, …) is visible; default is visible.
It is bindable and animatable through the numeric vocabulary: `display:
var(--alive)` (or a calc/`input()` expression) resolves per frame with `0` →
`none` and any non-zero → visible, so a host toggles a pooled entity in and out
each frame without an opacity hack. (This mirrors CSS's `display: if(style(…))`
capability through Popkorn's bindings; there is no `if()` syntax.)
Because display is discrete in CSS, a `@keyframes` value is a threshold, not a
tween: only an exact `0` hides.

`visible-from` / `visible-until` window a node (and its subtree) to a time range
(`s` / `ms`), evaluated against the time the node *inherits*, that is, the
containing (parent) scope's timeline, before the node's own `time-offset` /
`time-scale` apply. Visibility therefore lives in the parent comp's clock, matching
Lottie layer `ip`/`op`. Outside `[from, until)` the node is
skipped by both the render walk and hit-testing: nothing to paint, nothing to
hover. This is how imported layers with a shorter life than the composition
(sticker exports that swap a layer in per time slice) appear and disappear
without an opacity hack. Static; defaults are "always visible".

```css
#torso {
  type: group;
  > #chest { type: path; d: '...'; }
  > #back-arm { type: path; d: '...'; z-index: -1; }   /* behind the chest */
  > #spark  { type: circle; r: 4px; visible-from: 2s; visible-until: 4s; }
}
```

`mix-blend-mode` composites a node against whatever is already painted behind
it, with the full CSS keyword set: `normal`, `multiply`, `screen`, `overlay`,
`darken`, `lighten`, `color-dodge`, `color-burn`, `hard-light`, `soft-light`,
`difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity`, and
`plus-lighter`.
Every keyword maps across all three backends (Canvas2D `globalCompositeOperation`,
SVG's own `mix-blend-mode`, Skia `BlendMode`), so nothing is dropped. `plus-lighter`
adds the colors (Canvas2D `lighter`, Skia `Plus`), the CSS spelling of an
additive blend. As in CSS, the node blends as one unit: when its subtree has
more than one paint (each fill, stroke, box-shadow, image, and multi-line text
counts), or its only paint belongs to a descendant, it is composited on its own
first and the result blends once with what's behind it. Default `normal`.

`opacity` between 0 and 1 works the same way: a node whose subtree has more than
one paint is composited together, then faded as one, so overlapping children and
a fill under its own stroke don't show through each other. A subtree that paints
once (a single filled shape) skips the offscreen pass, since fading one paint
gives the same pixels.

```css
#badge {
  type: group;
  opacity: 0.5;                /* the circle and ring fade as one shape */
  mix-blend-mode: plus-lighter;
  > #disc { type: circle; r: 40px; fill: #ff6b35; }
  > #ring { type: circle; r: 52px; fill: none; stroke: #ffffff; stroke-width: 6px; }
}
```

## Variables & Interactivity

```css
:root {
  --primary: #e94560;
  --cursor-x: input(cursor.x);
  --cursor-y: input(cursor.y);
}

#follower {
  type: circle;
  cx: var(--cursor-x);
  cy: var(--cursor-y);
  r: 20px;
  fill: var(--primary);
}
```

Available inputs (mouse on the web; touch on React Native):
- `cursor.x`, `cursor.y` - Pointer position in **scene coordinates** (mapped back
  through the inverse viewport, so bindings stay correct under any fit/DPR)
- `cursor.isDown` - Pointer/press state (1 or 0)
- `scroll.x`, `scroll.y` - Scroll position (`window.scrollX`/`scrollY`)
- `time` - Timeline time in milliseconds (follows play, pause and seek, so scrubbing and exports sample it)

Notes on bindings:

- Live `var()` bindings drive numeric properties and solid `fill`/`stroke`
  colors (so `setVariable` can recolor a shape). Gradient and path (`d`,
  `clip-path`) bindings resolve once statically, and so do a
  color's channels (`rgb(var(--r), ...)`).
- An unknown `var(--x)` or `input()` path resolves to `0` (no error). Custom
  properties can reference other custom properties (resolved recursively).
- The CSS `var(--x, fallback)` two-argument form is parsed: the fallback is used
  when `--x` is undefined, and a nested `var()`/`input()` fallback works. A
  comma-separated fallback *list* (`var(--x, a, b)`) is not supported; give a
  single fallback value.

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

## States, Transitions & Hit-Testing

Nodes respond to pointer state with `&:hover` / `&:active` blocks inside the
rule body (also valid in an `@define`). A state block restyles the node while
it's in that state, and may contain `> #child { … }` rules that restyle a direct
descendant while the *parent* is in the state. State blocks can't nest further
states.

```css
#button {
  type: rect;
  x: 0; y: 0; width: 160px; height: 48px; rx: 8px;
  fill: #4ecdc4;
  transition: fill 0.2s ease-out;   /* tween into/out of the state */

  &:hover { fill: #60a5fa; }
  &:active {
    fill: #a855f7;
    > #label { fill: #ffffff; }      /* restyle a child while pressed */
  }
}
```

- A state block can override any animatable property as an instant snap:
  `fill`, `stroke`, `stroke-width`, `opacity`, and
  `transform` (with the individual `translate`/`rotate`/`scale`) are the common
  ones, but geometry and other animatable properties work too. Text strings
  (`content`, `font-family`, `font-weight`, `text-anchor`/`text-align`) can be
  overridden too; they always snap. Only the properties listed under
  `transition` below actually *tween* in and out.
- The parser accepts any `&:<ident>`, but only `hover` and `active` are driven;
  other state names parse but never activate.

**Transitions** tween a node between values when it changes state. Shorthand:
`transition: <property> <duration> [easing] [delay]`, where `<property>` is one
of `all` (default), `fill`, `stroke`, `stroke-width`, `opacity`, `transform`. A
zero-duration transition is an instant change. A transition declared *inside* a
state block overrides the node-level transition when entering that state
(asymmetric enter/exit timing).

**Hit-testing** decides what a pointer hits (for `&:hover`/`&:active`):

- Testing uses the **fill region** (`fill-rule` respected), so a `fill: none`
  stroke-only shape is still hittable across the area it encloses. Text and
  image nodes hit-test as their bounding box.
- Hits bubble like the DOM: an interactive group is hit whenever any descendant
  contains the point; the nearest interactive ancestor-or-self is credited, so a
  directly-interactive child still wins inside its own geometry.
- Groups have no geometry of their own: a group only becomes a target via a
  bubbled descendant hit. A node's `clip-path` also clips hit-testing, and mask
  sources aren't hittable.
- `pointer-events: none` removes a node **and its whole subtree** from
  hit-testing; unlike CSS, a descendant can't opt back in.
- `cursor: pointer` marks a node interactive (so it is hit-tested and credited by
  clicks) and switches the canvas cursor to a pointer while the node is hovered.
  Static keyword; not animatable.

**Clicks** fire a `popkorn:click` DOM event with no opt-in whenever a press and
release land on the same shape, even for a scene with no `@machine` or
`:hover`. `detail` is `{ id, path, x, y }`: `id` is the hit node's id (the
nearest `cursor: pointer` / interactive ancestor when one exists, else the
topmost shape), `path` is the ancestor ids from the root to that node, and
`x`/`y` are the click point in scene coordinates. Clicks hit-test every shape;
hover only considers interactive nodes.

## State Machines

`&:hover`/`&:active` restyle a node while a pointer is on it; a `@machine` adds
named states that **outlive the pointer** and can start animations: toggles,
"intro once then loop", tap-driven reactions, app-state-driven styling. Multiple
`@machine` blocks run concurrently and independently.

A scene with a `@machine` has **no duration**: it never ends or loops as a clip
(the player's `loop` attribute is inert, the clock runs forward monotonically),
because machine state lives off the timeline. Per-state animations either loop
(`infinite`) or run once and hold their final frame while the state stays active,
so a `:state()` animation defaults to `animation-fill-mode: both` (hold the
start frame before its delay, the end frame after completion) instead of the
node-level `forwards`; write an explicit fill mode to override.

```css
@machine cat {
  initial: idle;                            /* required starting state */

  state idle {
    to: excited on click(#hitbox);
    to: hyper when style(--energy > 80);
  }
  state excited {
    to: idle on complete;                   /* this state's animations finished */
  }
  state hyper {
    to: idle when style(--energy <= 80);
    emit: overheat;                         /* event out to host, fired on entry */
  }
  state * {                                 /* any-state: checked before current */
    to: idle on event(reset);
  }
}
```

**Transitions:** one or more `to:` per state:

```
to: <state> [on <trigger>] [when <guard> [and <guard>]*];
```

Declaration order is priority: the first `to:` whose trigger and guards all pass
fires. `on` and `when` may combine (event AND condition); guards chain with `and`
only.

**Triggers (`on …`):**

| Trigger | Meaning |
|---|---|
| `click(#id)` `pointerdown(#id)` `pointerup(#id)` `hoverstart(#id)` `hoverend(#id)` | pointer event on a named node, resolved by the same hit-testing as `:hover` |
| `click(:root)` etc. | same events on the whole scene (tap anywhere) |
| `complete` | the current state's animations finished (non-infinite) |
| `event(name)` | a named external event fired by the host (see host API) |

Pointer and `complete` triggers need zero host code. `event()` is the escape
hatch for signals the player can't see itself (app logic, sensors).

**Guards (`when …`):** container-style-query syntax with range comparisons, over
custom properties and `input()` paths:

```css
when style(--energy > 80)
when style(--mood: happy)              /* equality, CSS style() form */
when style(input(cursor.x) < 400)
when style(state-time > 2s)            /* time in current state → timeouts */
```

`state-time` is a reserved per-machine input measuring time in the current state.

`mix <duration> [<easing>]` on a `to:` tweens the state change as a cross-fade:
each animatable property interpolates over the duration, while
incompatible gradient/path channels step at the eased midpoint. Interrupting a
mix drops the old outgoing side. Environment `media.*` inputs
(`media.prefers-reduced-motion`, `media.hover`, `media.width`, `media.height`)
work in guards and anywhere `input()` is read.

**State styling: `:state()`.** While machine `M` is in state `S`, `#node:state(S)`
matches (namespace as `:state(M.S)` when two machines share a state name). These
are full rules, including `animation:`, which **(re)starts from the
state's entry time on entry**. They may also carry `> #child { … }` rules that restyle
a direct descendant. `:hover`/`:active` keep working and still apply last.

```css
#cat:state(idle)    { animation: breathe 2s ease-in-out infinite; }
#cat:state(excited) { animation: jump 600ms ease-out; }   /* restarts on entry */
#cat:state(hyper)   { animation: vibrate 100ms infinite; fill: #f44;
                      > #eyes { fill: #fff; } }
```

**Trigger variables.** A custom property initialized to the keyword `trigger` is a
momentary event input that auto-resets after one evaluation:

```css
:root {
  --energy: 0;         /* number  */
  --pressed: false;    /* boolean */
  --tap: trigger;      /* momentary; fire() then it clears */
}
```

**Host API** on `<popkorn-player>`:

```js
player.setVariable('--energy', 80);   // number/boolean author-declared vars
player.getVariable('--energy');
player.fire('--tap');                 // pulse a trigger variable
player.fire('reset');                 // deliver an `on event(reset)` trigger
```

The player dispatches two `CustomEvent`s (all player events are namespaced under
`popkorn:`): `popkorn:statechange` on every transition (`detail: {machine, from,
to}`) and `popkorn:machine-event` when a state's `emit:` fires (`detail:
{machine, name}`).

```js
player.addEventListener('popkorn:statechange', (e) => console.log(e.detail.from, '→', e.detail.to));
player.addEventListener('popkorn:machine-event', (e) => console.log(e.detail.name));
```

## Scrubbing (`animation-timeline`)

`animation-timeline` scrubs an animation to a 0..1 value source instead of playing
it on the clock. It accepts the same `var()`/`input()` vocabulary used everywhere
else:

```css
#progress-bar {
  animation: fill-up 1s linear;
  animation-timeline: var(--progress);          /* host-fed 0..1 */
}
#hero {
  animation: reveal 1s ease-out;
  animation-timeline: input(scroll.progress);   /* page scroll, normalized 0..1 */
}
```

`scroll.progress` is a built-in input: scroll position normalized to 0..1 by the
scrollable range (the raw offset stays available as `scroll.y`).

## Importing SVG and Lottie

`@popkorn/converters` turns SVG artwork and Lottie animations into Popkorn
scenes, from the `popkorn-convert` CLI or the playground's **Import** button.
[Importing Lottie and SVG](importing.md) covers what maps, what is skipped, and
the warnings a skipped feature produces.

## Diagnostics

`parse(source)` returns the AST with a `diagnostics: Diagnostic[]` field, and
`validate(source)` returns just that array: position-tracked warnings/hints for
authoring mistakes (parsing always continues, so the array is advisory). A
`Diagnostic` is `{ code, severity: "error" | "warning" | "info", message, hint?,
start, end }` where `start`/`end` are character offsets into the source;
`offsetToLineCol(source, offset)` maps an offset to a 1-based line/column.

The codes: `unknown-property` (with a "did you mean" against the known
property list), `unsupported-property`/`unsupported-value` (box-model and other
rejected CSS aliases), `unknown-color` (a bare keyword in a `fill`/`stroke` slot
that names no color, suggested against the named-color subset),
`unknown-keyframes`/`unknown-define`/`unknown-id` (an `animation`, `use:`, or
`mask:`/`clip-path`/pointer reference to something never declared),
`undefined-var` (info: a `var(--x)` never declared in the sheet, may be host-
provided; add a fallback to silence), `unterminated-string` (a string with no
closing quote before a newline/EOF), `unit-has-no-effect` (a font-relative unit
like `em`/`rem` on a length, since Popkorn lengths are scene units with no font
context), `unknown-function`/`invalid-function`/`invalid-call` (a `--name()` call
to no `@function`, one without `result:`, or a call with the wrong arguments or
that reaches itself), and `invalid-random` (a malformed `random()` call: an unrecognized
keyword argument, a `by <step>` clause missing its keyword, mismatched units
between `min`/`max`/`step`, or a `min` greater than `max`).
