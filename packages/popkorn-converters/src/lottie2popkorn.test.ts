import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePath, parse } from "@popkorn/parser";
import {
  AnimationScheduler,
  buildSceneGraph,
  computeLocalMatrix,
  computeSceneDuration,
  type Renderer,
  RenderLoop,
  type SceneNode,
} from "@popkorn/player";
import { childrenInPaintOrder } from "../../popkorn-player/src/scene/node.js";
import { Converter, convertLottie, validate } from "./lottie2popkorn.js";

/** `css` with every path string spelled out as absolute, spaced commands. */
const absPaths = (css: string): string =>
  css.replace(/(['"])(m[^'"]*)\1/gi, (all, q, d) => {
    const segs = decodePath(d);
    return segs
      ? q + segs.map((s) => [s.cmd, ...s.args].join(" ")).join(" ") + q
      : all;
  });

const IDENTITY_TR = {
  ty: "tr",
  p: { a: 0, k: [0, 0] },
  a: { a: 0, k: [0, 0] },
  s: { a: 0, k: [100, 100] },
  r: { a: 0, k: 0 },
  o: { a: 0, k: 100 },
};

/** An `rc` whose size animates between two frames with a per-segment bezier. */
function animRect(pos: number[], t0: number, t1: number, ease: number[]) {
  return {
    ty: "rc",
    p: { a: 0, k: pos },
    s: {
      a: 1,
      k: [
        {
          t: t0,
          s: [10, 10],
          o: { x: [ease[0]], y: [ease[1]] },
          i: { x: [ease[2]], y: [ease[3]] },
        },
        { t: t1, s: [20, 20] },
      ],
    },
  };
}

/** A layer whose grouped rects share one group-level stroke (hoisted union stroke). */
function hoistedStrokeComp(st: any) {
  return {
    v: "5",
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "g",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          r: { a: 0, k: 0 },
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
        },
        shapes: [
          {
            ty: "gr",
            it: [animRect([0, 0], 0, 10, [0.1, 0, 0.9, 1]), { ...IDENTITY_TR }],
          },
          {
            ty: "gr",
            it: [animRect([5, 5], 5, 15, [0.3, 0, 0.7, 1]), { ...IDENTITY_TR }],
          },
          st,
        ],
      },
    ],
  };
}

/** Duration of the first `animation:` shorthand in the CSS, in seconds. */
function firstAnimDuration(css: string): number {
  const m = css.match(/animation:\s*[\w-]+\s+([\d.]+)s/);
  if (!m) throw new Error("no animation in output");
  return +m[1];
}
/** Delay (5th token) of the first `animation:` shorthand, in seconds (0 if omitted). */
function firstAnimDelay(css: string): number {
  const m = css.match(
    /animation:\s*[\w-]+\s+[\d.]+s\s+\w+(?:\s+([\d.-]+)s)? both/,
  );
  if (!m) throw new Error("no animation in output");
  return m[1] ? +m[1] : 0;
}

/** Minimal one-shape comp: a spinner with rotation keyframes at the listed frames. */
function comp(op: number, kfTimes: number[], st = 0, ip = 0) {
  return {
    v: "5",
    fr: 30,
    ip,
    op,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "spinner",
        ind: 1,
        ip,
        op,
        st,
        ks: {
          r: {
            a: 1,
            k: kfTimes.map((t, i) => ({ t, s: [(i + 1) * 30], h: 0 })),
          },
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
        },
        shapes: [
          { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
          { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
        ],
      },
    ],
  };
}

test("keyframes past comp op are clamped to the comp playback window", () => {
  // op = 30 frames @ 30fps = 1s, but keyframes run out to frame 120 (4s) — as AE
  // exports often leave keyframes past the work area. lottie-web renders only
  // 0..op, so the emitted animation must be ~1s, not ~4s.
  const css = new Converter().convert(comp(30, [0, 30, 60, 90, 120]));
  expect(firstAnimDuration(css)).toBeCloseTo(1, 2);
});

test("layer start-time (st) does NOT offset a layer's own keyframes", () => {
  // A layer's transform keyframe times are stored in comp-global frames, and
  // lottie-web samples them at the comp frame directly (verified: a keyframe at
  // stored time t renders at comp frame t, NOT t+st). So keyframes at t=60..120
  // play at comp frames 60..120 regardless of st — delay is (60-0)/30 = 2s, with
  // no st term. (st matters only as a precomp instance's subtree time-offset.)
  const css = new Converter().convert(
    comp(180, [60, 120], /*st*/ 60, /*ip*/ 0),
  );
  expect(firstAnimDelay(css)).toBeCloseTo(2, 2);
});

test("a layer whose keyframes are (mostly) past op holds its first keyframe (no anim)", () => {
  // Keyframes at comp frames 60,120 with op=60: only t=60 sits at the window
  // edge and t=120 is past it, so the clamp collapses the track to a single
  // in-window sample — a static first-keyframe pose, no animation.
  const css = new Converter().convert(comp(60, [60, 120], /*st*/ 0, /*ip*/ 0));
  expect(css).not.toContain("animation:");
});

/** Split position whose x and y animate on different grids with different easing. */
function splitPosComp() {
  const ease = (ox: number, ix: number) => ({
    o: { x: ox, y: 0 },
    i: { x: ix, y: 1 },
  });
  return {
    v: "5",
    fr: 30,
    ip: 0,
    op: 120,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "mover",
        ind: 1,
        ip: 0,
        op: 120,
        st: 0,
        ks: {
          p: {
            s: true,
            x: {
              a: 1,
              k: [
                { t: 0, s: [0], ...ease(0.1, 0.9), h: 0 },
                { t: 30, s: [40], h: 0 },
              ],
            },
            y: {
              a: 1,
              k: [
                { t: 0, s: [0], ...ease(0.6, 0.3), h: 0 },
                { t: 60, s: [80], h: 0 },
              ],
            },
          },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          r: { a: 0, k: 0 },
          o: { a: 0, k: 100 },
        },
        shapes: [
          { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
          { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
        ],
      },
    ],
  };
}

test("split position with per-axis easing emits independent translateX/translateY channels", () => {
  // Lottie stores separate bezier tangents per axis. x (t=0..30) and y (t=0..60)
  // diverge in both grid and easing, so folding them onto one translate() would
  // force x's curve onto y. Each axis must become its own longhand channel with
  // its own duration: 30f=1s for X, 60f=2s for Y.
  const css = new Converter().convert(splitPosComp());
  expect(css).toContain("translateX(");
  expect(css).toContain("translateY(");
  const animLine = css.match(/animation:[^;]*/)![0];
  const durs = [...animLine.matchAll(/[\w-]+\s+([\d.]+)s/g)]
    .map((m) => +m[1])
    .sort();
  expect(durs).toEqual([1, 2]); // X span 30f=1s, Y span 60f=2s — two independent channels
});

function tmComp(tmKfs: any[]) {
  const inner = {
    ty: 4,
    nm: "dot",
    ind: 1,
    ip: 0,
    op: 60,
    st: 0,
    ks: {
      p: { a: 0, k: [50, 50] },
      a: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] },
      o: { a: 0, k: 100 },
      r: { a: 0, k: 0 },
    },
    shapes: [
      { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
      { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
    ],
  };
  return {
    v: "5",
    fr: 30,
    ip: 0,
    op: 60,
    w: 100,
    h: 100,
    assets: [{ id: "inner", layers: [inner] }],
    layers: [
      {
        ty: 0,
        nm: "pre",
        ind: 1,
        refId: "inner",
        ip: 0,
        op: 60,
        st: 0,
        w: 100,
        h: 100,
        ks: {
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
          r: { a: 0, k: 0 },
        },
        tm: { a: 1, k: tmKfs },
      },
    ],
  };
}

test("precomp time remap (tm) emits a time-remap curve, not a blocked feature", () => {
  const c = new Converter();
  const css = c.convert(
    tmComp([
      { t: 0, s: [0], i: { x: [0.6], y: [1] }, o: { x: [0.4], y: [0] } },
      { t: 30, s: [2] },
    ]),
  );
  // 0 frames -> 0s in / 0s out; 30 frames @30fps -> 1s in / source 2s out.
  expect(css).toContain("time-remap:");
  expect(css).toContain("0s 0s cubic-bezier(0.4, 0, 0.6, 1)");
  expect(css).toContain("1s 2s");
  // The remap fully defines the local timeline, so plain time scoping is dropped.
  expect(css).not.toContain("time-offset:");
  expect([...c.blocked].some((b) => b.includes("time remap"))).toBe(false);
});

test("an unsupported layer effect (ef) warns instead of silently dropping, and still converts", () => {
  const doc = comp(30, [0, 30]);
  // A Tint effect (ty 20, unsupported), plus a disabled one that must stay silent.
  doc.layers[0].ef = [
    { ty: 20, nm: "Tint", en: 1 },
    { ty: 20, nm: "Fill", en: 0 },
  ];
  const c = new Converter();
  const css = c.convert(doc);
  expect(validate(css)).toEqual([]); // conversion still succeeds
  expect(c.warnings.some((w) => w.includes("layer effect 'Tint'"))).toBe(true);
  expect(c.warnings.some((w) => w.includes("Fill"))).toBe(false); // en:0 stays quiet
  expect([...c.blocked].some((b) => b.includes("effect"))).toBe(false); // warn, not block
});

test("Gaussian Blur (ty 29) maps to filter: blur(Blurriness × 0.3 px), no warning", () => {
  const doc = comp(30, [0, 30]);
  doc.layers[0].ef = [
    {
      ty: 29,
      nm: "Gaussian Blur",
      en: 1,
      ef: [{ ty: 0, nm: "Blurriness", v: { a: 0, k: 89.3 } }],
    },
  ];
  const c = new Converter();
  const css = c.convert(doc);
  expect(validate(css)).toEqual([]);
  expect(css).toContain("filter: blur(26.79px)"); // 89.3 × 0.3
  expect(c.warnings.some((w) => w.includes("Gaussian Blur"))).toBe(false); // mapped, not warned
});

test("Drop Shadow (ty 25) maps to drop-shadow() using lottie-web polar convention", () => {
  const doc = comp(30, [0, 30]);
  // color black, opacity 128/255, direction 0deg (straight up), distance 10, softness 8.
  // angle = (0 - 90)deg -> dx = 10·cos(-90°) = 0, dy = 10·sin(-90°) = -10; blur = 8/4 = 2.
  doc.layers[0].ef = [
    {
      ty: 25,
      nm: "Drop Shadow",
      en: 1,
      ef: [
        { ty: 2, nm: "Shadow Color", v: { a: 0, k: [0, 0, 0, 1] } },
        { ty: 0, nm: "Opacity", v: { a: 0, k: 128 } },
        { ty: 0, nm: "Direction", v: { a: 0, k: 0 } },
        { ty: 0, nm: "Distance", v: { a: 0, k: 10 } },
        { ty: 0, nm: "Softness", v: { a: 0, k: 8 } },
      ],
    },
  ];
  const c = new Converter();
  const css = c.convert(doc);
  expect(validate(css)).toEqual([]);
  expect(css).toContain("drop-shadow(0px -10px 2px rgba(0, 0, 0, 0.502))");
});

test("a hoisted union stroke samples the combined d on the UNION of every input grid", () => {
  // Two grouped rects animate on DIFFERENT keyframe grids ({0,10} and {5,15})
  // with different per-segment easings, sharing one group stroke. The hoisted
  // stroke must morph on the union grid {0,5,10,15} — sampling only the longest
  // (carrier) track let the stroke drift past the fills between its keyframes
  // (the cat-tail spikes). Union frames map to offsets 0/33.3/66.7/100%.
  const st = { ty: "st", c: { a: 0, k: [0, 0, 0] }, w: { a: 0, k: 4 } };
  const css = new Converter().convert(hoistedStrokeComp(st));
  expect(validate(css)).toEqual([]);
  const kfHead = css.indexOf("@keyframes");
  const kfIdx = css.indexOf("#stroke {"); // stroke node exists
  expect(kfIdx).toBeGreaterThan(-1);
  // Grab the stroke node's @keyframes block and count its keyframe stops.
  const block = css.slice(css.indexOf("@keyframes", kfHead), css.length);
  const strokeKf = block.match(/@keyframes stroke-[\w-]*k\s*\{[\s\S]*?\n\}/);
  expect(strokeKf).not.toBeNull();
  const stops = strokeKf![0].match(/^\s*[\d.]+%\s*\{/gm) || [];
  // Differing easings add steps between the union frames.
  expect(stops.length).toBeGreaterThanOrEqual(4);
  // The frames unique to each grid must both survive: 5→33.33%, 10→66.67%.
  expect(strokeKf![0]).toContain("33.33%");
  expect(strokeKf![0]).toContain("66.67%");
});

test("Lottie lj/ml map onto stroke-linejoin / stroke-miterlimit (non-default only)", () => {
  // lj 2 -> round, ml 3 (non-default; player defaults miter/4). On the hoisted stroke node.
  const round = new Converter().convert(
    hoistedStrokeComp({
      ty: "st",
      c: { a: 0, k: [0, 0, 0] },
      w: { a: 0, k: 4 },
      lj: 2,
      ml: 3,
    }),
  );
  expect(validate(round)).toEqual([]);
  expect(round).toContain("stroke-linejoin: round");
  expect(round).toContain("stroke-miterlimit: 3");
  // lj 3 -> bevel.
  const bevel = new Converter().convert(
    hoistedStrokeComp({
      ty: "st",
      c: { a: 0, k: [0, 0, 0] },
      w: { a: 0, k: 4 },
      lj: 3,
    }),
  );
  expect(bevel).toContain("stroke-linejoin: bevel");
  // lj 1 (miter) + ml 4 are the defaults -> nothing emitted (lean output).
  const miter = new Converter().convert(
    hoistedStrokeComp({
      ty: "st",
      c: { a: 0, k: [0, 0, 0] },
      w: { a: 0, k: 4 },
      lj: 1,
      ml: 4,
    }),
  );
  expect(miter).not.toContain("stroke-linejoin");
  expect(miter).not.toContain("stroke-miterlimit");
});

test("a solid parent's opacity dims only its own rect, never its parented children", () => {
  // Lottie parenting inherits transform only, never opacity. A solid used as a
  // transform-control parent (here o=0, like lottie-logo's MASTER null-solid)
  // must not push its opacity onto the wrapper group, or every parented child
  // vanishes — the whole scene renders blank but the background. Its opacity
  // belongs on its own rect.
  const css = new Converter().convert({
    v: "5",
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 1,
        nm: "ctrl",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        sw: 100,
        sh: 100,
        sc: "#000000",
        ks: {
          r: { a: 0, k: 0 },
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 0 },
        },
      },
      {
        ty: 4,
        nm: "dot",
        ind: 2,
        parent: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          r: { a: 0, k: 0 },
          p: { a: 0, k: [10, 10] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
        },
        shapes: [
          { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
          { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
        ],
      },
    ],
  });
  // The wrapper group's own decls (before its first child) carry no opacity.
  const groupDecls = css.slice(css.indexOf("#ctrl {"), css.indexOf("> #rect"));
  expect(groupDecls).not.toContain("opacity");
  // The solid's own rect keeps the opacity 0 (it is what is invisible).
  const rectBlock = css.slice(css.indexOf("#rect {"), css.indexOf("> #dot"));
  expect(rectBlock).toContain("opacity: 0");
});

// --- gradient alpha-stop merge + exact geometry -----------------------------

/** One shape layer whose single fill is the given gradient item (`gf`). */
function gradComp(gf: any) {
  return {
    v: "5",
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "g",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          r: { a: 0, k: 0 },
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
        },
        shapes: [
          { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
          gf,
        ],
      },
    ],
  };
}
const gf = (t: number, extra: any, gk: number[], p: number) => ({
  ty: "gf",
  t,
  o: { a: 0, k: 100 },
  s: { a: 0, k: [0, 0] },
  e: { a: 0, k: [10, 0] },
  h: { a: 0, k: 0 },
  a: { a: 0, k: 0 },
  g: { p, k: { a: 0, k: gk } },
  ...extra,
});
const fillOf = (css: string) =>
  css.match(/fill:\s*((?:radial|linear)-gradient\([^;\n]*\))/)![1];

test("alpha tail merges into color stops as rgba() at merged positions", () => {
  // 2 color stops (white@0, black@1) + alpha tail (a=1@0, a=0@1) -> fade to transparent.
  const css = new Converter().convert(
    gradComp(gf(2, {}, [0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 0], 2)),
  );
  const fill = fillOf(css);
  expect(fill).toContain("#ffffff 0%");
  expect(fill).toContain("rgba(0, 0, 0, 0) 100%");
});

test("alpha keys not aligned with color keys insert interpolated rgba stops", () => {
  // colors white@0, black@1; alphas 1@0, 0@0.5, 1@1 -> midpoint is grey, alpha 0.
  const css = new Converter().convert(
    gradComp(gf(2, {}, [0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0.5, 0, 1, 1], 2)),
  );
  const fill = fillOf(css);
  expect(fill).toContain("rgba(128, 128, 128, 0) 50%");
});

test("radial gradient emits exact circle geometry (radius from |e-s|, center s)", () => {
  const css = new Converter().convert(
    gradComp({
      ...gf(2, {}, [0, 1, 1, 1, 1, 0, 0, 0], 2),
      s: { a: 0, k: [10, 20] },
      e: { a: 0, k: [10, 120] },
    }),
  );
  expect(fillOf(css)).toMatch(/^radial-gradient\(circle 100px at 10px 20px,/);
});

test("radial highlight (h%, angle a) offsets the focal via `from fx fy`", () => {
  // center (10,20), e straight down -> base angle 90deg; h=50% of r=100 -> focal 50 below center.
  const css = new Converter().convert(
    gradComp({
      ...gf(2, {}, [0, 1, 1, 1, 1, 0, 0, 0], 2),
      s: { a: 0, k: [10, 20] },
      e: { a: 0, k: [10, 120] },
      h: { a: 0, k: 50 },
      a: { a: 0, k: 0 },
    }),
  );
  expect(fillOf(css)).toContain("from 10px 70px");
});

test("linear gradient emits exact from/to endpoints (not a bbox angle)", () => {
  const css = new Converter().convert(
    gradComp({
      ...gf(1, {}, [0, 1, 0, 0, 1, 0, 0, 1], 2),
      s: { a: 0, k: [0, 0] },
      e: { a: 0, k: [100, 50] },
    }),
  );
  expect(fillOf(css)).toMatch(/^linear-gradient\(from 0px 0px to 100px 50px,/);
});

test("gradient stroke (gs) becomes a stroke gradient + width/cap, not a fill", () => {
  // A `gs` is a stroked outline painted with a gradient (see the "Hello (apple)"
  // scene: a gradient-stroked path drawn on by a trim). It must map to
  // `stroke: <gradient>` + stroke-width/cap/join — NOT `fill: <gradient>`.
  const gs = {
    ty: "gs",
    t: 1,
    o: { a: 0, k: 100 },
    w: { a: 0, k: 9 },
    lc: 2,
    lj: 2,
    s: { a: 0, k: [0, 0] },
    e: { a: 0, k: [10, 0] },
    h: { a: 0, k: 0 },
    a: { a: 0, k: 0 },
    g: { p: 2, k: { a: 0, k: [0, 1, 0, 0, 1, 0, 0, 1] } },
  };
  const css = new Converter().convert(gradComp(gs));
  expect(css).toContain("stroke: linear-gradient(from 0px 0px to 10px 0px,");
  expect(css).toContain("stroke-width: 9px");
  expect(css).toContain("stroke-linecap: round");
  expect(css).toContain("stroke-linejoin: round");
  expect(css).toContain("fill: none");
  expect(css).not.toMatch(/fill:\s*linear-gradient/);
});

// --- legacy (v4) shape / mask quirks: absent `a` flag, non-'a' mask modes ----

/** A closed triangle bezier shape (the value carried by an `sh`/mask keyframe). */
const tri = (dx = 0) => ({
  v: [
    [dx, 0],
    [10 + dx, 0],
    [10 + dx, 10],
  ],
  i: [
    [0, 0],
    [0, 0],
    [0, 0],
  ],
  o: [
    [0, 0],
    [0, 0],
    [0, 0],
  ],
  c: true,
});

/** A one-shape layer with an optional mask list, at the comp centre. */
function shapeLayer(shapes: any[], masks?: any[]) {
  return {
    v: "4.0.0",
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "m",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          r: { a: 0, k: 0 },
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
        },
        ...(masks ? { masksProperties: masks } : {}),
        shapes,
      },
    ],
  };
}

test("legacy animated `sh` with no `a` flag still morphs (d channel, not an empty path)", () => {
  // v4 exports omit the `a` flag on animated shape paths; detection must infer
  // animation from the keyframe-array shape, or the path freezes to '' (invisible).
  const sh = {
    ty: "sh",
    ks: { k: [{ t: 0, s: [tri(0)] }, { t: 10, s: [tri(20)] }, { t: 12 }] },
  };
  const c = new Converter();
  const css = c.convert(
    shapeLayer([
      sh,
      { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
    ]),
  );
  expect(css).toContain("@keyframes");
  expect(css).toContain("animation:");
  // A real path exists — inline or hoisted into a :root `--pN` by path dedup —
  // and it is never the empty `d: ''` that a frozen shape would emit.
  expect(css).toMatch(/(d:|--p\d+:)\s*'m/i);
  expect(css).not.toMatch(/d:\s*''/);
});

// --- fill/stroke opacity (Lottie `o` on its own track) ----------------------

test("animated fill opacity (static color) drives an rgba() fill channel, not a baked opaque fill", () => {
  // A fill whose `o` pulses 0->35->10 with a static red `c`. Opacity lives on its
  // own track; the color must be sampled with alpha per keyframe (previously the
  // whole pulse was silently baked to fully-opaque).
  const fl = {
    ty: "fl",
    c: { a: 0, k: [1, 0, 0] },
    o: {
      a: 1,
      k: [
        { t: 0, s: [0], o: { x: [0.3], y: [0] }, i: { x: [0.7], y: [1] } },
        { t: 15, s: [35] },
        { t: 30, s: [10] },
      ],
    },
  };
  const c = new Converter();
  const css = c.convert(
    shapeLayer([
      { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
      fl,
    ]),
  );
  // A fill animation exists, keyed on the opacity grid, with rgba() values.
  expect(css).toContain("@keyframes");
  expect(css).toContain("animation:");
  expect(css).toContain("fill: rgba(255, 0, 0, 0)"); // t=0, alpha 0
  expect(css).toContain("fill: rgba(255, 0, 0, 0.35)"); // t=15
  expect(css).toContain("fill: rgba(255, 0, 0, 0.1)"); // t=30
  // The departing keyframe's easing is preserved on the fill channel.
  expect(css).toContain("cubic-bezier(0.3, 0, 0.7, 1)");
  // The old lossy warning is gone for the handled case.
  expect(
    c.warnings.some((w) => w.includes("animated fill opacity baked")),
  ).toBe(false);
});

test("static stroke opacity <100 folds into the stroke color alpha (rgba)", () => {
  const st = {
    ty: "st",
    c: { a: 0, k: [0, 0, 1] },
    w: { a: 0, k: 4 },
    o: { a: 0, k: 50 },
  };
  const css = new Converter().convert(
    shapeLayer([
      { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
      st,
    ]),
  );
  expect(css).toContain("stroke: rgba(0, 0, 255, 0.5)");
});

test("animated stroke opacity drives a keyframed rgba() stroke channel", () => {
  const st = {
    ty: "st",
    c: { a: 0, k: [0, 0, 1] },
    w: { a: 0, k: 4 },
    o: {
      a: 1,
      k: [
        { t: 0, s: [80] },
        { t: 30, s: [0] },
      ],
    },
  };
  const css = new Converter().convert(
    shapeLayer([
      { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
      st,
    ]),
  );
  expect(css).toContain("animation:");
  expect(css).toContain("stroke: rgba(0, 0, 255, 0.8)"); // base / t=0
  expect(css).toContain("stroke: rgba(0, 0, 255, 0)"); // t=30, faded out
});

test("masks: 'n' is a no-op and contributes no mask layer, none block", () => {
  const masks = [
    { mode: "f", pt: { a: 0, k: tri(0) } },
    { mode: "n", pt: { a: 0, k: tri(20) } },
  ];
  const c = new Converter();
  const css = c.convert(
    shapeLayer(
      [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } }],
      masks,
    ),
  );
  expect(c.blocked.size).toBe(0);
  // one mask layer (the 'f' mask); the 'n' mask contributes nothing.
  expect(css).toContain("mask: #mask-1;");
  expect(css).not.toContain("#mask-2");
});

test("animated mask (legacy, no `a` flag) drives a keyframed clip-path", () => {
  const masks = [
    {
      mode: "a",
      pt: {
        k: [
          { t: 0, s: [tri(0)] },
          { t: 10, s: [tri(20)] },
        ],
      },
    },
  ];
  const c = new Converter();
  const css = c.convert(
    shapeLayer(
      [{ ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } }],
      masks,
    ),
  );
  expect(c.blocked.size).toBe(0);
  // A static base clip plus an animation whose @keyframes morph the clip region;
  // the mask shape is no longer frozen to its first frame.
  expect(css).toContain("clip-path: path(");
  expect(css).toContain("animation:");
  expect(css).toMatch(/\d+%\s*\{[^}]*clip-path: path\(/);
  expect(c.warnings.some((w) => w.includes("baked to first frame"))).toBe(
    false,
  );
});

/** Byte range [openBrace, closeBrace] of the block introduced by `selector`. */
function blockRange(css: string, selector: string): [number, number] {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`selector ${selector} not found`);
  const open = css.indexOf("{", start);
  let depth = 0,
    i = open;
  for (; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) break;
  }
  return [open, i];
}

test("a transform-parented child is NOT nested inside its parent precomp clip/mask scope", () => {
  const ks = {
    p: { a: 0, k: [50, 50] },
    a: { a: 0, k: [0, 0] },
    s: { a: 0, k: [100, 100] },
    o: { a: 0, k: 100 },
    r: { a: 0, k: 0 },
  };
  const dot = {
    ty: 4,
    nm: "dot",
    ind: 1,
    ip: 0,
    op: 60,
    st: 0,
    ks,
    shapes: [
      { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
      { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
    ],
  };
  const css = new Converter().convert({
    v: "5",
    fr: 30,
    ip: 0,
    op: 60,
    w: 100,
    h: 100,
    assets: [{ id: "inner", layers: [dot] }],
    layers: [
      // Matte source: painted only through the precomp's composite.
      {
        ty: 4,
        nm: "matte-src",
        ind: 2,
        ip: 0,
        op: 60,
        st: 0,
        ks,
        shapes: [
          { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [10, 10] } },
          { ty: "fl", c: { a: 0, k: [0, 0, 0] }, o: { a: 0, k: 100 } },
        ],
      },
      // Precomp instance: emits a comp-box clip AND consumes matte src (tt:1 tp:2).
      {
        ty: 0,
        nm: "pre",
        ind: 3,
        refId: "inner",
        ip: 0,
        op: 60,
        st: 0,
        w: 50,
        h: 50,
        tt: 1,
        tp: 2,
        ks,
      },
      // Transform-parented child of the precomp — must inherit ONLY its transform.
      {
        ty: 4,
        nm: "child",
        ind: 4,
        parent: 3,
        ip: 0,
        op: 60,
        st: 0,
        ks,
        shapes: [
          { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [10, 10] } },
          { ty: "fl", c: { a: 0, k: [0, 1, 0] }, o: { a: 0, k: 100 } },
        ],
      },
    ],
  });
  // The clip + matte are isolated onto an inner content wrapper.
  const [cOpen, cClose] = blockRange(css, "#content {");
  const content = css.slice(cOpen, cClose);
  expect(content).toContain("clip-path: path(");
  expect(content).toContain("mask: #matte-src alpha");
  // The transform-parented child sits OUTSIDE that clip/mask scope.
  const childIdx = css.indexOf("#child {");
  expect(childIdx).toBeGreaterThan(-1);
  expect(childIdx < cOpen || childIdx > cClose).toBe(true);
  // And the outer transform group carries neither the clip nor the matte itself.
  const [pOpen] = blockRange(css, "#pre {");
  const preHead = css.slice(pOpen, cOpen);
  expect(preHead).not.toContain("clip-path");
  expect(preHead).not.toContain("mask:");
});

test("an orphan track-matte source (td with no tt consumer) is dropped, not painted", () => {
  const ks = {
    p: { a: 0, k: [50, 50] },
    a: { a: 0, k: [0, 0] },
    s: { a: 0, k: [100, 100] },
    o: { a: 0, k: 100 },
    r: { a: 0, k: 0 },
  };
  const rect = (c: number[]) => [
    { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [40, 40] } },
    { ty: "fl", c: { a: 0, k: c }, o: { a: 0, k: 100 } },
  ];
  const css = new Converter().convert({
    v: "5",
    fr: 30,
    ip: 0,
    op: 60,
    w: 100,
    h: 100,
    layers: [
      // A proper matte pair: source (td) consumed by the content below (tt/tp).
      {
        ty: 4,
        nm: "good-src",
        ind: 1,
        td: 1,
        ip: 0,
        op: 60,
        st: 0,
        ks,
        shapes: rect([0, 0, 0]),
      },
      {
        ty: 4,
        nm: "content",
        ind: 2,
        tt: 1,
        tp: 1,
        ip: 0,
        op: 60,
        st: 0,
        ks,
        shapes: rect([0, 1, 0]),
      },
      // An orphan matte source: td set, but the layer below has NO tt — degenerate.
      {
        ty: 4,
        nm: "orphan-src",
        ind: 3,
        td: 1,
        ip: 0,
        op: 60,
        st: 0,
        ks,
        shapes: rect([0, 0, 1]),
      },
      {
        ty: 4,
        nm: "plain",
        ind: 4,
        ip: 0,
        op: 60,
        st: 0,
        ks,
        shapes: rect([1, 0, 0]),
      },
    ],
  });
  // The orphan is dropped entirely — no rule and no blue fill leaks into paint.
  expect(css).not.toContain("#orphan-src");
  expect(css).not.toContain("#0000ff");
  // The consumed source survives (as the matte) and the plain layer paints.
  expect(css).toContain("mask: #good-src alpha");
  expect(css).toContain("#plain");
});

// --- text layers (ty 5) -----------------------------------------------------

const TEXT_KS = {
  r: { a: 0, k: 0 },
  p: { a: 0, k: [100, 50] },
  a: { a: 0, k: [0, 0] },
  s: { a: 0, k: [100, 100] },
  o: { a: 0, k: 100 },
};

/** A minimal comp with one text layer; `doc` overrides the text document `s`. */
function textComp(doc: any, extra: any = {}, fonts?: any) {
  return {
    v: "5",
    fr: 30,
    ip: 0,
    op: 30,
    w: 200,
    h: 100,
    ...(fonts ? { fonts } : {}),
    layers: [
      {
        ty: 5,
        nm: "label",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: TEXT_KS,
        t: { d: { k: [{ t: 0, s: doc }] }, ...extra },
      },
    ],
  };
}

test("text layer maps to a text node (string, size, fill, anchor)", () => {
  const c = new Converter();
  const css = c.convert(
    textComp({ t: "Hi", s: 24, fc: [1, 0, 0], j: 2, f: "Helvetica" }),
  );
  expect(css).toContain("type: text");
  expect(css).toContain('content: "Hi"');
  expect(css).toContain("font-size: 24px");
  expect(css).toContain("fill: #ff0000");
  expect(css).toContain("text-anchor: middle");
  // No document remains blocked.
  expect(c.blocked.size).toBe(0);
  expect(validate(css)).toEqual([]);
});

test("text justification maps to text-anchor (start omitted, end explicit)", () => {
  const start = new Converter().convert(textComp({ t: "L", s: 12, j: 0 }));
  expect(start).not.toContain("text-anchor");
  const end = new Converter().convert(textComp({ t: "R", s: 12, j: 1 }));
  expect(end).toContain("text-anchor: end");
});

test("text font-family resolves via the fonts list, generics unquoted", () => {
  const c = new Converter();
  const css = c.convert(
    textComp(
      { t: "x", s: 12, f: "F1" },
      {},
      {
        list: [{ fName: "F1", fFamily: "Roboto" }],
      },
    ),
  );
  expect(css).toContain('font-family: "Roboto"');
  const g = new Converter().convert(
    textComp({ t: "y", s: 12, f: "sans-serif" }),
  );
  expect(g).toContain("font-family: sans-serif");
});

test("multi-keyframe text document becomes one windowed node per document", () => {
  // Inject a second document to trip the animated-document path.
  const comp = textComp({ t: "First", s: 12 });
  comp.layers[0].t.d.k.push({ t: 15, s: { t: "Second", s: 12 } });
  const c2 = new Converter();
  const css2 = c2.convert(comp);
  expect(css2).toContain('content: "First"');
  expect(css2).toContain('content: "Second"');
  expect(css2.match(/visible-until: 0\.5s/g)).toHaveLength(1);
  expect(css2.match(/visible-from: 0\.5s/g)).toHaveLength(1);
  expect(validate(css2)).toEqual([]);
});

test("text animators warn but do not block; line breaks survive", () => {
  const c = new Converter();
  const comp = textComp({ t: "line1\rline2", s: 12 });
  comp.layers[0].t.a = [{ nm: "anim" }];
  const css = c.convert(comp);
  expect(css).toContain('content: "line1\\nline2"');
  expect(c.warnings.some((w) => /text animators/.test(w))).toBe(true);
  expect(c.blocked.size).toBe(0);
});

// --- expressions ------------------------------------------------------------

test("expressions on animatable properties emit one warning", () => {
  const c = new Converter();
  const css = c.convert({
    v: "5",
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "e",
        ind: 1,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          r: { a: 0, k: 0 },
          // Expression on position.
          p: { a: 0, k: [50, 50], x: "wiggle(2,10);" },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          o: { a: 1, k: 100, x: "time*10;" },
        },
        shapes: [
          {
            ty: "gr",
            it: [
              { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [10, 10] } },
              { ...IDENTITY_TR },
            ],
          },
        ],
      },
    ],
  });
  const exprWarn = c.warnings.filter((w) => /expressions dropped/.test(w));
  expect(exprWarn.length).toBe(1);
  expect(exprWarn[0]).toContain("2 properties");
  expect(validate(css)).toEqual([]);
});

// --- text: content escaping + stroke ---------------------------------------

/** Convert a text doc, parse the CSS, and return the label's content string. */
function roundTripContent(doc: any): string {
  const css = new Converter().convert(textComp(doc));
  const sheet = parse(css);
  let found: string | undefined;
  const walk = (rules: any[]) => {
    for (const r of rules) {
      for (const d of r.declarations)
        if (d.property === "content" && d.value.type === "string")
          found = d.value.value;
      if (r.children) walk(r.children);
    }
  };
  walk(sheet.rules);
  if (found === undefined) throw new Error("no content decl parsed");
  return found;
}

test("text content with double quotes round-trips (single delimiter)", () => {
  expect(roundTripContent({ t: 'Say "hi"', s: 12 })).toBe('Say "hi"');
});

test("text content with single quotes round-trips (double delimiter)", () => {
  expect(roundTripContent({ t: "it's fine", s: 12 })).toBe("it's fine");
});

test("text content with both quote kinds substitutes and warns", () => {
  const c = new Converter();
  const css = c.convert(textComp({ t: `he said "it's"`, s: 12 }));
  expect(c.warnings.some((w) => /both quote characters/.test(w))).toBe(true);
  const sheet = parse(css);
  // Double quotes were replaced with single; the literal still parses cleanly.
  expect(css).toContain("content:");
  expect(validate(css)).toEqual([]);
  expect(sheet.rules.length).toBeGreaterThan(0);
});

test("text content with backslashes passes through raw", () => {
  expect(roundTripContent({ t: "path\\to\\file", s: 12 })).toBe(
    "path\\to\\file",
  );
});

test("stroke-only text maps stroke and emits no fill", () => {
  const css = new Converter().convert(
    textComp({ t: "S", s: 12, sc: [0, 0, 1], sw: 3 }),
  );
  expect(css).toContain("stroke: #0000ff");
  expect(css).toContain("stroke-width: 3px");
  expect(css).not.toContain("fill:");
  expect(validate(css)).toEqual([]);
});

test("filled + stroked text keeps both", () => {
  const css = new Converter().convert(
    textComp({ t: "S", s: 12, fc: [1, 0, 0], sc: [0, 0, 1], sw: 2 }),
  );
  expect(css).toContain("fill: #ff0000");
  expect(css).toContain("stroke: #0000ff");
  expect(css).toContain("stroke-width: 2px");
});

// --- 3D layers (ddd) flatten orthographically, as camera-less players render them.

/** A ddd layer with a 10x10 rect; `ks` extends a 3D transform at (50, 50). */
function layer3d(ks: any, extraLayers: any[] = []) {
  const doc: any = shapeLayer([
    {
      ty: "gr",
      it: [
        {
          ty: "rc",
          p: { a: 0, k: [0, 0] },
          s: { a: 0, k: [10, 10] },
          r: { a: 0, k: 0 },
        },
        { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
        IDENTITY_TR,
      ],
    },
  ]);
  const l = doc.layers[0];
  l.ddd = 1;
  delete l.ks.r;
  l.ks = {
    ...l.ks,
    rx: { a: 0, k: 0 },
    ry: { a: 0, k: 0 },
    rz: { a: 0, k: 0 },
    or: { a: 0, k: [0, 0, 0] },
    ...ks,
  };
  doc.layers.push(...extraLayers);
  return doc;
}

const layerTransform = (css: string) =>
  css.match(/#m \{[^}]*?transform: ([^;]*);/)?.[1];

test("3D rx-only folds into scaleY·cos(rx)", () => {
  const c = new Converter();
  const css = c.convert(
    layer3d({ rx: { a: 0, k: 60 }, s: { a: 0, k: [80, 50, 100] } }),
  );
  expect(layerTransform(css)).toBe("translate(50px, 50px) scale(0.8, 0.25)");
  expect(c.warnings).toEqual([]);
});

test("3D ry-only folds into scaleX·cos(ry)", () => {
  const css = new Converter().convert(layer3d({ ry: { a: 0, k: 60 } }));
  expect(layerTransform(css)).toBe("translate(50px, 50px) scale(0.5, 1)");
});

test("3D rz maps to rotate (static and animated)", () => {
  expect(
    layerTransform(new Converter().convert(layer3d({ rz: { a: 0, k: 30 } }))),
  ).toBe("translate(50px, 50px) rotate(30deg)");
  const css = new Converter().convert(
    layer3d({
      rz: {
        a: 1,
        k: [
          { t: 0, s: [0], o: { x: [0.3], y: [0] }, i: { x: [0.7], y: [1] } },
          { t: 30, s: [90] },
        ],
      },
    }),
  );
  expect(css).toContain("0% { transform: rotate(0deg); }");
  expect(css).toContain("100% { transform: rotate(90deg); }");
  expect(css).toContain("m-k 1s cubic-bezier(0.3, 0, 0.7, 1)");
});

test("3D animated rx emits per-keyframe scale", () => {
  const c = new Converter();
  const css = c.convert(
    layer3d({
      rx: {
        a: 1,
        k: [
          { t: 0, s: [0], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
          { t: 30, s: [60] },
        ],
      },
    }),
  );
  expect(css).toContain("0% { transform: scale(1, 1); }");
  expect(css).toContain("100% { transform: scale(1, 0.5); }");
  expect(c.warnings).toEqual([]);
});

test("3D animated rx+ry (non-axis-aligned) animates a rotate/scale/skew decomposition", () => {
  const c = new Converter();
  const css = c.convert(
    layer3d({
      ry: { a: 0, k: 30 },
      rx: {
        a: 1,
        k: [
          { t: 0, s: [20] },
          { t: 30, s: [60] },
        ],
      },
    }),
  );
  expect(c.warnings).toEqual([]);
  expect(css.match(/skewX\(/g)!.length).toBeGreaterThan(2);
});

test("3D general static transform matches lottie-web's projected matrix", () => {
  const ks = {
    rx: { a: 0, k: 30 },
    ry: { a: 0, k: 40 },
    rz: { a: 0, k: 25 },
    or: { a: 0, k: [10, 20, 15] },
    s: { a: 0, k: [80, 120, 100] },
    a: { a: 0, k: [5, 7, 0] },
  };
  const css = new Converter().convert(layer3d(ks));
  expect(css).toContain("skewX(");
  const find = (n: SceneNode): SceneNode | undefined =>
    n.id === "m" ? n : n.children.map(find).find(Boolean);
  const got = computeLocalMatrix(find(buildSceneGraph(parse(css)))!);

  // lottie-web Matrix: row-major 4x4, each op post-multiplied (row-vector points).
  let m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const t = (b: number[]) => {
    const o = new Array(16).fill(0);
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++)
        for (let k = 0; k < 4; k++) o[i * 4 + j] += m[i * 4 + k] * b[k * 4 + j];
    m = o;
  };
  const d = Math.PI / 180;
  const rX = (a: number) =>
    t([
      1,
      0,
      0,
      0,
      0,
      Math.cos(a),
      -Math.sin(a),
      0,
      0,
      Math.sin(a),
      Math.cos(a),
      0,
      0,
      0,
      0,
      1,
    ]);
  const rY = (a: number) =>
    t([
      Math.cos(a),
      0,
      Math.sin(a),
      0,
      0,
      1,
      0,
      0,
      -Math.sin(a),
      0,
      Math.cos(a),
      0,
      0,
      0,
      0,
      1,
    ]);
  const rZ = (a: number) =>
    t([
      Math.cos(a),
      -Math.sin(a),
      0,
      0,
      Math.sin(a),
      Math.cos(a),
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
    ]);
  t([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -5, -7, 0, 1]);
  t([0.8, 0, 0, 0, 0, 1.2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  rZ(-25 * d);
  rY(40 * d);
  rX(30 * d);
  rZ(-15 * d);
  rY(20 * d);
  rX(10 * d);
  t([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 50, 50, 0, 1]);
  // Popkorn Matrix3x3 is row-major column-vector: [a c tx; b d ty].
  const want = [m[0], m[4], m[12], m[1], m[5], m[13]];
  const have = [got[0], got[1], got[2], got[3], got[4], got[5]];
  for (let i = 0; i < 6; i++) expect(have[i]).toBeCloseTo(want[i], 1);
});

test("3D layers with a camera warn that perspective is ignored", () => {
  const c = new Converter();
  const res = c.convert(
    layer3d({ rx: { a: 0, k: 30 } }, [
      { ty: 13, ind: 2, nm: "Camera", ip: 0, op: 30, st: 0, ks: {} },
    ]),
  );
  expect(res).toContain("scale(1, 0.866)");
  expect(c.warnings).toContain(
    "camera layer ignored; 3D layers rendered orthographically",
  );
  expect([...c.blocked]).toEqual([]);
});

// --- transform-only parenting: exact stack order via ghost ancestors ---------

function stackLayer(ind: number, nm: string, parent?: number, extra = {}) {
  return {
    ty: 4,
    ind,
    nm,
    ...(parent !== undefined ? { parent } : {}),
    ip: 0,
    op: 30,
    st: 0,
    ks: { p: { a: 0, k: [ind * 10, 0] } },
    shapes: [
      {
        ty: "gr",
        it: [
          {
            ty: "rc",
            p: { a: 0, k: [0, 0] },
            s: { a: 0, k: [10, 10] },
            r: { a: 0, k: 0 },
          },
          { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
          IDENTITY_TR,
        ],
      },
    ],
    ...extra,
  };
}

const stackComp = (layers: any[]) => ({
  fr: 30,
  ip: 0,
  op: 30,
  w: 100,
  h: 100,
  layers,
});

/** Layer ids in effective paint order (bottom first), one entry per run of leaves. */
function leafLayerOrder(css: string, ids: Set<string>): string[] {
  const out: string[] = [];
  const walk = (n: SceneNode, owner: string | null) => {
    const o = ids.has(n.id) ? n.id : owner;
    const kids = childrenInPaintOrder(n);
    if (kids.length === 0) {
      if (o && out[out.length - 1] !== o) out.push(o);
      return;
    }
    for (const k of kids) walk(k, o);
  };
  walk(buildSceneGraph(parse(css)), null);
  return out;
}

test("grandchild below its grandparent's content paints at its Lottie slot", () => {
  const rot = {
    a: 1,
    k: [
      { t: 0, s: [0], o: { x: [0.3], y: [0] }, i: { x: [0.7], y: [1] } },
      { t: 30, s: [90] },
    ],
  };
  // Lottie stack top->bottom: C, G, X. X's parent C paints above G.
  const c = new Converter();
  const css = c.convert(
    stackComp([
      stackLayer(2, "C", 1, { ks: { p: { a: 0, k: [20, 0] }, r: rot } }),
      stackLayer(1, "G"),
      stackLayer(3, "X", 2),
    ]),
  );
  expect(leafLayerOrder(css, new Set(["G", "C", "X"]))).toEqual([
    "X",
    "G",
    "C",
  ]);
  expect(c.warnings.filter((w) => w.includes("approximate"))).toEqual([]);
  // The ghost of C reuses C's rotation @keyframes (declared once).
  expect(css).toContain("#C--xf-X {");
  expect(css.match(/@keyframes C-k /g)?.length).toBe(1);
  expect(css.match(/animation: C-k /g)?.length).toBe(2);
  const find = (n: SceneNode, id: string): SceneNode | undefined =>
    n.id === id ? n : n.children.map((k) => find(k, id)).find(Boolean);
  const root = buildSceneGraph(parse(css));
  const ghost = find(root, "C--xf-X")!;
  expect(ghost.children.map((k) => k.id)).toEqual(["X"]);
  expect(computeLocalMatrix(ghost)).toEqual(
    computeLocalMatrix(find(root, "C")!),
  );
});

test("a drawn parent's ip/op does not hide its transform-parented child", () => {
  const c = new Converter();
  const css = c.convert(
    stackComp([
      stackLayer(2, "C", 1),
      stackLayer(1, "P", undefined, { op: 10 }),
    ]),
  );
  const find = (n: SceneNode, id: string): SceneNode | undefined =>
    n.id === id ? n : n.children.map((k) => find(k, id)).find(Boolean);
  const root = buildSceneGraph(parse(css));
  expect(find(root, "P")!.visibleUntil).toBe(333); // ms
  for (let n: SceneNode | null = find(root, "C")!; n; n = n.parent)
    expect(n.visibleUntil).toBe(Number.POSITIVE_INFINITY);
  expect(leafLayerOrder(css, new Set(["P", "C"]))).toEqual(["P", "C"]);
});

test("a null parent's ip/op is not emitted (it would only hide children)", () => {
  const css = new Converter().convert(
    stackComp([
      stackLayer(2, "C", 1),
      { ty: 3, ind: 1, nm: "N", ip: 0, op: 10, st: 0, ks: {} },
    ]),
  );
  expect(css).not.toContain("visible-until");
  expect(css).not.toContain("--xf-");
});

test("contiguous parenting keeps plain nesting (no ghosts)", () => {
  const c = new Converter();
  const css = c.convert(
    stackComp([
      stackLayer(2, "C", 1),
      stackLayer(1, "G"),
      stackLayer(3, "X", 1),
    ]),
  );
  expect(css).not.toContain("--xf-");
  expect(leafLayerOrder(css, new Set(["G", "C", "X"]))).toEqual([
    "X",
    "G",
    "C",
  ]);
});

test("boxer: leaf paint order matches Lottie's layer stack", () => {
  const lottie = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../examples/lottie/boxer lottie.json"),
      "utf8",
    ),
  );
  const names = lottie.layers.map((l: any) =>
    l.nm.replace(/[^a-zA-Z0-9_-]+/g, "-"),
  );
  const c = new Converter();
  const css = c.convert(lottie);
  expect(c.warnings.filter((w) => w.includes("approximate"))).toEqual([]);
  expect(leafLayerOrder(css, new Set(names))).toEqual([...names].reverse());
});

test("an image parent stacks a child behind the image", () => {
  const img = (ind: number, nm: string, parent?: number) => ({
    ty: 2,
    ind,
    nm,
    refId: "img",
    ...(parent !== undefined ? { parent } : {}),
    ip: 0,
    op: 30,
    st: 0,
    ks: { p: { a: 0, k: [ind * 10, 0] }, o: { a: 0, k: 50 } },
  });
  const css = new Converter().convert({
    ...stackComp([img(1, "P"), img(2, "C", 1)]),
    assets: [
      { id: "img", w: 10, h: 10, u: "", p: "data:image/png;base64,AA==" },
    ],
  });
  expect(css).toContain("#image {");
  const order: string[] = [];
  const walk = (n: SceneNode) => {
    if (n.type === "image") order.push(n.id);
    for (const k of childrenInPaintOrder(n)) walk(k);
  };
  walk(buildSceneGraph(parse(css)));
  expect(order).toEqual(["C", "image"]);
  // The image keeps its own opacity; the transform group doesn't pass it on.
  expect(css).toMatch(/#image \{[^}]*opacity: 0\.5/);
  expect(css).not.toMatch(/#P \{[^>]*opacity/);
});

/** lottie-web's eased progress for a segment bezier at time fraction u. */
function lottieEase(bz: number[], u: number): number {
  const c = (p1: number, p2: number, s: number) =>
    3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s * s * p2 + s ** 3;
  let lo = 0,
    hi = 1;
  for (let k = 0; k < 60; k++) {
    const m = (lo + hi) / 2;
    if (c(bz[0], bz[2], m) < u) lo = m;
    else hi = m;
  }
  return c(bz[1], bz[3], (lo + hi) / 2);
}

/** One ellipse layer whose x position keyframes are `kfs`, in a comp [ip, op]. */
function posComp(kfs: any[], ip: number, op: number, layer: any = {}) {
  return {
    v: "5",
    fr: 30,
    ip,
    op,
    w: 100,
    h: 100,
    layers: [
      {
        ty: 4,
        nm: "m",
        ind: 1,
        ip,
        op,
        st: 0,
        ks: { p: { a: 1, k: kfs }, a: { a: 0, k: [0, 0] } },
        shapes: [
          { ty: "el", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [5, 5] } },
          { ty: "fl", c: { a: 0, k: [1, 1, 1] }, o: { a: 0, k: 100 } },
        ],
        ...layer,
      },
    ],
  };
}

/** Rendered translateX of node `id` at comp frame f (30fps). */
function xAt(css: string, id: string, f: number): number {
  const find = (n: SceneNode): SceneNode | undefined =>
    n.id === id ? n : n.children.map(find).find(Boolean);
  const node = find(buildSceneGraph(parse(css)))!;
  new AnimationScheduler().sampleNode(node, (f / 30) * 1000);
  return node.transform.translateX;
}

const DOT_EASE = [0.823, 0, 0.833, 0.833];
const dotKfs = [
  {
    t: -3,
    s: [100, 0],
    o: { x: DOT_EASE[0], y: DOT_EASE[1] },
    i: { x: DOT_EASE[2], y: DOT_EASE[3] },
  },
  { t: 16, s: [-160, 0] },
];

test("a segment straddling comp ip keeps its value and easing (st/ip before 0)", () => {
  // lottie-logo Dot1: st=-36, ip=-5, keyframes -3..16 in comp frames.
  const css = new Converter().convert(
    posComp(dotKfs, 0, 30, { st: -36, ip: -5, op: 17 }),
  );
  for (const f of [0, 4, 8, 12, 14, 16]) {
    const want = 100 - 260 * lottieEase(DOT_EASE, (f + 3) / 19);
    expect(Math.abs(xAt(css, "m", f) - want)).toBeLessThan(0.5);
  }
});

test("a segment straddling comp op keeps its whole segment and easing", () => {
  const kfs = [
    { t: 10, s: [0, 0], o: { x: 0.7, y: 0 }, i: { x: 0.3, y: 1 } },
    { t: 40, s: [90, 0] },
  ];
  const css = new Converter().convert(posComp(kfs, 0, 20));
  expect(firstAnimDuration(css)).toBeCloseTo(30 / 30, 2);
  for (const f of [12, 15, 18, 20]) {
    const want = 90 * lottieEase([0.7, 0, 0.3, 1], (f - 10) / 30);
    expect(Math.abs(xAt(css, "m", f) - want)).toBeLessThan(0.5);
  }
});

test("a hold keyframe straddling comp ip holds, not lerps", () => {
  const kfs = [
    { t: -10, s: [50, 0], h: 1 },
    { t: 10, s: [100, 0] },
  ];
  const css = new Converter().convert(posComp(kfs, 0, 30));
  expect(xAt(css, "m", 0)).toBeCloseTo(50, 3);
  expect(xAt(css, "m", 9)).toBeCloseTo(50, 3);
  expect(xAt(css, "m", 10)).toBeCloseTo(100, 3);
  expect(css).toMatch(/animation: m-k 0\.666s step-end -0\.333s both/);
});

test("a segment crossing comp ip keeps its source keyframes and easing via a negative delay", () => {
  const css = new Converter().convert(posComp(dotKfs, 0, 30));
  expect(css).toMatch(
    /animation: m-k 0\.633s cubic-bezier\(0\.823, 0, 0\.833, 0\.833\) -0\.1s both/,
  );
  expect(css).toMatch(/0% \{ transform: translate\(100px, 0px\); \}/);
  for (const f of [0, 6.5, 16]) {
    const want = 100 - 260 * lottieEase(DOT_EASE, (f + 3) / 19);
    expect(Math.abs(xAt(css, "m", f) - want)).toBeLessThan(0.5);
  }
});

test("a segment spanning both comp bounds starts via delay and runs whole past op", () => {
  const kfs = [
    { t: -10, s: [0, 0], o: { x: 0.7, y: 0 }, i: { x: 0.3, y: 1 } },
    { t: 40, s: [100, 0] },
  ];
  const css = new Converter().convert(posComp(kfs, 0, 20));
  expect(css).toMatch(
    /animation: m-k 1\.666s cubic-bezier\(0\.7, 0, 0\.3, 1\) -0\.333s both/,
  );
  for (const f of [0, 10, 20]) {
    const want = 100 * lottieEase([0.7, 0, 0.3, 1], (f + 10) / 50);
    expect(Math.abs(xAt(css, "m", f) - want)).toBeLessThan(0.5);
  }
});

test("a track ending at or before comp ip bakes its last value, no animation", () => {
  const kfs = [
    { t: -20, s: [0, 0], o: { x: 0.5, y: 0 }, i: { x: 0.5, y: 1 } },
    { t: -5, s: [70, 0] },
  ];
  const css = new Converter().convert(posComp(kfs, 0, 30));
  expect(css).not.toContain("animation:");
  expect(xAt(css, "m", 0)).toBeCloseTo(70, 3);
});

test("a shape layer's sr does not rescale its own keyframes (lottie-web: sr is precomp time only)", () => {
  const css = new Converter().convert(posComp(dotKfs, 0, 30, { sr: 2, st: 5 }));
  const want = 100 - 260 * lottieEase(DOT_EASE, (8 + 3) / 19);
  expect(Math.abs(xAt(css, "m", 8) - want)).toBeLessThan(0.5);
});

test("a child of an st-offset parent samples its keyframes in comp frames", () => {
  const doc: any = posComp(dotKfs, 0, 30);
  doc.layers[0].parent = 2;
  doc.layers.push({
    ty: 3,
    nm: "P",
    ind: 2,
    ip: 0,
    op: 30,
    st: 20,
    ks: { p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] } },
  });
  const css = new Converter().convert(doc);
  expect(css).not.toContain("time-offset");
  const want = 100 - 260 * lottieEase(DOT_EASE, (8 + 3) / 19);
  expect(Math.abs(xAt(css, "m", 8) - want)).toBeLessThan(0.5);
});

// --- skew (sk/sa) maps onto rotate·scale·skewX, matching lottie-web's matrix.

/** lottie-web's 2D layer matrix (TransformProperty order), as Popkorn's [a c tx b d ty]. */
function lottieLayerMatrix(k: {
  p: number[];
  a: number[];
  s: number[];
  r: number;
  sk: number;
  sa: number;
}): number[] {
  const d = Math.PI / 180;
  // 2D row-vector affine [a b c d e f]: x' = a·x + c·y + e, y' = b·x + d·y + f.
  let m = [1, 0, 0, 1, 0, 0];
  const t = (n: number[]) => {
    const [a, b, c, dd, e, f] = m;
    m = [
      a * n[0] + b * n[2],
      a * n[1] + b * n[3],
      c * n[0] + dd * n[2],
      c * n[1] + dd * n[3],
      e * n[0] + f * n[2] + n[4],
      e * n[1] + f * n[3] + n[5],
    ];
  };
  // Mirrors lottie-web: translate(-a) scale(s) skewFromAxis(-sk, sa) rotate(-r) translate(p).
  t([1, 0, 0, 1, -k.a[0], -k.a[1]]);
  t([k.s[0] / 100, 0, 0, k.s[1] / 100, 0, 0]);
  const ax = -k.sk * d,
    c = Math.cos(k.sa * d),
    s = Math.sin(k.sa * d);
  t([c, s, -s, c, 0, 0]);
  t([1, 0, Math.tan(ax), 1, 0, 0]);
  t([c, -s, s, c, 0, 0]);
  const rc = Math.cos(-k.r * d),
    rs = Math.sin(-k.r * d);
  t([rc, -rs, rs, rc, 0, 0]);
  t([1, 0, 0, 1, k.p[0], k.p[1]]);
  return [m[0], m[2], m[4], m[1], m[3], m[5]];
}

function skewedLayer(ks: any) {
  const doc: any = shapeLayer([
    {
      ty: "gr",
      it: [
        {
          ty: "rc",
          p: { a: 0, k: [0, 0] },
          s: { a: 0, k: [10, 10] },
          r: { a: 0, k: 0 },
        },
        { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
        IDENTITY_TR,
      ],
    },
  ]);
  doc.layers[0].ks = { ...doc.layers[0].ks, ...ks };
  return doc;
}

function layerMatrixAt(css: string, frame: number): number[] {
  const find = (n: SceneNode): SceneNode | undefined =>
    n.id === "m" ? n : n.children.map(find).find(Boolean);
  const node = find(buildSceneGraph(parse(css)))!;
  new AnimationScheduler().sampleNode(node, (frame / 30) * 1000);
  const g = computeLocalMatrix(node);
  return [g[0], g[1], g[2], g[3], g[4], g[5]];
}

test("static skew with a skew axis matches lottie-web's layer matrix", () => {
  const k = { p: [50, 40], a: [5, 7], s: [80, 120], r: 25, sk: 20, sa: 35 };
  const conv = new Converter();
  const css = conv.convert(
    skewedLayer({
      p: { a: 0, k: k.p },
      a: { a: 0, k: k.a },
      s: { a: 0, k: k.s },
      r: { a: 0, k: k.r },
      sk: { a: 0, k: k.sk },
      sa: { a: 0, k: k.sa },
    }),
  );
  expect(css).toContain("skewX(");
  expect(conv.warnings.some((w) => w.includes("skew"))).toBe(false);
  const want = lottieLayerMatrix(k);
  const have = layerMatrixAt(css, 0);
  for (let i = 0; i < 6; i++) expect(have[i]).toBeCloseTo(want[i], 3);
});

test("animated skew and rotation sample to lottie-web's matrix at keyframes", () => {
  const lin = { o: { x: [0], y: [0] }, i: { x: [1], y: [1] } };
  const css = new Converter().convert(
    skewedLayer({
      r: {
        a: 1,
        k: [
          { t: 0, s: [0], ...lin },
          { t: 30, s: [270] },
        ],
      },
      sk: {
        a: 1,
        k: [
          { t: 0, s: [0], ...lin },
          { t: 15, s: [30], ...lin },
          { t: 30, s: [-10] },
        ],
      },
      sa: { a: 0, k: 15 },
    }),
  );
  for (const [f, r, sk] of [
    [0, 0, 0],
    [15, 135, 30],
    [30, 270, -10],
  ]) {
    const want = lottieLayerMatrix({
      p: [50, 50],
      a: [0, 0],
      s: [100, 100],
      r,
      sk,
      sa: 15,
    });
    const have = layerMatrixAt(css, f);
    for (let i = 0; i < 6; i++) expect(have[i]).toBeCloseTo(want[i], 4);
  }
});

test("layer windows and time-offset floor to the ms, never past their frame", () => {
  const shape = (ind: number, ip: number, op: number) => ({
    ...stackLayer(ind, `L${ind}`, 0),
    ip,
    op,
  });
  const css = new Converter().convert({
    fr: 60,
    ip: 0,
    op: 400,
    w: 100,
    h: 100,
    assets: [{ id: "c", layers: [shape(1, 0, 400)] }],
    layers: [
      shape(1, 64, 106),
      {
        ty: 0,
        ind: 2,
        refId: "c",
        ip: 64,
        op: 400,
        st: 64,
        w: 100,
        h: 100,
        ks: {},
      },
    ],
  });
  expect(css).toContain("visible-from: 1.066s");
  expect(css).toContain("visible-until: 1.766s");
  expect(css).toContain("time-offset: 1.066s");
});

// --- audit fixes ---------------------------------------------------------

const KS0 = {
  r: { a: 0, k: 0 },
  p: { a: 0, k: [50, 50] },
  a: { a: 0, k: [0, 0] },
  s: { a: 0, k: [100, 100] },
  o: { a: 0, k: 100 },
};
const RECT = (x = 0, w = 40, extra: any = {}) => ({
  ty: "rc",
  p: { a: 0, k: [x, 0] },
  s: { a: 0, k: [w, w] },
  r: { a: 0, k: 0 },
  ...extra,
});
const FILL = (c = [1, 0, 0]) => ({
  ty: "fl",
  c: { a: 0, k: c },
  o: { a: 0, k: 100 },
});
const STROKE = (c = [0, 0, 1], w: any = { a: 0, k: 4 }, extra: any = {}) => ({
  ty: "st",
  c: { a: 0, k: c },
  o: { a: 0, k: 100 },
  w,
  ...extra,
});
const ANIM = (a: number, b: number, t0 = 0, t1 = 30) => ({
  a: 1,
  k: [
    { t: t0, s: [a], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
    { t: t1, s: [b] },
  ],
});
const shapeDoc = (shapes: any[], layer: any = {}, doc: any = {}) => ({
  v: "5",
  fr: 30,
  ip: 0,
  op: 30,
  w: 100,
  h: 100,
  layers: [
    { ty: 4, nm: "L", ind: 1, ip: 0, op: 30, st: 0, ks: KS0, shapes, ...layer },
  ],
  ...doc,
});
const convert = (doc: any) => {
  const c = new Converter();
  const css = c.convert(doc);
  return { css, warnings: c.warnings, blocked: [...c.blocked] };
};

/** The scene after a full RenderLoop walk at `ms` (time scoping, windows applied). */
function sceneAt(css: string, ms: number): SceneNode {
  const ast = parse(css);
  const renderer = new Proxy({} as Renderer, {
    get: (t, k) =>
      k === "getWidth" || k === "getHeight" ? () => 100 : () => {},
  });
  const loop = new RenderLoop(renderer, new AnimationScheduler());
  loop.setScene(buildSceneGraph(ast));
  loop.setSceneSize(100, 100);
  loop.setLoop(false);
  loop.seek(ms);
  return loop.getScene()!;
}
const findNode = (n: SceneNode, id: string): SceneNode | undefined =>
  n.id === id ? n : n.children.map((c) => findNode(c, id)).find(Boolean);

test("gradient fill opacity folds into stop alpha, static and animated", () => {
  const g = (o: any) => ({
    ty: "gf",
    t: 1,
    o,
    s: { a: 0, k: [0, 0] },
    e: { a: 0, k: [10, 0] },
    g: { p: 2, k: { a: 0, k: [0, 1, 0, 0, 1, 0, 0, 1] } },
  });
  const stat = convert(shapeDoc([RECT(), g({ a: 0, k: 50 })])).css;
  expect(stat).toContain("rgba(255, 0, 0, 0.5) 0%, rgba(0, 0, 255, 0.5) 100%");
  const anim = convert(shapeDoc([RECT(), g(ANIM(100, 0))])).css;
  expect(anim).toMatch(/0% \{ fill: linear-gradient\([^}]*#ff0000 0%/);
  expect(anim).toMatch(
    /100% \{ fill: linear-gradient\([^}]*rgba\(255, 0, 0, 0\) 0%/,
  );
});

test("gradient fill rule r:2 emits evenodd", () => {
  const css = convert(
    shapeDoc([
      RECT(),
      {
        ty: "gf",
        t: 1,
        r: 2,
        o: { a: 0, k: 100 },
        s: { a: 0, k: [0, 0] },
        e: { a: 0, k: [10, 0] },
        g: { p: 2, k: { a: 0, k: [0, 1, 0, 0, 1, 0, 0, 1] } },
      },
    ]),
  ).css;
  expect(css).toContain("fill-rule: evenodd");
});

test("animated stroke width (st and gs) emits a stroke-width channel", () => {
  const css = convert(shapeDoc([RECT(), STROKE([0, 0, 1], ANIM(2, 10))])).css;
  expect(css).toMatch(/0% \{ stroke-width: 2px; \}/);
  expect(css).toMatch(/100% \{ stroke-width: 10px; \}/);
  const gs = convert(
    shapeDoc([
      RECT(),
      {
        ty: "gs",
        t: 1,
        o: { a: 0, k: 100 },
        w: ANIM(1, 6),
        s: { a: 0, k: [0, 0] },
        e: { a: 0, k: [10, 0] },
        g: { p: 2, k: { a: 0, k: [0, 1, 0, 0, 1, 0, 0, 1] } },
      },
    ]),
  ).css;
  expect(gs).toMatch(/100% \{ stroke-width: 6px; \}/);
});

test("absent lc/lj default to round caps and joins (st and gs)", () => {
  const css = convert(shapeDoc([RECT(), STROKE()])).css;
  expect(css).toContain("stroke-linecap: round");
  expect(css).toContain("stroke-linejoin: round");
  const butt = convert(
    shapeDoc([RECT(), STROKE(undefined, undefined, { lc: 1, lj: 1 })]),
  ).css;
  expect(butt).not.toContain("stroke-linecap");
  expect(butt).not.toContain("stroke-linejoin");
});

test("a fill listed before its stroke paints over it (paint-order: stroke)", () => {
  expect(convert(shapeDoc([RECT(), FILL(), STROKE()])).css).toContain(
    "paint-order: stroke",
  );
  expect(convert(shapeDoc([RECT(), STROKE(), FILL()])).css).not.toContain(
    "paint-order",
  );
});

test("two strokes in one group emit two nodes, the first stroke on top", () => {
  const css = convert(
    shapeDoc([RECT(), STROKE([0, 0, 1]), STROKE([0, 1, 0], { a: 0, k: 8 })]),
  ).css;
  const blue = css.indexOf("stroke: #0000ff"),
    green = css.indexOf("stroke: #00ff00");
  expect(blue).toBeGreaterThan(0);
  expect(green).toBeGreaterThan(0);
  expect(green).toBeLessThan(blue);
});

test("a style paints only the shapes before it in its scope", () => {
  const css = convert(
    shapeDoc([RECT(-20, 20), FILL(), RECT(20, 20, { nm: "after" })]),
  ).css;
  const after = css.slice(css.indexOf("#after"));
  expect(after.slice(0, after.indexOf("}"))).toContain("fill: none");
  expect(css).toContain("fill: #ff0000");
  // A group before the fill inherits it; one after does not.
  const g = (nm: string) => ({
    ty: "gr",
    nm,
    it: [RECT(), { ...IDENTITY_TR }],
  });
  const gcss = convert(shapeDoc([g("pre"), FILL(), g("post")])).css;
  const block = (id: string) => {
    const s = gcss.slice(gcss.indexOf(`#${id} {`));
    return s.slice(0, s.indexOf("}"));
  };
  expect(block("pre")).toContain("fill: #ff0000");
  expect(block("post")).toContain("fill: none");
});

test("a hidden layer paints nothing but still parents and mattes", () => {
  const layer = (ind: number, nm: string, extra: any = {}) => ({
    ty: 4,
    nm,
    ind,
    ip: 0,
    op: 30,
    st: 0,
    ks: KS0,
    shapes: [RECT(), FILL()],
    ...extra,
  });
  const { css } = convert({
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [
      layer(1, "child", { parent: 2 }),
      layer(2, "hid", { hd: true }),
      layer(3, "matte", { hd: true, td: 1 }),
      layer(4, "content", { tt: 1 }),
    ],
  });
  const hid = css.slice(css.indexOf("#hid {"));
  expect(hid).toContain("transform: translate(50px, 50px)");
  expect(hid).toContain("#child");
  const hidRule = parse(css).rules.find((r) => r.selector.name === "hid")!;
  expect(hidRule.children.map((r) => r.selector.name)).toEqual(["child"]);
  expect(css).toContain("mask: #matte alpha");
  expect(css).toContain("#matte-s0");
});

test("layer blend modes map to mix-blend-mode; Add is plus-lighter, Hard Mix warns", () => {
  expect(convert(shapeDoc([RECT(), FILL()], { bm: 3 })).css).toContain(
    "mix-blend-mode: overlay",
  );
  const add = convert(shapeDoc([RECT(), FILL()], { bm: 16 }));
  expect(add.css).toContain("mix-blend-mode: plus-lighter");
  expect(add.warnings).toEqual([]);
  const mix = convert(shapeDoc([RECT(), FILL()], { bm: 17 }));
  expect(mix.css).not.toContain("mix-blend-mode");
  expect(mix.warnings.some((w) => w.includes("bm:17"))).toBe(true);
});

test("tt:0 is no matte: not blocked, and the layer above still paints", () => {
  const layer = (ind: number, nm: string, extra: any = {}) => ({
    ty: 4,
    nm,
    ind,
    ip: 0,
    op: 30,
    st: 0,
    ks: KS0,
    shapes: [RECT(), FILL()],
    ...extra,
  });
  const { css, blocked } = convert({
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    layers: [layer(1, "above"), layer(2, "below", { tt: 0 })],
  });
  expect(blocked).toEqual([]);
  expect(css).not.toContain("mask:");
  expect(css).toContain("#above-s0");
});

const rotLayer = (extra: any = {}, kfs = ANIM(0, 90, 60, 90)) => ({
  ty: 4,
  nm: "L",
  ind: 1,
  ip: 60,
  op: 90,
  st: 0,
  ks: { ...KS0, r: kfs },
  shapes: [RECT(), FILL()],
  ...extra,
});

test("root ip != 0: windows, delays and timing share one clock", () => {
  const css = convert({
    fr: 30,
    ip: 30,
    op: 120,
    w: 100,
    h: 100,
    layers: [rotLayer({ op: 80 })],
  }).css;
  // Root frame f is scene time (f - 30) / 30.
  expect(findNode(sceneAt(css, 500), "L")!.hidden).toBe(true);
  const at = (f: number) =>
    findNode(sceneAt(css, ((f - 30) / 30) * 1000), "L")!;
  expect(at(60).hidden).toBe(false);
  expect(at(75).transform.rotate).toBeCloseTo(45, 1);
  expect(at(79).hidden).toBe(false);
  expect(at(81).hidden).toBe(true);
});

test("root ip != 0 inside a precomp: st, sr and time remap", () => {
  const pc = (extra: any) => ({
    fr: 30,
    ip: 30,
    op: 200,
    w: 100,
    h: 100,
    assets: [
      { id: "c", layers: [rotLayer({ ip: 10, op: 200 }, ANIM(0, 90, 0, 60))] },
    ],
    layers: [
      {
        ty: 0,
        nm: "P",
        ind: 2,
        refId: "c",
        ip: 0,
        op: 200,
        w: 100,
        h: 100,
        ks: {},
        ...extra,
      },
    ],
  });
  const rotAt = (css: string, f: number) =>
    findNode(sceneAt(css, ((f - 30) / 30) * 1000), "L")!;
  // st 30: asset frame = root frame - 30.
  const st = convert(pc({ st: 30 })).css;
  expect(rotAt(st, 60).transform.rotate).toBeCloseTo(45, 1);
  expect(rotAt(st, 39).hidden).toBe(true);
  expect(rotAt(st, 41).hidden).toBe(false);
  // sr 2: asset frame = (root frame - st) / 2.
  const sr = convert(pc({ st: 0, sr: 2 })).css;
  expect(rotAt(sr, 60).transform.rotate).toBeCloseTo(45, 1);
  // tm: root frames 30..90 remap to asset seconds 0..2.
  const tm = convert(pc({ st: 30, tm: ANIM(0, 2, 30, 90) })).css;
  expect(rotAt(tm, 60).transform.rotate).toBeCloseTo(45, 1);
});

test("two keyframes at the same time jump instantly", () => {
  const o = {
    a: 1,
    k: [
      { t: 0, s: [100], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
      { t: 15, s: [50], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
      { t: 15, s: [0], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
      { t: 30, s: [100] },
    ],
  };
  const css = convert(shapeDoc([RECT(), FILL()], { ks: { ...KS0, o } })).css;
  const opAt = (f: number) => {
    const n = findNode(buildSceneGraph(parse(css)), "L")!;
    new AnimationScheduler().sampleNode(n, (f / 30) * 1000);
    return n.opacity;
  };
  expect(opAt(14.9)).toBeCloseTo(50.33 / 100, 2);
  expect(opAt(15)).toBeCloseTo(0, 2);
  expect(opAt(22.5)).toBeCloseTo(0.5, 2);
});

/** Signed shoelace area over the endpoints of the `k`-th subpath of a `d`. */
function subpathArea(d: string, k: number): number {
  const sub = d.split("M").filter(Boolean)[k];
  const nums = sub.replace(/[A-Z]/g, " ").trim().split(/\s+/).map(Number);
  const pts: number[][] = [[nums[0], nums[1]]];
  const cmds = sub.trim().split(/(?=[LCZ])/);
  for (const c of cmds.slice(1)) {
    const v = c.slice(1).trim().split(/\s+/).map(Number);
    if (v.length >= 2) pts.push(v.slice(-2));
  }
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i],
      [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

test("d:3 reverses rect and polystar winding in merged paths; absent d unchanged", () => {
  const css = convert(
    shapeDoc([RECT(0, 60), RECT(0, 20, { d: 3 }), FILL()]),
  ).css;
  const d = css.match(/d: '([^']+)'/)![1];
  expect(Math.sign(subpathArea(d, 0))).toBe(-Math.sign(subpathArea(d, 1)));
  const same = convert(shapeDoc([RECT(0, 60), RECT(0, 20), FILL()])).css;
  const d2 = same.match(/d: '([^']+)'/)![1];
  expect(Math.sign(subpathArea(d2, 0))).toBe(Math.sign(subpathArea(d2, 1)));
  const star = (extra: any) => ({
    ty: "sr",
    sy: 2,
    pt: { a: 0, k: 5 },
    p: { a: 0, k: [0, 0] },
    r: { a: 0, k: 20 },
    or: { a: 0, k: 10 },
    os: { a: 0, k: 0 },
    ...extra,
  });
  const s = convert(shapeDoc([RECT(0, 60), star({ d: 3 }), FILL()])).css;
  const ds = s.match(/d: '([^']+)'/)![1];
  expect(Math.sign(subpathArea(ds, 0))).toBe(-Math.sign(subpathArea(ds, 1)));
});

test("group transform skew axis (sa) is honoured like a layer's", () => {
  const sk = { sk: { a: 0, k: 30 }, sa: { a: 0, k: 45 } };
  const layer = convert(
    shapeDoc([RECT(), FILL()], { ks: { ...KS0, ...sk } }),
  ).css;
  const group = convert(
    shapeDoc([
      { ty: "gr", nm: "g", it: [RECT(), FILL(), { ...IDENTITY_TR, ...sk }] },
    ]),
  ).css;
  const tf = (css: string, id: string) =>
    css.slice(css.indexOf(`#${id} {`)).match(/transform: ([^;]+);/)![1];
  expect(tf(group, "g").replace(/translate\([^)]*\) ?/, "")).toBe(
    tf(layer, "L").replace(/translate\([^)]*\) ?/, ""),
  );
  expect(tf(group, "g")).toContain("skewX");
});

test("animated rect roundness drives rx/ry keyframes", () => {
  const css = convert(shapeDoc([RECT(0, 40, { r: ANIM(0, 10) }), FILL()])).css;
  expect(css).toMatch(/100% \{ rx: 10px; ry: 10px; \}/);
});

test("unsupported layer/text features warn instead of dropping silently", () => {
  const w = (doc: any, re: RegExp) =>
    expect(convert(doc).warnings.some((x) => re.test(x))).toBe(true);
  const animP = {
    ...KS0,
    p: {
      a: 1,
      k: [
        { t: 0, s: [0, 0] },
        { t: 30, s: [50, 50] },
      ],
    },
  };
  const ao = convert(shapeDoc([RECT(), FILL()], { ao: 1, ks: animP }));
  expect(ao.warnings).toEqual([]);
  expect(ao.css).toContain("offset-rotate: auto");
  const splitP = {
    ...KS0,
    p: { s: true, x: ANIM(0, 50, 0, 30), y: ANIM(0, 50, 0, 20) },
  };
  w(shapeDoc([RECT(), FILL()], { ao: 1, ks: splitP }), /auto-orient/);
  expect(convert(shapeDoc([RECT(), FILL()], { ao: 1 })).warnings).toEqual([]);
  w(shapeDoc([RECT(), FILL()], { sy: [{ ty: 1 }] }), /layer styles/);
  w(
    shapeDoc([RECT(), FILL()], {
      ef: [
        {
          ty: 29,
          ef: [
            { nm: "Blurriness", v: { a: 0, k: 10 } },
            { nm: "Blur Dimensions", v: { a: 0, k: 2 } },
          ],
        },
      ],
    }),
    /one-axis Gaussian Blur/,
  );
  const fonts = {
    list: [
      { fName: "F", fFamily: "Arial", fStyle: "Bold Italic", fWeight: "" },
    ],
  };
  const text = (s: any) =>
    textComp({ s: 20, f: "F", t: "Hi", fc: [1, 0, 0], ...s }, {}, fonts);
  const t1 = convert(text({ ca: 1, sz: [80, 40], ps: [0, 0], j: 3 }));
  expect(t1.css).toContain('content: "HI"');
  expect(t1.css).toContain("font-weight: 700");
  expect(t1.css).toContain("font-style: italic");
  for (const re of [/text box/, /justified/])
    expect(t1.warnings.some((x) => re.test(x))).toBe(true);
  expect(t1.warnings.some((x) => /italic/.test(x))).toBe(false);
  w(text({ ca: 2 }), /small caps/);
});

test("comp length becomes :root duration, so windows and static tails loop at op", () => {
  const win = (ind: number, nm: string, ip: number, op: number) => ({
    ty: 4,
    nm,
    ind,
    ip,
    op,
    st: 0,
    ks: KS0,
    shapes: [RECT(), FILL()],
  });
  const css = convert({
    fr: 30,
    ip: 0,
    op: 60,
    w: 100,
    h: 100,
    layers: [win(1, "a", 0, 30), win(2, "b", 30, 60)],
  }).css;
  expect(computeSceneDuration(buildSceneGraph(parse(css)))).toBe(2000);
  // Looping playback wraps at op: 2.5s shows the [0, 30) layer again.
  const renderer = new Proxy({} as Renderer, {
    get: (t, k) =>
      k === "getWidth" || k === "getHeight" ? () => 100 : () => {},
  });
  const loop = new RenderLoop(renderer, new AnimationScheduler());
  loop.setScene(buildSceneGraph(parse(css)));
  loop.setSceneSize(100, 100);
  loop.setLoop(true);
  loop.seek(2500);
  expect(findNode(loop.getScene()!, "a")!.hidden).toBe(false);
  expect(findNode(loop.getScene()!, "b")!.hidden).toBe(true);
  for (const [file, frames] of [
    ["Shapes.json", 386],
    ["lottie-logo.json", 179],
  ] as const) {
    const doc = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../examples/lottie", file),
        "utf8",
      ),
    );
    const ms = computeSceneDuration(buildSceneGraph(parse(convert(doc).css)));
    expect(Math.abs(ms - (frames / doc.fr) * 1000)).toBeLessThanOrEqual(1);
  }
});

test("a segment crossing op keeps its whole curve, overshoot included", () => {
  const bz = [0.3, 1.8, 0.7, 1];
  const kfs = [
    { t: 0, s: [0, 0], o: { x: bz[0], y: bz[1] }, i: { x: bz[2], y: bz[3] } },
    { t: 60, s: [100, 0] },
  ];
  const css = new Converter().convert(posComp(kfs, 0, 30));
  for (const f of [10, 20, 29])
    expect(xAt(css, "m", f)).toBeCloseTo(100 * lottieEase(bz, f / 60), 1);
});

test("auto-orient follows the position path tangent and keeps the anchor on the path", () => {
  const LIN = { o: { x: [0], y: [0] }, i: { x: [1], y: [1] } };
  const curved = [
    { t: 0, s: [10, 80], to: [30, -60], ti: [-20, 40], ...LIN },
    { t: 15, s: [60, 20], to: [20, -40], ti: [0, -30], ...LIN },
    { t: 30, s: [90, 70] },
  ];
  const straight = [
    { t: 0, s: [10, 80], ...LIN },
    { t: 15, s: [60, 20], ...LIN },
    { t: 30, s: [90, 70] },
  ];
  const ctrl = (k: any[], j: number) => {
    const a = k[j].s,
      b = k[j + 1].s,
      to = k[j].to ?? [0, 0],
      ti = k[j].ti ?? [0, 0];
    return [a, [a[0] + to[0], a[1] + to[1]], [b[0] + ti[0], b[1] + ti[1]], b];
  };
  const bez = (c: number[][], u: number) =>
    [0, 1].map(
      (i) =>
        (1 - u) ** 3 * c[0][i] +
        3 * (1 - u) ** 2 * u * c[1][i] +
        3 * (1 - u) * u * u * c[2][i] +
        u ** 3 * c[3][i],
    );
  for (const [kfs, r] of [
    [curved, { a: 0, k: 25 }],
    [straight, ANIM(0, 90, 0, 30)],
  ] as const) {
    const pts: number[][] = [];
    for (let j = 0; j < kfs.length - 1; j++)
      for (let i = 0; i <= 400; i++)
        pts.push(bez(ctrl(kfs as any[], j), i / 400));
    const { css, warnings } = convert(
      shapeDoc([RECT(), FILL()], {
        ao: 1,
        ks: { ...KS0, a: { a: 0, k: [10, 5] }, r, p: { a: 1, k: kfs } },
      }),
    );
    expect(warnings.some((w) => w.includes("auto-orient"))).toBe(false);
    expect(css).toContain("offset-rotate: auto");
    for (const f of [0, 4, 9, 14, 16, 22, 29]) {
      const node = findNode(sceneAt(css, (f / 30) * 1000), "L")!;
      const m = computeLocalMatrix(node);
      // The anchor (10, 5) lands on the path.
      const px = m[0] * 10 + m[1] * 5 + m[2],
        py = m[3] * 10 + m[4] * 5 + m[5];
      let best = 0,
        bd = Infinity;
      pts.forEach((q, i) => {
        const d = Math.hypot(q[0] - px, q[1] - py);
        if (d < bd) (bd = d), (best = i);
      });
      expect(bd).toBeLessThan(0.5);
      // Heading minus own rotation equals the path tangent there.
      const q0 = pts[Math.max(best - 2, 0)],
        q1 = pts[Math.min(best + 2, pts.length - 1)];
      const tangent = Math.atan2(q1[1] - q0[1], q1[0] - q0[0]);
      const rot = (node.transform.rotate * Math.PI) / 180;
      const heading = Math.atan2(m[3], m[0]) - rot;
      const diff = Math.atan2(
        Math.sin(heading - tangent),
        Math.cos(heading - tangent),
      );
      expect(Math.abs(diff)).toBeLessThan(0.05);
    }
  }
});

test("animated polystar points and roundness emit channels; polygons skip inner ones", () => {
  const sr = (sy: number) => ({
    ty: "sr",
    nm: "S",
    sy,
    pt: ANIM(3, 8),
    p: { a: 0, k: [0, 0] },
    r: { a: 0, k: 0 },
    or: { a: 0, k: 20 },
    ir: { a: 0, k: 10 },
    os: ANIM(0, 50),
    is: ANIM(0, 40),
  });
  const star = convert(shapeDoc([sr(1), FILL()]));
  expect(star.warnings.some((w) => w.includes("polystar"))).toBe(false);
  const sd = findNode(sceneAt(star.css, 500), "S")!.shapeData as any;
  expect(sd.sides).toBeCloseTo(5.5, 1);
  expect(sd.outerRoundness).toBeCloseTo(25, 1);
  expect(sd.innerRoundness).toBeCloseTo(20, 1);
  // The static decls hold the same scale as the keyframes.
  const sd0 = findNode(sceneAt(star.css, 0), "S")!.shapeData as any;
  expect([sd0.sides, sd0.outerRoundness, sd0.innerRoundness]).toEqual([
    3, 0, 0,
  ]);
  const poly = convert(shapeDoc([sr(2), FILL()])).css;
  expect(poly).not.toContain("inner-roundness");
  const pd = findNode(sceneAt(poly, 500), "S")!.shapeData as any;
  expect(pd.type).toBe("polygon");
  expect(pd.sides).toBeCloseTo(5.5, 1);
});

test("a precomp layer's own transform and parented children stay on the parent clock", () => {
  const doc = (extra: any, withChild = false) => ({
    fr: 30,
    ip: 0,
    op: 90,
    w: 100,
    h: 100,
    assets: [
      { id: "c", layers: [rotLayer({ ip: 0, op: 200 }, { a: 0, k: 0 })] },
    ],
    layers: [
      ...(withChild
        ? [
            {
              ...rotLayer({ ip: 0, op: 90 }, ANIM(0, 90, 0, 60)),
              nm: "K",
              ind: 3,
              parent: 2,
            },
          ]
        : []),
      {
        ty: 0,
        nm: "P",
        ind: 2,
        refId: "c",
        ip: 0,
        op: 90,
        w: 100,
        h: 100,
        ks: { ...KS0, r: ANIM(0, 60, 0, 60) },
        ...extra,
      },
    ],
  });
  const at = (css: string, id: string, f: number) =>
    findNode(sceneAt(css, (f / 30) * 1000), id)!;
  for (const extra of [
    { st: 30 },
    { sr: 2 },
    { st: 30, tm: ANIM(0, 1, 30, 60) },
  ]) {
    const css = convert(doc(extra)).css;
    // Layer keyframes are in parent frames: rotation 30deg at parent frame 30.
    expect(at(css, "P", 30).transform.rotate).toBeCloseTo(30, 1);
    const kid = convert(doc(extra, true)).css;
    expect(at(kid, "P", 30).transform.rotate).toBeCloseTo(30, 1);
    expect(at(kid, "K", 30).transform.rotate).toBeCloseTo(45, 1);
  }
});

test("an outer fill paints under a nested group that has its own fill", () => {
  const half = { ...FILL([1, 0, 0]), o: { a: 0, k: 50 } };
  const G = {
    ty: "gr",
    nm: "G",
    it: [RECT(), half, { ...IDENTITY_TR, p: { a: 0, k: [10, 0] } }],
  };
  const { css } = convert(shapeDoc([G, FILL([0, 0, 1])]));
  const scene = sceneAt(css, 0);
  const L = findNode(scene, "L")!;
  const order = childrenInPaintOrder(L).map((n) => n.id);
  // The blue copy sits behind the group, under the group's translate.
  expect(order).toEqual(["G-under-xf", "G"]);
  expect(css).toMatch(/#L-G-under \{[^}]*fill: #0000ff/);
  expect(findNode(scene, "G-under-xf")!.transform.translateX).toBe(10);
  // No outer fill below the group: nothing extra.
  expect(convert(shapeDoc([G])).css).not.toContain("-under");
});

test("auto-orient on straight keyframes with overshooting easing keeps the exact translate and warns", () => {
  const bz = [0.3, 1.8, 0.7, 1];
  const E = { o: { x: [bz[0]], y: [bz[1]] }, i: { x: [bz[2]], y: [bz[3]] } };
  const kfs = [
    { t: 0, s: [10, 50], ...E },
    { t: 30, s: [60, 50], ...E },
    { t: 60, s: [60, 90] },
  ];
  const { css, warnings } = convert(
    shapeDoc(
      [RECT(), FILL()],
      { ao: 1, op: 60, ks: { ...KS0, p: { a: 1, k: kfs } } },
      { op: 60 },
    ),
  );
  expect(css).not.toContain("offset-path");
  expect(warnings.some((w) => w.includes("auto-orient"))).toBe(true);
  const m = computeLocalMatrix(findNode(sceneAt(css, 500), "L")!);
  expect(m[2]).toBeCloseTo(10 + 50 * lottieEase(bz, 0.5), 1);
});

// --- layer masks (masksProperties) through a real RenderLoop -----------------

/** Alpha at comp points after one frame: paints source-over, compositeMask multiplies by (inverted) coverage. */
function coverageAt(css: string, pts: number[][], ms = 0): number[] {
  return pts.map(([px, py]) => {
    const stack = [0];
    let m = [1, 0, 0, 0, 1, 0];
    const saved: number[][] = [];
    let alpha = 1;
    let filled = false;
    let rule = "nonzero";
    const over = (s: number) => {
      const c = stack[stack.length - 1];
      stack[stack.length - 1] = c + s - c * s;
    };
    // Probe point in the current local space (inverse of the 2x3 transform).
    const local = () => {
      const [a, c, e, b, d, f] = m;
      const det = a * d - b * c;
      const x = px - e,
        y = py - f;
      return [(d * x - c * y) / det, (a * y - b * x) / det];
    };
    const inPoly = (polys: number[][][]) => {
      const [x, y] = local();
      let w = 0;
      for (const poly of polys)
        for (let i = 0; i < poly.length; i++) {
          const [x0, y0] = poly[i],
            [x1, y1] = poly[(i + 1) % poly.length];
          const side = (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0);
          if (y0 <= y && y1 > y && side > 0) w++;
          else if (y1 <= y && y0 > y && side < 0) w--;
        }
      return rule === "evenodd" ? w % 2 !== 0 : w !== 0;
    };
    const paint = (polys: number[][][]) => {
      if (filled && inPoly(polys)) over(alpha);
    };
    const r: any = {
      getWidth: () => 100,
      getHeight: () => 100,
      save: () => saved.push(m),
      restore: () => {
        m = saved.pop() ?? m;
      },
      setTransform: (t: number[]) => {
        m = t.slice(0, 6);
      },
      transform: (t: number[]) => {
        const [a, c, e, b, d, f] = m;
        m = [
          a * t[0] + c * t[3],
          a * t[1] + c * t[4],
          a * t[2] + c * t[5] + e,
          b * t[0] + d * t[3],
          b * t[1] + d * t[4],
          b * t[2] + d * t[5] + f,
        ];
      },
      setOpacity: (a: number) => {
        alpha = a;
      },
      setFill: (c: unknown) => {
        filled = c != null;
      },
      setFillRule: (f: string) => {
        rule = f;
      },
      drawRect: (x: number, y: number, w: number, h: number) =>
        paint([
          [
            [x, y],
            [x + w, y],
            [x + w, y + h],
            [x, y + h],
          ],
        ]),
      drawPath: (cmds: any[]) => {
        const polys: number[][][] = [];
        let cur: number[][] = [];
        let last = [0, 0];
        for (const c of cmds) {
          if (c.type === "M") {
            if (cur.length) polys.push(cur);
            cur = [];
          }
          if (c.type === "Z") continue;
          last = [c.x ?? last[0], c.y ?? last[1]];
          cur.push(last);
        }
        if (cur.length) polys.push(cur);
        paint(polys);
      },
      compositeMask: (mode: string, content: () => void, mask: () => void) => {
        stack.push(0);
        content();
        const c = stack.pop()!;
        stack.push(0);
        mask();
        const k = stack.pop()!;
        over(c * (mode.endsWith("invert") ? 1 - k : k));
      },
    };
    const renderer = new Proxy(r, {
      get: (t, k: string) =>
        k in t
          ? t[k]
          : /^(composite|cache|supports|filtersUse|beginNode|endNode|when)/.test(
                k,
              )
            ? undefined
            : () => {},
    }) as Renderer;
    const loop = new RenderLoop(renderer, new AnimationScheduler());
    loop.setScene(buildSceneGraph(parse(css)));
    loop.setSceneSize(100, 100);
    loop.setLoop(false);
    loop.seek(ms);
    return Math.round(stack[0] * 1000) / 1000;
  });
}

/** A rectangular Lottie mask over layer-space [x0, y0]..[x1, y1]. */
const rectMask = (
  mode: string,
  [x0, y0, x1, y1]: number[],
  extra: Record<string, unknown> = {},
) => ({
  mode,
  inv: false,
  o: { a: 0, k: 100 },
  x: { a: 0, k: 0 },
  pt: {
    a: 0,
    k: {
      c: true,
      v: [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ],
      i: [
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
      ],
      o: [
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
      ],
    },
  },
  ...extra,
});

const RED_80 = [
  {
    ty: "rc",
    p: { a: 0, k: [0, 0] },
    s: { a: 0, k: [80, 80] },
    r: { a: 0, k: 0 },
  },
  { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 100 } },
];
// Comp-space probes along y=50 (layer origin at 50,50, content spans 10..90).
const PROBE_X = [5, 15, 35, 45, 55, 65, 85, 95];
const probes = (y = 50) => PROBE_X.map((x) => [x, y]);

/** Lottie's in-order mask fold at a layer-space point (spec helpers/#mask; first s/i starts from full). */
function lottieFold(masks: any[], x: number, y: number): number {
  let cov: number | null = null;
  for (const m of masks) {
    if (m.mode === "n") continue;
    const [[x0, y0], , [x1, y1]] = m.pt.k.v;
    const p = x >= x0 && x <= x1 && y >= y0 && y <= y1 ? 1 : 0;
    const c = (m.inv ? 1 - p : p) * (m.o.k / 100);
    const C: number = cov ?? (m.mode === "a" ? 0 : 1);
    cov = m.mode === "s" ? C * (1 - c) : m.mode === "i" ? C * c : C + c - C * c;
  }
  return cov ?? 1;
}

/** Expected alpha per probe: content (80x80 at the centre) times the Lottie fold. */
const expected = (masks: any[], y = 50, scale = 1) =>
  probes(y).map(([x, yy]) => {
    const lx = x - 50,
      ly = yy - 50;
    const inside = Math.abs(lx) < 40 && Math.abs(ly) < 40 ? 1 : 0;
    return Math.round(inside * scale * lottieFold(masks, lx, ly) * 1000) / 1000;
  });

const maskCases: [string, any[]][] = [
  [
    "add + subtract",
    [rectMask("a", [-40, -40, 40, 40]), rectMask("s", [-10, -10, 10, 10])],
  ],
  [
    "add + intersect",
    [rectMask("a", [-40, -40, 0, 40]), rectMask("i", [-20, -40, 40, 40])],
  ],
  ["lone subtract", [rectMask("s", [-10, -10, 10, 10])]],
  ["lone intersect", [rectMask("i", [-10, -10, 10, 10])]],
  ["inverted add", [rectMask("a", [-10, -10, 10, 10], { inv: true })]],
  ["opacity 50", [rectMask("a", [-20, -40, 20, 40], { o: { a: 0, k: 50 } })]],
  [
    "inverted add at opacity 50",
    [rectMask("a", [-20, -40, 20, 40], { inv: true, o: { a: 0, k: 50 } })],
  ],
  [
    "inverted subtract at opacity 50",
    [
      rectMask("a", [-40, -40, 40, 40]),
      rectMask("s", [-20, -40, 20, 40], { inv: true, o: { a: 0, k: 50 } }),
    ],
  ],
  [
    "add, subtract, intersect",
    [
      rectMask("a", [-40, -40, 20, 40]),
      rectMask("s", [-25, -40, -2, 40]),
      rectMask("i", [-30, -40, 40, 40]),
    ],
  ],
  [
    "none is skipped, subtract after it",
    [rectMask("n", [-40, -40, 40, 40]), rectMask("s", [0, -40, 40, 40])],
  ],
];

for (const [name, masks] of maskCases)
  test(`layer mask fold matches Lottie: ${name}`, () => {
    const { css, blocked } = convert(shapeLayer(RED_80, masks));
    expect(blocked).toEqual([]);
    expect(css).toContain("mask:");
    expect(css).not.toContain("clip-path");
    expect(coverageAt(css, probes())).toEqual(expected(masks));
  });

test("layer mask: subtract maps to an inverted intersect, list reversed (fx/11)", () => {
  const masks = [
    rectMask("a", [-40, -40, 40, 40]),
    rectMask("s", [-10, -10, 10, 10]),
    rectMask("i", [-30, -30, 30, 30]),
  ];
  const { css } = convert(shapeLayer(RED_80, masks));
  expect(css).toContain("mask: #mask-3, #mask-2 alpha-invert, #mask-1;");
  expect(css).toContain("mask-composite: intersect, intersect;");
});

test("layer mask: layer opacity applies once, not again through the sources", () => {
  const masks = [
    rectMask("a", [-40, -40, 40, 40]),
    rectMask("s", [-10, -10, 10, 10]),
  ];
  const doc = shapeLayer(RED_80, masks);
  doc.layers[0].ks.o = { a: 0, k: 50 };
  const { css } = convert(doc);
  expect(coverageAt(css, probes())).toEqual(expected(masks, 50, 0.5));
});

test("layer mask: animated path and animated opacity drive the sources", () => {
  const hole = rectMask("s", [-10, -10, 10, 10]);
  const moved = rectMask("s", [10, -10, 30, 10]);
  hole.pt = {
    a: 1,
    k: [
      { t: 0, s: [hole.pt.k], o: { x: 0, y: 0 }, i: { x: 1, y: 1 } },
      { t: 30, s: [moved.pt.k] },
    ],
  } as any;
  const fade = rectMask("a", [-40, -40, 40, 40], {
    inv: false,
    o: {
      a: 1,
      k: [
        { t: 0, s: [100], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
        { t: 30, s: [0] },
      ],
    },
  });
  const { css, blocked } = convert(shapeLayer(RED_80, [fade, hole]));
  expect(blocked).toEqual([]);
  // Frame 0: hole at the centre, full opacity.
  expect(
    coverageAt(
      css,
      [
        [50, 50],
        [70, 50],
        [30, 50],
      ],
      0,
    ),
  ).toEqual([0, 1, 1]);
  // Frame 15: hole spans 0..20 (layer), opacity 0.5.
  expect(
    coverageAt(
      css,
      [
        [48, 50],
        [55, 50],
        [75, 50],
        [30, 50],
      ],
      500,
    ),
  ).toEqual([0.5, 0, 0.5, 0.5]);
});

test("layer mask + track matte on the same layer: both multiply, neither clobbers the other", () => {
  const masks = [
    rectMask("a", [-40, -40, 40, 40]),
    rectMask("s", [-10, -10, 10, 10]),
  ];
  const content = shapeLayer(RED_80, masks).layers[0];
  const matte = {
    ...shapeLayer([
      {
        ty: "rc",
        p: { a: 0, k: [-20, 0] },
        s: { a: 0, k: [40, 100] },
        r: { a: 0, k: 0 },
      },
      { ty: "fl", c: { a: 0, k: [1, 1, 1] }, o: { a: 0, k: 100 } },
    ]).layers[0],
    nm: "matte",
    ind: 1,
    td: 1,
  };
  const doc = {
    ...shapeLayer([]),
    layers: [matte, { ...content, ind: 2, tt: 1 }],
  };
  const { css, blocked } = convert(doc);
  expect(blocked).toEqual([]);
  // Matte keeps layer x in [-40, 0]; the subtract cuts [-10, 10].
  expect(coverageAt(css, probes())).toEqual(
    PROBE_X.map((x) => (x > 10 && x < 40 ? 1 : 0)),
  );
});

test("layer mask on a precomp masks its content, not its transform-parented children", () => {
  const inner = shapeLayer(RED_80).layers[0];
  const child = {
    ...shapeLayer([
      {
        ty: "rc",
        p: { a: 0, k: [0, 0] },
        s: { a: 0, k: [10, 10] },
        r: { a: 0, k: 0 },
      },
      { ty: "fl", c: { a: 0, k: [0, 0, 1] }, o: { a: 0, k: 100 } },
    ]).layers[0],
    nm: "child",
    ind: 2,
    parent: 1,
    ks: { ...inner.ks, p: { a: 0, k: [30, 20] } },
  };
  const masks = [rectMask("s", [0, 0, 50, 100])];
  const doc = {
    ...shapeLayer([]),
    assets: [{ id: "c", w: 100, h: 100, layers: [inner] }],
    layers: [
      child,
      {
        ty: 0,
        nm: "pre",
        ind: 1,
        refId: "c",
        w: 100,
        h: 100,
        ip: 0,
        op: 30,
        st: 0,
        ks: {
          r: { a: 0, k: 0 },
          p: { a: 0, k: [50, 50] },
          a: { a: 0, k: [50, 50] },
          s: { a: 0, k: [100, 100] },
          o: { a: 0, k: 100 },
        },
        masksProperties: masks,
      },
    ],
  };
  const { css, blocked } = convert(doc);
  expect(blocked).toEqual([]);
  // Content (comp 10..90) survives only right of x=50; the child (25..35, 15..25) sits in the cut and still paints.
  expect(coverageAt(css, probes())).toEqual([0, 0, 0, 0, 1, 1, 1, 0]);
  expect(
    coverageAt(css, [
      [30, 20],
      [30, 40],
    ]),
  ).toEqual([1, 0]);
});

test("all-add masks keep the union clip-path, byte for byte", () => {
  const masks = [
    rectMask("a", [-40, -40, 0, 0]),
    rectMask("a", [0, 0, 40, 40]),
  ];
  const { css } = convert(shapeLayer(RED_80, masks));
  expect(css).not.toContain("mask:");
  expect(absPaths(css)).toContain(
    "clip-path: path('M -40 -40 C -40 -40 0 -40 0 -40 C 0 -40 0 0 0 0 C 0 0 -40 0 -40 0 C -40 0 -40 -40 -40 -40 Z') path('M 0 0 C 0 0 40 0 40 0 C 40 0 40 40 40 40 C 40 40 0 40 0 40 C 0 40 0 0 0 0 Z');",
  );
});

test("mask modes l/d/f warn and map to add/intersect/exclude", () => {
  const masks = [
    rectMask("a", [-40, -40, 40, 40]),
    rectMask("d", [-20, -40, 40, 40]),
    rectMask("f", [0, -40, 20, 40]),
  ];
  const { css, warnings } = convert(shapeLayer(RED_80, masks));
  expect(css).toContain("mask-composite: exclude, intersect;");
  expect(warnings.some((w) => w.includes("mask mode 'd'"))).toBe(true);
  // a∩d = [-20, 40]; xor f [0, 20] -> [-20, 0) ∪ (20, 40].
  expect(coverageAt(css, probes())).toEqual([0, 0, 1, 1, 0, 0, 1, 0]);
});

test("layer mask on a solid: the rect is masked, its animated opacity kept", () => {
  const doc = shapeLayer([], [rectMask("s", [30, 0, 50, 80])]);
  Object.assign(doc.layers[0], {
    ty: 1,
    sw: 80,
    sh: 80,
    sc: "#ff0000",
    shapes: undefined,
    ks: {
      ...doc.layers[0].ks,
      a: { a: 0, k: [40, 40] },
      o: {
        a: 1,
        k: [
          { t: 0, s: [100], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
          { t: 30, s: [0] },
        ],
      },
    },
  });
  const { css, blocked } = convert(doc);
  expect(blocked).toEqual([]);
  // Solid spans comp 10..90; the subtract cuts layer x 30..50 = comp 40..60.
  expect(
    coverageAt(
      css,
      [
        [35, 50],
        [50, 50],
        [65, 50],
      ],
      0,
    ),
  ).toEqual([1, 0, 1]);
  expect(
    coverageAt(
      css,
      [
        [35, 50],
        [50, 50],
      ],
      500,
    ),
  ).toEqual([0.5, 0]);
});

/** A precomp layer (asset `c` = the 80x80 red rect) at the comp centre. */
const precompLayer = (extra: Record<string, unknown> = {}) => ({
  ty: 0,
  nm: "pre",
  ind: 1,
  refId: "c",
  w: 100,
  h: 100,
  ip: 0,
  op: 30,
  st: 0,
  ks: {
    r: { a: 0, k: 0 },
    p: { a: 0, k: [50, 50] },
    a: { a: 0, k: [50, 50] },
    s: { a: 0, k: [100, 100] },
    o: { a: 0, k: 100 },
  },
  ...extra,
});
const PRE_ASSETS = [
  { id: "c", w: 100, h: 100, layers: [shapeLayer(RED_80).layers[0]] },
];
const whiteLayer = (extra: Record<string, unknown>) => ({
  ...shapeLayer([
    {
      ty: "rc",
      p: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] },
      r: { a: 0, k: 0 },
    },
    { ty: "fl", c: { a: 0, k: [1, 1, 1] }, o: { a: 0, k: 100 } },
  ]).layers[0],
  ...extra,
});

test("a matte source with layer masks mattes through its masked shape (shape and precomp)", () => {
  const cut = [rectMask("s", [-50, -50, 0, 50])];
  const preCut = [rectMask("s", [0, 0, 50, 100])];
  for (const src of [
    { ...shapeLayer(RED_80, cut).layers[0], ind: 1, td: 1 },
    precompLayer({ td: 1, masksProperties: preCut }),
  ]) {
    const doc = {
      ...shapeLayer([]),
      assets: PRE_ASSETS,
      layers: [src, whiteLayer({ nm: "content", ind: 2, tt: 1 })],
    };
    const { css, blocked } = convert(doc);
    expect(blocked).toEqual([]);
    // The matte is the red rect (10..90) minus the left half.
    expect(coverageAt(css, probes())).toEqual([0, 0, 0, 0, 1, 1, 1, 0]);
  }
});

test("a precomp with both a track matte and layer masks applies both", () => {
  const doc = {
    ...shapeLayer([]),
    assets: PRE_ASSETS,
    layers: [
      whiteLayer({
        nm: "matte",
        ind: 2,
        td: 1,
        shapes: [
          {
            ty: "rc",
            p: { a: 0, k: [-25, 0] },
            s: { a: 0, k: [50, 100] },
            r: { a: 0, k: 0 },
          },
          { ty: "fl", c: { a: 0, k: [1, 1, 1] }, o: { a: 0, k: 100 } },
        ],
      }),
      precompLayer({
        ind: 3,
        tt: 1,
        masksProperties: [rectMask("s", [30, 0, 40, 100])],
      }),
    ],
  };
  const { css, blocked } = convert(doc);
  expect(blocked).toEqual([]);
  // Matte keeps comp x < 50, the mask cuts 30..40, content spans 10..90.
  expect(coverageAt(css, probes())).toEqual([0, 1, 0, 1, 0, 0, 0, 0]);
});

// --- parity with lottie-web/thorvg, one check per bug ---

const pst = (k: unknown) => ({ a: 0, k });
const LINEAR = { i: { x: [1], y: [1] }, o: { x: [0], y: [0] } };
const EASED = { i: { x: [0.2], y: [1] }, o: { x: [0.8], y: [0] } };
/** Animated prop from [time, value] pairs; every segment shares `ease`. */
const panim = (ease: object, ...ks: [number, unknown][]) => ({
  a: 1,
  k: ks.map(([t, s]) => ({ t, s, ...ease })),
});
const ptr = (x: object = {}) => ({
  ty: "tr",
  p: pst([0, 0]),
  a: pst([0, 0]),
  s: pst([100, 100]),
  r: pst(0),
  o: pst(100),
  ...x,
});
const pks = (x: object = {}) => ({ ...ptr(), p: pst([50, 50]), ...x });
const pRect = { ty: "rc", p: pst([0, 0]), s: pst([60, 60]), r: pst(0) };
const pFill = { ty: "fl", c: pst([1, 0, 0]), o: pst(100) };
const pStroke = {
  ty: "st",
  c: pst([0, 0, 1]),
  o: pst(100),
  w: pst(6),
  lc: 1,
  lj: 1,
  ml: 4,
};
const pTrim = (s: unknown, e: unknown, o: unknown = pst(0)) => ({
  ty: "tm",
  s,
  e,
  o,
  m: 1,
});
const pgr = (...it: object[]) => ({ ty: "gr", it: [...it, ptr()] });
const pLayer = (shapes: object[], x: object = {}) => ({
  ty: 4,
  ind: 1,
  nm: "L",
  ip: 0,
  op: 60,
  st: 0,
  ks: pks(),
  shapes,
  ...x,
});
const pConvert = (layers: object[], x: object = {}) => {
  const c = new Converter();
  const doc = { v: "5.7.4", fr: 30, ip: 0, op: 60, w: 100, h: 100, layers };
  const css = c.convert({ ...doc, ...x });
  expect(validate(css)).toEqual([]);
  expect(css).not.toContain("NaN");
  return { css, warnings: c.warnings, blocked: [...c.blocked] };
};
/** Values of one property across a file's keyframes, in order. */
const pValues = (css: string, prop: string) =>
  [...css.matchAll(new RegExp(`[{ ]${prop}: (-?[\\d.]+)`, "g"))].map((m) =>
    Number(m[1]),
  );

test("slots: a sid property takes its slot's value", () => {
  const { css } = pConvert(
    [pLayer([pgr(pRect, { ...pFill, c: { sid: "brand" } })])],
    { slots: { brand: { p: pst([0, 1, 0]) } } },
  );
  expect(css).toContain("fill: #00ff00");
});

test("parenting passes on the transform only, never opacity, mask or matte", () => {
  const child = pLayer([pgr(pRect, pFill)], { nm: "Kid", parent: 2 });
  const parent = (x: object) =>
    pLayer([pgr(pRect, pFill)], { nm: "Dad", ind: 2, ...x });
  const square = {
    c: true,
    v: [
      [0, 0],
      [9, 0],
      [9, 9],
    ],
    i: [],
    o: [],
  };
  for (const x of [
    { ks: pks({ o: pst(40) }) },
    { masksProperties: [{ mode: "a", pt: pst(square), o: pst(100) }] },
  ]) {
    const { css } = pConvert([child, parent(x)]);
    const dad = css.slice(css.indexOf("\n#Dad {"));
    expect(dad.slice(0, dad.indexOf("\n}"))).not.toContain("#Kid");
    expect(css).toContain("#Kid");
  }
  // A plain parent still nests.
  expect(pConvert([child, parent({})]).css).toContain("  > #Kid {");
});

test("a static time remap freezes the precomp", () => {
  const { css } = pConvert(
    [{ ty: 0, ind: 1, refId: "a", ip: 0, op: 60, ks: pks(), tm: pst(1) }],
    { assets: [{ id: "a", layers: [pLayer([pgr(pRect, pFill)])] }] },
  );
  expect(css).toContain("time-remap: 1s;");
});

test("colours: the 4th component is ignored and a small overshoot clamps", () => {
  const fillOf = (k: number[]) =>
    pConvert([pLayer([pgr(pRect, { ...pFill, c: pst(k) })])]).css.match(
      /fill: (.*);/,
    )![1];
  expect(fillOf([1, 0, 0, 0])).toBe("#ff0000");
  expect(fillOf([1.0001, 0.5, 0, 1])).toBe("#ff8000");
  expect(fillOf([255, 128, 0, 1])).toBe("#ff8000");
});

test("rect trims start at the top-right corner", () => {
  const { css } = pConvert([
    pLayer([pgr(pRect, pTrim(pst(0), pst(25)), pStroke)]),
  ]);
  expect(absPaths(css)).toContain("d: 'M 30 -30 L 30 30");
});

test("trim offsets wrap: static below 0, animated past a turn", () => {
  const trimmed = (o: object) =>
    pConvert([pLayer([pgr(pRect, pTrim(pst(0), pst(25), o), pStroke)])]).css;
  expect(trimmed(pst(-90))).toContain("trim-offset: 75%");
  const spin = pValues(
    trimmed(panim(LINEAR, [0, [0]], [60, [720]])),
    "trim-offset",
  );
  expect(spin).toEqual([0, 100, 0, 100, 0]);
});

test("trims cover only the shapes before them, and several compose", () => {
  const two = pConvert([
    pLayer([
      pgr(pRect, pTrim(pst(0), pst(50)), pTrim(pst(50), pst(100)), pStroke),
    ]),
  ]).css;
  expect(two).toContain("trim-start: 25%");
  expect(two).toContain("trim-end: 50%");
  const after = pConvert([
    pLayer([pgr(pTrim(pst(0), pst(50)), pRect, pStroke)]),
  ]).css;
  expect(after).not.toContain("trim-");
});

test("a trim whose start and end cross keeps its window", () => {
  const { css } = pConvert([
    pLayer([
      pgr(
        pRect,
        pTrim(
          panim(LINEAR, [0, [0]], [60, [100]]),
          panim(LINEAR, [0, [100]], [60, [0]]),
        ),
        pStroke,
      ),
    ]),
  ]);
  const start = pValues(css, "trim-start"),
    end = pValues(css, "trim-end");
  expect(start.at(-1)).toBe(0);
  expect(end.at(-1)).toBe(100);
  expect(start.every((v, i) => v <= end[i])).toBe(true);
});

test("a trim beside several groups reaches the shared stroke", () => {
  const { css } = pConvert([
    pLayer([pgr(pRect), pgr(pRect), pTrim(pst(0), pst(40)), pStroke]),
  ]);
  const stroke = css.slice(css.indexOf("#stroke {"));
  expect(stroke.slice(0, stroke.indexOf("}"))).toContain("trim-end: 40%");
});

test("a stroke listed before the fill paints over it, beside a group too", () => {
  const order = (...styles: object[]) =>
    pConvert([pLayer([pgr(pRect), ...styles])]).css.includes("paint-order");
  expect(order(pStroke, pFill)).toBe(false);
  expect(order(pFill, pStroke)).toBe(true);
});

test("styles outside a scaled or faded group ignore its scale and opacity", () => {
  const { css } = pConvert([
    pLayer([
      { ty: "gr", it: [pRect, ptr({ s: pst([200, 100]), o: pst(30) })] },
      pFill,
      pStroke,
    ]),
  ]);
  expect(absPaths(css)).toContain("M 60 -30");
  expect(css).not.toContain("scale(");
  expect(css).not.toContain("opacity");
});

test("rect size keyframes survive an animated position", () => {
  const rect = {
    ...pRect,
    p: panim(LINEAR, [0, [0, 0]], [60, [10, 0]]),
    s: panim(LINEAR, [0, [10, 10]], [30, [80, 80]], [60, [10, 10]]),
  };
  const { css } = pConvert([pLayer([pgr(rect, pFill)])]);
  const keyframes = css.slice(css.indexOf("@keyframes"));
  expect(keyframes).toMatch(/50% \{[^}]*width: 80px/);
});

test("merged grids sample a sibling's eased value, not its linear one", () => {
  const fill = {
    ...pFill,
    c: panim(LINEAR, [0, [1, 0, 0]], [60, [1, 0, 0]]),
    o: panim(EASED, [0, [0]], [60, [100]]),
  };
  const { css } = pConvert([
    pLayer([
      pgr(pRect, {
        ...fill,
        c: panim(LINEAR, [0, [1, 0, 0]], [15, [0, 1, 0]], [60, [0, 0, 1]]),
      }),
    ]),
  ]);
  // At frame 15 the ease has barely left 0 (linear would read 0.25).
  const at15 = css.match(/25% \{ fill: rgba\(0, 255, 0, ([\d.]+)\)/)!;
  expect(Number(at15[1])).toBeLessThan(0.08);
});

test("scale axes with their own easing animate separately", () => {
  const s = {
    a: 1,
    k: [
      {
        t: 0,
        s: [20, 20],
        o: { x: [0.5, 0.5], y: [0, 0.5] },
        i: { x: [0.5, 0.5], y: [1, 0.5] },
      },
      { t: 60, s: [100, 100] },
    ],
  };
  const { css } = pConvert([pLayer([pgr(pRect, pFill)], { ks: pks({ s }) })]);
  expect(css).toContain("scaleX(0.2)");
  expect(css).toContain("scaleY(0.2)");
});

test("an animated anchor moves the layer the opposite way", () => {
  const a = panim(LINEAR, [0, [0, 0]], [60, [30, 0]]);
  const { css, warnings } = pConvert([
    pLayer([pgr(pRect, pFill)], { ks: pks({ a }) }),
  ]);
  expect(warnings).toEqual([]);
  expect(css).toContain("translate(50px, 50px)");
  expect(css).toContain("translate(20px, 50px)");
});

test("gradients: legacy end-value keyframes and stroke gradients animate", () => {
  const g = {
    p: 2,
    k: {
      k: [
        { t: 0, s: [0, 1, 0, 0, 1, 0, 0, 1], e: [0, 0, 1, 0, 1, 0, 0, 1] },
        { t: 60 },
      ],
    },
  };
  const { css } = pConvert([
    pLayer([
      pgr(pRect, {
        ty: "gs",
        t: 1,
        s: pst([0, 0]),
        e: panim(LINEAR, [0, [10, 0]], [60, [90, 0]]),
        g,
        o: pst(100),
        w: pst(4),
      }),
    ]),
  ]);
  expect(css).toMatch(/0% \{ stroke: linear-gradient\(.*to 10px 0px, #ff0000/);
  expect(css).toMatch(
    /100% \{ stroke: linear-gradient\(.*to 90px 0px, #00ff00/,
  );
});

test("a scaled-up comp keeps enough decimals", () => {
  const tiny = { ...pRect, s: pst([0.1234, 0.5678]) };
  const { css } = pConvert([
    pLayer([pgr(tiny, pFill)], { ks: pks({ s: pst([10000, 10000]) }) }),
  ]);
  expect(css).toContain("width: 0.123px");
});

test("animated blur and dash offset become keyframes", () => {
  const ef = [
    {
      ty: 29,
      en: 1,
      ef: [{ ty: 0, nm: "Blurriness", v: panim(LINEAR, [0, [0]], [60, [50]]) }],
    },
  ];
  const dash = [
    { n: "d", v: pst(5) },
    { n: "o", v: panim(LINEAR, [0, [0]], [60, [20]]) },
  ];
  const { css, warnings } = pConvert([
    pLayer([pgr(pRect, { ...pStroke, d: dash })], { ef }),
  ]);
  expect(warnings).toEqual([]);
  expect(css).toContain("filter: blur(15px)");
  expect(css).toContain("stroke-dashoffset: 20px");
});

test("audio and unknown layers warn instead of blocking", () => {
  const { warnings, blocked } = pConvert([
    pLayer([pgr(pRect, pFill)]),
    { ty: 6, ind: 9 },
  ]);
  expect(blocked).toEqual([]);
  expect(warnings).toEqual(["layer type 6 paints nothing here; ignored"]);
});

test("text: tracking, line height, baseline shift, stroke order and box wrap", () => {
  const text = (s: object, x: object = {}) =>
    new Converter().convert({ ...textComp({ t: "x", s: 20, ...s }), ...x });
  expect(text({ tr: 300 })).toContain("letter-spacing: 6px");
  expect(text({ t: "a\rb", lh: 36 })).toContain("line-height: 36px");
  expect(text({ ls: 15 })).toContain("y: -15px");
  const stroked = text({ sc: [0, 0, 1], sw: 4, of: false });
  expect(stroked).toContain("paint-order: stroke");
  expect(text({ sc: [0, 0, 1], sw: 0 })).not.toContain("stroke");
  const chars = [..."ab "].map((ch) => ({ ch, w: 50 }));
  expect(text({ t: "aa bb", sz: [25, 90], ps: [0, 0] }, { chars })).toContain(
    'content: "aa\\nbb"',
  );
});

test("a solid on a motion path is placed once, not again inside its wrapper", () => {
  const p = {
    a: 1,
    k: [
      { t: 0, s: [10, 10], to: [0, 20], ti: [-20, 0], ...LINEAR },
      { t: 60, s: [60, 60] },
    ],
  };
  const solid = { ty: 1, ind: 2, nm: "S", sw: 20, sh: 20, sc: "#ff0000" };
  const { css } = pConvert([
    pLayer([pgr(pRect, pFill)], { parent: 2 }),
    { ...solid, ip: 0, op: 60, st: 0, ks: pks({ p }) },
  ]);
  expect(css.match(/offset-path:/g)).toHaveLength(1);
});

test("add masks wound opposite ways union instead of cancelling", () => {
  const box = (v: number[][]) => ({
    mode: "a",
    o: pst(100),
    pt: pst({ c: true, v, i: v.map(() => [0, 0]), o: v.map(() => [0, 0]) }),
  });
  const cw = [
    [0, 0],
    [60, 0],
    [60, 60],
    [0, 60],
  ];
  const clip = (b: number[][]) =>
    pConvert([
      pLayer([pgr(pRect, pFill)], { masksProperties: [box(cw), box(b)] }),
    ]).css;
  expect(clip(cw)).toContain("clip-path:");
  expect(clip([...cw].reverse())).not.toContain("clip-path:");
  expect(clip([...cw].reverse())).toContain("mask");
});

test("closed flags stored beside the path are honoured before 4.4.18 only", () => {
  const v = [
    [0, 0],
    [30, 0],
    [30, 30],
  ];
  const flat = v.map(() => [0, 0]);
  const sh = () => ({
    ty: "sh",
    closed: true,
    ks: pst({ v, i: flat, o: flat }),
  });
  const pathOf = (version: string) =>
    pConvert([pLayer([pgr(sh(), pStroke)])], { v: version }).css.match(
      /d: '(.*)'/,
    )![1];
  expect(pathOf("4.0.0")).toEndWith("z");
  expect(pathOf("5.7.4")).not.toEndWith("z");
});

test("scale keeps four decimals", () => {
  const { css } = pConvert([
    pLayer([pgr(pRect, pFill)], { ks: pks({ s: pst([108.654, 108.654]) }) }),
  ]);
  expect(css).toContain("scale(1.0865)");
});

test("a masked precomp still clips to its comp box", () => {
  const v = [
    [0, 0],
    [60, 0],
    [60, 60],
  ];
  const flat = v.map(() => [0, 0]);
  const { css } = pConvert(
    [
      {
        ty: 0,
        ind: 1,
        refId: "a",
        w: 40,
        h: 40,
        ip: 0,
        op: 60,
        ks: pks(),
        masksProperties: [
          { mode: "a", o: pst(100), pt: pst({ c: true, v, i: flat, o: flat }) },
        ],
      },
    ],
    { assets: [{ id: "a", layers: [pLayer([pgr(pRect, pFill)])] }] },
  );
  expect(css.match(/clip-path:/g)).toHaveLength(2);
  expect(absPaths(css)).toContain("H 40 V 40");
});

test("a negative stretch plays the precomp backwards", () => {
  const { css } = pConvert(
    [
      {
        ty: 0,
        ind: 1,
        refId: "a",
        sr: -1,
        st: 60,
        ip: 0,
        op: 60,
        ks: pks(),
      },
    ],
    { assets: [{ id: "a", layers: [pLayer([pgr(pRect, pFill)])] }] },
  );
  expect(css).toContain("time-remap: 0s 2s, 2s 0s");
});

test("a jump on the first keyframe shows its old value before the key", () => {
  const o = {
    a: 1,
    k: [
      [30, 20],
      [30, 100],
      [60, 50],
    ].map(([t, s]) => ({ t, s: [s], ...LINEAR })),
  };
  const { css } = pConvert([pLayer([pgr(pRect, pFill)], { ks: pks({ o }) })]);
  expect(css.match(/ 0% \{/g)).toHaveLength(1);
  expect(css).toMatch(/ 0% \{ opacity: 0\.2;/);
});

test("a baked star keeps its size while rotating", () => {
  const star = {
    ty: "sr",
    sy: 1,
    d: 1,
    p: pst([0, 0]),
    pt: pst(5),
    or: pst(40),
    ir: pst(20),
    os: pst(0),
    is: pst(0),
    r: panim(LINEAR, [0, [0]], [60, [180]]),
  };
  const { css } = pConvert([pLayer([pgr(star, pRect, pFill)])]);
  const keyframes = css.slice(css.indexOf("@keyframes"));
  expect(keyframes.match(/d: '/g)!.length).toBeGreaterThan(10);
});

test("a radial highlight swings along its arc and grows from zero", () => {
  const radial = (x: object) =>
    pConvert([
      pLayer([
        pgr(pRect, {
          ty: "gf",
          t: 2,
          s: pst([0, 0]),
          e: pst([30, 0]),
          h: pst(50),
          a: pst(0),
          o: pst(100),
          g: { p: 2, k: pst([0, 1, 0, 0, 1, 0, 0, 1]) },
          ...x,
        }),
      ]),
    ]).css;
  const swing = radial({ a: panim(LINEAR, [0, [0]], [60, [180]]) });
  expect(swing.match(/% \{ fill:/g)!.length).toBeGreaterThan(10);
  const grow = radial({ h: panim(LINEAR, [0, [0]], [60, [80]]) });
  expect(grow).toMatch(
    /0% \{ fill: radial-gradient\(circle 30px at 0px 0px from 0px 0px/,
  );
});

test("a shared stroke stays above a group listed after it", () => {
  const blue = { ...pFill, c: pst([0, 0, 1]) };
  const { css } = pConvert([
    pLayer([pRect, pgr(pRect), pStroke, { ...pgr(pRect, blue), nm: "After" }]),
  ]);
  expect(css.indexOf("#stroke {")).toBeGreaterThan(css.indexOf("After"));
});

const fadeKs = (kfs: object[]) => ({ ks: { o: { a: 1, k: kfs } } });
const EASE = { o: { x: [0.5], y: [0] }, i: { x: [0.5], y: [1] } };

test("identical tracks share one @keyframes", () => {
  const fade = fadeKs([
    { t: 0, s: [0], ...EASE },
    { t: 60, s: [100] },
  ]);
  const { css } = pConvert([
    pLayer([pRect, pFill], { ind: 1, nm: "A", ...fade }),
    pLayer([pRect, pFill], { ind: 2, nm: "B", ...fade }),
  ]);
  expect(css.match(/@keyframes/g)).toHaveLength(1);
  expect(css.match(/animation: B-k /g)).toHaveLength(2);
});

test("a hold drops its inner stops and its easing", () => {
  const { css } = pConvert([
    pLayer([pRect, pFill], {
      nm: "A",
      ...fadeKs([
        { t: 0, s: [100], ...EASE },
        { t: 20, s: [100], ...EASE },
        { t: 40, s: [100], o: { x: [0.2], y: [0] }, i: { x: [0.4], y: [1] } },
        { t: 60, s: [0] },
      ]),
    }),
  ]);
  expect(css).toMatch(
    /@keyframes A-k \{\s+0% \{ opacity: 1; \}\s+66\.67% \{ opacity: 1; \}\s+100% \{ opacity: 0; \}\s+\}/,
  );
  expect(css).toContain("A-k 2s cubic-bezier(0.2, 0, 0.4, 1) both");
});

test("an on-diagonal bezier is written as linear", () => {
  const { css } = pConvert([
    pLayer([pRect, pFill], {
      ...fadeKs([
        {
          t: 0,
          s: [0],
          o: { x: [0.167], y: [0.167] },
          i: { x: [0.833], y: [0.833] },
        },
        { t: 60, s: [100] },
      ]),
    }),
  ]);
  expect(css).toContain("2s linear both");
  expect(css).not.toContain("cubic-bezier");
});

test("nested ids drop the parent's name, and only collisions get it back", () => {
  const { css } = pConvert([
    pLayer([{ ...pgr(pRect, pFill), nm: "Arm" }], { ind: 1, nm: "Cat" }),
    pLayer([{ ...pgr(pRect, pFill), nm: "Arm" }], { ind: 2, nm: "Dog" }),
    pLayer([pRect, pFill], { ind: 3, nm: "Arm" }),
  ]);
  const ids = parse(css).rules.map((r) => [
    r.selector.name,
    r.children[0].selector.name,
  ]);
  expect(ids.map((i) => i[0])).toEqual(["Arm", "Dog", "Cat"]);
  expect(ids[1][1]).toBe("Dog-Arm");
  expect(ids[2][1]).toBe("Cat-Arm");
});

test("compact paths keep the extra decimals of scaled-up artwork", () => {
  const { css } = pConvert([
    pLayer(
      [
        {
          ty: "sh",
          ks: pst({
            v: [
              [0.12345, 0],
              [50, 0],
              [50, 0.45678],
            ],
            i: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            o: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            c: true,
          }),
        },
        pFill,
      ],
      { ks: { s: pst([10000, 10000]) } },
    ),
  ]);
  expect(absPaths(css)).toMatch(/M 0\.123 0 /);
});

const imgLayer = (ind: number, refId = "i") => ({
  ty: 2,
  ind,
  nm: `I${ind}`,
  refId,
  ip: 0,
  op: 60,
  st: 0,
  ks: {},
});

test("a quote in an image name keeps the scene openable", () => {
  const { css } = pConvert([imgLayer(1)], {
    assets: [{ id: "i", w: 10, h: 10, u: "images/", p: "it's.png" }],
  });
  const [node] = buildSceneGraph(parse(css)).children;
  expect(node.shapeData).toMatchObject({ src: "images/it%27s.png" });
});

test("images whose ids differ only in punctuation keep their own picture", () => {
  const { css } = pConvert(
    [
      imgLayer(1, "a.1"),
      imgLayer(2, "a.1"),
      imgLayer(3, "a 1"),
      imgLayer(4, "a 1"),
    ],
    {
      assets: [
        { id: "a.1", w: 10, h: 10, u: "", p: "one.png" },
        { id: "a 1", w: 10, h: 10, u: "", p: "two.png" },
      ],
    },
  );
  const srcs = buildSceneGraph(parse(css)).children.map(
    (n) => (n.shapeData as { src: string }).src,
  );
  expect(srcs.sort()).toEqual(["one.png", "one.png", "two.png", "two.png"]);
});

test("an image used twice is stored once", () => {
  const img = imgLayer;
  const { css } = pConvert([img(1), img(2)], {
    assets: [{ id: "i", w: 10, h: 10, u: "", p: "data:image/png;base64,AA==" }],
  });
  expect(css.match(/base64/g)).toHaveLength(1);
  expect(css.match(/content: var\(--img-i\)/g)).toHaveLength(2);
});

/** Two instances of one precomp at different spots, its layers built by `layers`. */
const reusedComp = (layers: object[], symbols = true) =>
  new Converter().convert(
    {
      ...{ v: "5.7.0", fr: 30, ip: 0, op: 60, w: 100, h: 100 },
      layers: [1, 2].map((ind) => ({
        ty: 0,
        ind,
        nm: `Use${ind}`,
        refId: "c",
        w: 100,
        h: 100,
        ip: 0,
        op: 60,
        st: 0,
        ks: { p: pst([ind * 10, 0]) },
      })),
      assets: [{ id: "c", layers }],
    },
    { symbols },
  );
const bulk = (x: object = {}) =>
  pLayer(
    Array.from({ length: 6 }, () => pgr(pRect, pFill)),
    {
      nm: "Bulk",
      ...fadeKs([
        { t: 0, s: [0], ...EASE },
        { t: 60, s: [100] },
      ]),
      ...x,
    },
  );

test("symbols: a reused precomp is written once and builds the same scene", () => {
  const css = reusedComp([bulk({ ind: 1 })]);
  const sheet = parse(css);
  expect(validate(css)).toEqual([]);
  expect(sheet.definitions).toHaveLength(1);
  expect(css.match(/use: Use2;/g)).toHaveLength(2);
  const shape = (src: string, t: number) => {
    const walk = (n: SceneNode): unknown => [
      n.type,
      n.fill,
      n.opacity,
      n.transform,
      n.shapeData,
      n.children.map(walk),
    ];
    return walk(sceneAt(src, t));
  };
  const plain = reusedComp([bulk({ ind: 1 })], false);
  expect(plain).not.toContain("@define");
  for (const t of [0, 700, 1500])
    expect(shape(css, t)).toEqual(shape(plain, t));
});

test("symbols: a part holding its own mask source becomes one, and each copy keeps its mask", () => {
  const layers = [
    bulk({ ind: 1, nm: "Matte", td: 1 }),
    pLayer([pRect, pFill], { ind: 2, nm: "Content", tt: 1 }),
  ];
  const css = reusedComp(layers);
  expect(css.match(/use: Use2;/g)).toHaveLength(2);
  expect(css.match(/mask: #/g)).toHaveLength(1);
  const masks = (src: string) => {
    const nodes: SceneNode[] = [];
    const walk = (n: SceneNode) => {
      nodes.push(n);
      n.children.forEach(walk);
    };
    walk(sceneAt(src, 0));
    return nodes.map((n) => (n.mask ? nodes.indexOf(n.mask.source) : null));
  };
  expect(masks(css).filter((m) => m !== null)).toHaveLength(2);
  expect(masks(css)).toEqual(masks(reusedComp(layers, false)));
});

const repeater = (c: object, tr: object = {}, x: object = {}) => ({
  ty: "rp",
  c,
  o: pst(0),
  m: 2,
  tr: { p: pst([0, 0]), so: pst(100), eo: pst(100), ...tr },
  ...x,
});
const copiesAt = (shapes: object[], ms = 0) => {
  const r = convert(shapeDoc(shapes));
  const copies: SceneNode[] = [];
  const walk = (n: SceneNode) => {
    if (/copy-\d+$/.test(n.id)) copies.push(n);
    n.children.forEach(walk);
  };
  walk(sceneAt(r.css, ms));
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    ...r,
    copies: copies.map(({ transform: t, opacity }) =>
      [t.translateX, t.rotate, t.scaleX, opacity].map(round),
    ),
  };
};

test("a repeater becomes repeat:, stepping each copy", () => {
  const tr = { p: pst([10, 0]), r: pst(30), s: pst([50, 50]), eo: pst(0) };
  const below = copiesAt([RECT(), FILL(), repeater(pst(3), tr, { m: 1 })]);
  expect(below.blocked).toEqual([]);
  expect(below.warnings).toEqual([]);
  expect(below.css).toContain("repeat: 3;");
  // Composite 1 keeps the original on top, so it comes last.
  const [first, second, third] = [
    [0, 0, 1, 1],
    [10, 30, 0.5, 0.5],
    [20, 60, 0.25, 0],
  ];
  expect(below.copies).toEqual([third, second, first]);
  const above = copiesAt([RECT(), FILL(), repeater(pst(3), tr)]);
  expect(above.copies.map((c) => c[0])).toEqual([0, 10, 20]);
  // As in lottie-web, the fade runs from the top copy down.
  expect(above.copies.map((c) => c[3])).toEqual([0, 0.5, 1]);
});

test("a repeater's offset shifts every step, and a part step scales linearly", () => {
  const tr = { p: pst([10, 0]), s: pst([50, 50]) };
  const at = (o: number) =>
    copiesAt([RECT(), FILL(), repeater(pst(2), tr, { o: pst(o) })]).copies.map(
      (c) => [c[0], c[2]],
    );
  expect(at(1.5)).toEqual([
    [15, 0.375],
    [25, 0.188],
  ]);
  expect(at(-1)).toEqual([
    [-10, 2],
    [0, 1],
  ]);
});

test("an animated repeater moves each copy by its own share", () => {
  const p = {
    a: 1,
    k: [
      { t: 0, s: [0, 0], h: 0 },
      { t: 30, s: [40, 0] },
    ],
  };
  const { copies, blocked } = copiesAt(
    [RECT(), FILL(), repeater(pst(3), { p })],
    500,
  );
  expect(blocked).toEqual([]);
  expect(copies.map((c) => c[0])).toEqual([0, 20, 40]);
});

test("styles below a repeater paint every copy, and repeaters stack", () => {
  const one = copiesAt([RECT(), repeater(pst(3), { eo: pst(0) }), FILL()]);
  expect(one.css).toContain("fill: #");
  // The fill is outside, so the copies' fade doesn't reach it.
  expect(one.copies.map((c) => c[3])).toEqual([1, 1, 1]);
  const two = convert(
    shapeDoc([RECT(), FILL(), repeater(pst(3)), repeater(pst(2))]),
  );
  expect(two.css.match(/repeat: /g)).toHaveLength(2);
  expect(validate(two.css)).toEqual([]);
});

test("an animated copy count is reported, not guessed; zero copies draw nothing", () => {
  const c = {
    a: 1,
    k: [
      { t: 0, s: [1] },
      { t: 30, s: [5] },
    ],
  };
  const animated = copiesAt([RECT(), FILL(), repeater(c)]);
  expect(animated.blocked).toEqual([
    "repeater with an animated copy count (rp)",
  ]);
  expect(animated.css).toContain("type: rect");
  expect(copiesAt([RECT(), FILL(), repeater(pst(0))]).css).not.toContain(
    "type: rect",
  );
});

test("symbols: small repeats are left alone", () => {
  expect(reusedComp([pLayer([pRect, pFill])])).not.toContain("@define");
});

test("a jump shows its new value on its own frame", () => {
  for (const [fr, op] of [
    [30, 97],
    [24, 211],
    [29.97, 601],
    [60, 1003],
  ]) {
    const at = [7, 20, 53, 71, op - 2];
    const css = convertLottie({
      v: "5.7.0",
      fr,
      ip: 0,
      op,
      w: 100,
      h: 100,
      layers: [
        {
          ty: 1,
          ind: 1,
          ip: 0,
          op,
          st: 0,
          sw: 10,
          sh: 10,
          sc: "#ff0000",
          ks: {
            p: {
              a: 1,
              k: [0, ...at].map((t, i) => ({ t, s: [i * 10, 0], h: 1 })),
            },
          },
        },
      ],
    }).css;
    const root = buildSceneGraph(parse(css));
    const renderer = new Proxy({} as Renderer, { get: () => () => {} });
    const loop = new RenderLoop(renderer, new AnimationScheduler());
    loop.setScene(root);
    at.forEach((f, i) => {
      for (const [frame, want] of [
        [f - 1, i * 10],
        [f, (i + 1) * 10],
      ]) {
        loop.seek((frame * 1000) / fr);
        expect([fr, frame, computeLocalMatrix(root.children[0])[2]]).toEqual([
          fr,
          frame,
          want,
        ]);
      }
    });
  }
});

test("JSON without a layers list is refused", () => {
  for (const doc of [{}, null, [], { layers: {} }])
    expect(() => convertLottie(doc)).toThrow("not a Lottie animation");
});

test("an image name with a quote or backslash still gives a playable scene", () => {
  const image = (ind: number, refId: string) => ({
    ty: 2,
    ind,
    refId,
    ip: 0,
    op: 30,
    st: 0,
    ks: {},
  });
  const { css } = convertLottie({
    v: "5.5",
    fr: 30,
    ip: 0,
    op: 30,
    w: 100,
    h: 100,
    assets: [
      { id: "once", w: 10, h: 10, u: "", p: "it's.png" },
      { id: "twice", w: 10, h: 10, u: "", p: "end\\" },
    ],
    layers: [image(1, "once"), image(2, "twice"), image(3, "twice")],
  });
  expect(validate(css)).toEqual([]);
  expect(css).toContain("content: url('it%27s.png')");
  expect(css).toContain(": url('end%5C');");
});
