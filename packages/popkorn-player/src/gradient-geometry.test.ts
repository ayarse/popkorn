import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import {
  gradientsCompatible,
  interpolateGradient,
} from "./animation/registry.js";
import { Canvas2DRenderer } from "./renderer/canvas2d.js";
import { resolveGradient } from "./renderer/gradient-geometry.js";
import type {
  ConicGradientData,
  GradientData,
  LinearGradientData,
  RadialGradientData,
} from "./renderer/types.js";
import { buildSceneGraph } from "./scene/builder.js";

function gradientOf(css: string): GradientData {
  const node = buildSceneGraph(parse(css)).children[0];
  return node.fillGradient!;
}

// A mock 2D context recording the exact createLinear/RadialGradient arguments.
function mockGradCanvas() {
  const calls: Array<{ op: string; args: number[] }> = [];
  const grad = { addColorStop() {} };
  const ctx: any = {
    canvas: { width: 100, height: 100 },
    createLinearGradient(...args: number[]) {
      calls.push({ op: "linear", args });
      return grad;
    },
    createRadialGradient(...args: number[]) {
      calls.push({ op: "radial", args });
      return grad;
    },
    createConicGradient(...args: number[]) {
      calls.push({ op: "conic", args });
      return grad;
    },
  };
  return { getContext: () => ctx, calls } as any;
}

const realize = (
  g: GradientData,
  b: { x: number; y: number; width: number; height: number },
) => {
  const canvas = mockGradCanvas();
  const r = new Canvas2DRenderer(canvas);
  (r as any).realizeGradient(g, b);
  return canvas.calls[0];
};

// --- parsing ----------------------------------------------------------------

test("parses linear-gradient(from x y to x y) endpoints in local space", () => {
  const g = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: linear-gradient(from -20px -500px to -19px 545px, #f00 0%, #00f 100%) }",
  ) as LinearGradientData;
  expect(g.type).toBe("linear-gradient");
  expect(g.from).toEqual({ x: -20, y: -500 });
  expect(g.to).toEqual({ x: -19, y: 545 });
  expect(g.stops.length).toBe(2);
});

test("parses radial-gradient(circle r at cx cy) geometry", () => {
  const g = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: radial-gradient(circle 271.5px at 0px 0px, #fff 0%, #000 100%) }",
  ) as RadialGradientData;
  expect(g.type).toBe("radial-gradient");
  expect(g.radius).toBeCloseTo(271.5, 6);
  expect(g.at).toEqual({ x: 0, y: 0 });
  expect(g.focal).toBeUndefined();
});

test("parses radial focal (highlight) via trailing from fx fy", () => {
  const g = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: radial-gradient(circle 100px at 10px 20px from 40px 30px, #fff 0%, #000 100%) }",
  ) as RadialGradientData;
  expect(g.at).toEqual({ x: 10, y: 20 });
  expect(g.focal).toEqual({ x: 40, y: 30 });
});

test("plain angle linear-gradient still parses (no from/to)", () => {
  const g = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: linear-gradient(45deg, #f00 0%, #00f 100%) }",
  ) as LinearGradientData;
  expect(g.angle).toBe(45);
  expect(g.from).toBeUndefined();
});

// --- rendering (exact createGradient args) -----------------------------------

test("explicit linear renders point-to-point, ignoring the bbox", () => {
  const g: LinearGradientData = {
    type: "linear-gradient",
    angle: 180,
    stops: [],
    from: { x: -20, y: -500 },
    to: { x: -19, y: 545 },
  };
  const call = realize(g, { x: 0, y: 0, width: 10, height: 10 });
  expect(call.op).toBe("linear");
  expect(call.args).toEqual([-20, -500, -19, 545]);
});

test("explicit radial renders createRadialGradient(cx,cy,0,cx,cy,r)", () => {
  const g: RadialGradientData = {
    type: "radial-gradient",
    stops: [],
    radius: 271.5,
    at: { x: 5, y: 6 },
  };
  const call = realize(g, { x: 0, y: 0, width: 10, height: 10 });
  expect(call.op).toBe("radial");
  expect(call.args).toEqual([5, 6, 0, 5, 6, 271.5]);
});

test("radial focal moves the INNER circle center only", () => {
  const g: RadialGradientData = {
    type: "radial-gradient",
    stops: [],
    radius: 100,
    at: { x: 10, y: 20 },
    focal: { x: 40, y: 30 },
  };
  const call = realize(g, { x: 0, y: 0, width: 10, height: 10 });
  expect(call.args).toEqual([40, 30, 0, 10, 20, 100]); // focal is start circle, `at` is end
});

test("bbox fallback unchanged when no explicit geometry", () => {
  const g: RadialGradientData = { type: "radial-gradient", stops: [] };
  const call = realize(g, { x: 0, y: 0, width: 8, height: 6 });
  expect(call.op).toBe("radial");
  // center (4,3), radius = hypot(8,6)/2 = 5
  expect(call.args).toEqual([4, 3, 0, 4, 3, 5]);
});

// --- registry interpolation --------------------------------------------------

test("interpolateGradient lerps linear from/to endpoints", () => {
  const a: LinearGradientData = {
    type: "linear-gradient",
    angle: 0,
    stops: [{ offset: 0, color: "#000" }],
    from: { x: 0, y: 0 },
    to: { x: 10, y: 0 },
  };
  const b: LinearGradientData = {
    type: "linear-gradient",
    angle: 0,
    stops: [{ offset: 0, color: "#000" }],
    from: { x: 10, y: 20 },
    to: { x: 30, y: 40 },
  };
  expect(gradientsCompatible(a, b)).toBe(true);
  const m = interpolateGradient(a, b, 0.5) as LinearGradientData;
  expect(m.from).toEqual({ x: 5, y: 10 });
  expect(m.to).toEqual({ x: 20, y: 20 });
});

test("interpolateGradient lerps radial radius/at/focal", () => {
  const a: RadialGradientData = {
    type: "radial-gradient",
    stops: [{ offset: 0, color: "#000" }],
    radius: 100,
    at: { x: 0, y: 0 },
    focal: { x: 0, y: 0 },
  };
  const b: RadialGradientData = {
    type: "radial-gradient",
    stops: [{ offset: 0, color: "#000" }],
    radius: 200,
    at: { x: 10, y: 10 },
    focal: { x: 20, y: 20 },
  };
  const m = interpolateGradient(a, b, 0.5) as RadialGradientData;
  expect(m.radius).toBe(150);
  expect(m.at).toEqual({ x: 5, y: 5 });
  expect(m.focal).toEqual({ x: 10, y: 10 });
});

test("explicit and bbox-derived gradients are incompatible (step, no lerp)", () => {
  const a: LinearGradientData = {
    type: "linear-gradient",
    angle: 0,
    stops: [{ offset: 0, color: "#000" }],
    from: { x: 0, y: 0 },
    to: { x: 1, y: 0 },
  };
  const b: LinearGradientData = {
    type: "linear-gradient",
    angle: 0,
    stops: [{ offset: 0, color: "#000" }],
  };
  expect(gradientsCompatible(a, b)).toBe(false);
});

// --- conic + repeating ------------------------------------------------------

test("parses conic-gradient(from <angle> at x y) and deg stop positions", () => {
  const g = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: conic-gradient(from 90deg at 5px 6px, #f00 0deg, #0f0 90deg, #00f 360deg) }",
  ) as ConicGradientData;
  expect(g.type).toBe("conic-gradient");
  expect(g.from).toBe(90);
  expect(g.at).toEqual({ x: 5, y: 6 });
  // 0deg/90deg/360deg -> 0 / 0.25 / 1 fractions of the turn.
  expect(g.stops.map((s) => s.offset)).toEqual([0, 0.25, 1]);
  expect(g.repeating).toBe(false);
});

test("repeating-linear / repeating-conic set the repeating flag", () => {
  const lin = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: repeating-linear-gradient(90deg, #f00 0%, #00f 25%) }",
  );
  expect(lin.repeating).toBe(true);
  const con = gradientOf(
    "#c { type: rect; width: 50px; height: 50px; fill: repeating-conic-gradient(#f00 0deg, #00f 60deg) }",
  );
  expect(con.type).toBe("conic-gradient");
  expect(con.repeating).toBe(true);
});

test("conic renders createConicGradient(startAngle, cx, cy) with the -90° shift", () => {
  const g: ConicGradientData = {
    type: "conic-gradient",
    from: 90, // CSS 90 (pointing right) -> canvas startAngle 0 (from +x axis)
    stops: [{ offset: 0, color: "#000" }],
  };
  const call = realize(g, { x: 0, y: 0, width: 20, height: 10 });
  expect(call.op).toBe("conic");
  expect(call.args[0]).toBeCloseTo(0, 6); // (90-90)deg in radians
  expect(call.args.slice(1)).toEqual([10, 5]); // box centre
});

test("repeating gradient tiles the stop run past the two authored stops", () => {
  const g: LinearGradientData = {
    type: "linear-gradient",
    angle: 90,
    repeating: true,
    stops: [
      { offset: 0, color: "#ff0000" },
      { offset: 0.25, color: "#0000ff" },
    ],
  };
  const r = resolveGradient(g, { x: 0, y: 0, width: 20, height: 10 });
  // A quarter-turn tile repeated across [0,1] => several stops, all in range.
  expect(r.stops.length).toBeGreaterThan(2);
  for (const s of r.stops) {
    expect(s.offset).toBeGreaterThanOrEqual(0);
    expect(s.offset).toBeLessThanOrEqual(1);
  }
});

test("repeating flag mismatch is incompatible (replace, not morph)", () => {
  const base: LinearGradientData = {
    type: "linear-gradient",
    angle: 0,
    stops: [{ offset: 0, color: "#000" }],
  };
  expect(gradientsCompatible(base, { ...base, repeating: true })).toBe(false);
});

test("repeating tiles never step an offset backwards", () => {
  const { stops } = resolveGradient(
    {
      type: "linear-gradient",
      angle: 90,
      repeating: true,
      stops: [
        { offset: 0.05, color: "#f00" },
        { offset: 0.22, color: "#00f" },
      ],
    },
    { x: 0, y: 0, width: 180, height: 180 },
  );
  for (let i = 1; i < stops.length; i++)
    expect(stops[i].offset).toBeGreaterThanOrEqual(stops[i - 1].offset);
});

test("interpolateGradient keeps the interpolation space", () => {
  for (const g of [
    "linear-gradient(90deg in oklab, #0011ff, #fff300)",
    "radial-gradient(in oklch longer hue, #0011ff, #fff300)",
    "conic-gradient(in oklab, #0011ff, #fff300)",
  ]) {
    const a = gradientOf(
      `#r { type: rect; width: 50px; height: 50px; fill: ${g}; }`,
    );
    expect(a.interpolate).toBeDefined();
    expect(interpolateGradient(a, a, 0.5).interpolate).toEqual(a.interpolate);
  }
});

const BOX = { x: 10, y: 20, width: 100, height: 50 };
const resolved = (fill: string) =>
  resolveGradient(
    gradientOf(`#r { type: rect; width: 50px; height: 50px; fill: ${fill} }`),
    BOX,
  );

test("linear-gradient(to <side>) matches its CSS angle", () => {
  const stops = "#f00, #00f";
  for (const [side, deg] of [
    ["top", 0],
    ["right", 90],
    ["bottom", 180],
    ["left", 270],
  ])
    expect(resolved(`linear-gradient(to ${side}, ${stops})`)).toEqual(
      resolved(`linear-gradient(${deg}deg, ${stops})`),
    );
  expect(resolved("linear-gradient(to right in oklab, red, blue)")).toEqual(
    resolved("linear-gradient(90deg in oklab, red, blue)"),
  );
});

test("linear-gradient(to <corner>) puts the midpoint on the neighbouring corners", () => {
  for (const corner of ["top right", "right top"]) {
    const g = resolved(`linear-gradient(to ${corner}, #f00, #00f)`);
    if (g.type !== "linear") throw new Error(g.type);
    const [dx, dy] = [g.x2 - g.x1, g.y2 - g.y1];
    const at = (x: number, y: number) =>
      ((x - g.x1) * dx + (y - g.y1) * dy) / (dx * dx + dy * dy);
    expect(at(10, 20)).toBeCloseTo(0.5);
    expect(at(110, 70)).toBeCloseTo(0.5);
    expect(at(110, 20)).toBeCloseTo(1);
  }
});

test("radial and conic positions take %, keywords and px, with CSS sizing", () => {
  const radial = (prelude: string) => {
    const g = resolved(`radial-gradient(${prelude}, #f00, #00f)`);
    if (g.type !== "radial") throw new Error(g.type);
    expect(g.stops.map((s) => s.color)).toEqual(["#f00", "#00f"]);
    return [g.cx, g.cy, g.r];
  };
  const corner = Math.hypot(50, 25);
  expect(radial("circle")).toEqual([60, 45, corner]);
  expect(radial("ellipse at center")).toEqual([60, 45, corner]);
  expect(radial("circle at 20% 20%")).toEqual([30, 30, Math.hypot(80, 40)]);
  expect(radial("at top left")).toEqual([10, 20, Math.hypot(100, 50)]);
  expect(radial("closest-side at 20% 20%")).toEqual([30, 30, 10]);
  expect(radial("circle farthest-side at left")).toEqual([10, 45, 100]);
  expect(radial("circle 7px at 50% 30px")).toEqual([60, 30, 7]);
  expect(
    resolved("conic-gradient(from 90deg at 0% 100%, #f00, #00f)"),
  ).toMatchObject({ cx: 10, cy: 70, startAngle: 0 });
});

test("a word that is no colour never becomes a stop", () => {
  const g = gradientOf(
    "#r { type: rect; width: 50px; height: 50px; fill: linear-gradient(sideways, red, currentColor, blue) }",
  );
  expect(g.stops.map((s) => s.color)).toEqual([
    "#ff0000",
    "currentColor",
    "#0000ff",
  ]);
});

test("box-relative and px centres don't blend; matching units do", () => {
  const g = (at: string) =>
    gradientOf(
      `#r { type: rect; width: 50px; height: 50px; fill: radial-gradient(circle at ${at}, #f00, #00f) }`,
    );
  expect(gradientsCompatible(g("0% 0%"), g("10px 10px"))).toBe(false);
  expect(gradientsCompatible(g("0% 0%"), g("100% 50%"))).toBe(true);
  expect(interpolateGradient(g("0% 0%"), g("100% 50%"), 0.5)).toMatchObject({
    at: { x: 0.5, y: 0.25, xBox: true, yBox: true },
  });
});
