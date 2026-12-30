import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@popkorn/parser";
import { buildSceneGraph } from "@popkorn/player";
import {
  convertFigma,
  type FigmaCaptureBundle,
  type FigmaCaptureNode,
} from "./figma2popkorn.js";

const FIX = join(import.meta.dir, "..", "test", "fixtures", "figma");
const load = (name: string): FigmaCaptureBundle =>
  JSON.parse(readFileSync(join(FIX, name), "utf8"));

/** Convert, then assert the CSS parses + builds a scene (the validate contract). */
function run(name: string) {
  const res = convertFigma(load(name));
  const sheet = parse(res.css);
  expect(() => buildSceneGraph(sheet)).not.toThrow();
  return res;
}

test("static shapes: stage, shape types, geometry, gradients-free paints", () => {
  const { css, warnings } = run("static-shapes.figma.json");
  expect(css).toContain("width: 400px");
  expect(css).toContain("background: #0d0d1f");
  // Frame -> group, rect/ellipse/vector mapped.
  expect(css).toContain("type: group");
  expect(css).toContain("type: rect");
  expect(css).toContain("type: circle"); // ellipse w==h collapses to circle
  expect(css).toContain("type: path");
  // Rect placed at local origin with its transform carrying the position.
  expect(css).toContain("transform: translate(20px, 30px)");
  expect(css).toContain("border-radius: 8px");
  // Vector path + its winding + stroke.
  expect(css).toContain('d: "M0 0 L100 0 L50 100 Z"');
  expect(css).toContain("stroke-width: 2");
  expect(warnings).toEqual([]);
});

test("translate + opacity tracks: one @keyframes per channel, comma-joined", () => {
  const { css } = run("keyframe-translate-opacity.figma.json");
  // Two channels -> two @keyframes blocks.
  expect(css).toContain("@keyframes");
  expect(css).toMatch(/transform: translateX\(300px\)/);
  expect(css).toContain("opacity: 0");
  // Comma-joined animation list, both channels, seconds duration.
  expect(css).toMatch(/animation:[^;]*2s linear 1[^;]*,[^;]*2s linear 1/);
  expect(css).toContain("animation-fill-mode: both");
  // Per-keyframe easing (ease-out on the departing translate keyframe).
  expect(css).toContain("animation-timing-function: ease-out");
});

test("spring easing samples into linear() and warns", () => {
  const { css, warnings } = run("spring-track.figma.json");
  expect(css).toContain("animation-timing-function: linear(");
  // Rotation is negated (Figma CCW+ -> canvas CW+).
  expect(css).toContain("transform: rotate(-90deg)");
  expect(warnings.some((w) => w.includes("spring"))).toBe(true);
});

test("gradient + per-corner radius: linear/radial geometry + border-radius 4-value", () => {
  const { css } = run("gradient-corner.figma.json");
  expect(css).toContain("linear-gradient(from 0px 0px to 160px 120px");
  expect(css).toContain("radial-gradient(circle 60px at 60px 60px");
  expect(css).toContain("border-radius: 4px 8px 12px 16px");
});

test("unsupported features warn/block instead of failing", () => {
  const { css, warnings, blocked } = run("unsupported.figma.json");
  // SLICE skipped, IMAGE fill dropped, ANGULAR gradient blocked, skew dropped.
  expect(blocked).toContain("node-type:SLICE");
  expect(blocked).toContain("IMAGE");
  expect(blocked).toContain("GRADIENT_ANGULAR");
  expect(blocked).toContain("skew");
  expect(warnings.length).toBeGreaterThan(0);
  // Still produces valid, buildable CSS (asserted by run()).
  expect(css).toContain(":root");
});

test("accepts a raw JSON string as well as a bundle object", () => {
  const raw = readFileSync(join(FIX, "static-shapes.figma.json"), "utf8");
  expect(() => convertFigma(raw)).not.toThrow();
});

test("live motion capture: converts with zero blocked, polygon survives", () => {
  const { css, blocked } = run("live-motion-test.figma.json");
  // Nothing blocked — the POLYGON with no vectorPaths falls back to native.
  expect(blocked).toEqual([]);
  // Bug 4: POLYGON with no path data -> native polygon (not skipped/blocked).
  expect(css).toContain("type: polygon");
  expect(css).toContain("sides: 3");
  expect(css).toContain("outer-radius: 45px");
  // Bug 3: the FRAME's solid fill re-emitted as a background rect child.
  expect(css).toContain("#MotionTest-bg");
  expect(css).toMatch(/#MotionTest-bg \{[^}]*fill: #08081a/s);
  // Bug 2: static translate(40,40) + TRANSLATION_X 0->240 bakes to 40->280.
  expect(css).toContain("transform: translateX(40px)");
  expect(css).toContain("transform: translateX(280px)");
  // Bug 2: animated ROTATION/SCALE re-pivot to the visual center.
  expect(css).toMatch(/#spinner \{[^}]*transform-origin: center/s);
  expect(css).toMatch(/#ball \{[^}]*transform-origin: center/s);
  // Bug 2: SCALE_XY multiplies resting scale (1 -> 1.8).
  expect(css).toContain("transform: scale(1.8, 1.8)");
  // Redundant LINEAR bezier {0,0,1,1} maps to linear (omitted), never cubic.
  expect(css).not.toContain("cubic-bezier(0, 0, 1, 1)");
  // Float-noisy rotation (-360.00001) rounds cleanly.
  expect(css).toContain("transform: rotate(360deg)");
  expect(css).not.toMatch(/rotate\([^)]*\.0*1/);
});

test("easing shifts back one keyframe (Figma eases FROM previous TO this)", () => {
  // TRANSLATION_X kf0 default-bezier (meaningless) is dropped; kf1's EASE_IN_AND_OUT
  // becomes the 0% stop's outgoing easing.
  const { css } = run("live-motion-test.figma.json");
  const block =
    css.match(/@keyframes box-translation_x \{[^}]*\}[^}]*\}/s)?.[0] ?? "";
  expect(block).toContain(
    "0% { transform: translateX(40px); animation-timing-function: ease-in-out;",
  );
  // The destination keyframe carries no outgoing easing (nothing after it).
  expect(block).toMatch(/75% \{ transform: translateX\(280px\); \}/);
});

test("native star: pointCount -> sides, innerRadius ratio -> inner-radius px", () => {
  const bundle = {
    version: 1,
    document: { width: 200, height: 200 },
    nodes: [
      {
        id: "9:1",
        name: "star",
        type: "STAR",
        relativeTransform: [
          [1, 0, 20],
          [0, 1, 20],
        ],
        width: 100,
        height: 100,
        pointCount: 6,
        innerRadius: 0.4,
        fills: [{ type: "SOLID", color: { r: 1, g: 0.7, b: 0 } }],
      },
    ],
  };
  const { css, blocked } = convertFigma(bundle as any);
  expect(() => buildSceneGraph(parse(css))).not.toThrow();
  expect(blocked).toEqual([]);
  expect(css).toContain("type: star");
  expect(css).toContain("sides: 6");
  expect(css).toContain("outer-radius: 50px");
  expect(css).toContain("inner-radius: 20px"); // 50 * 0.4
});

test("frame with no fill emits no background rect", () => {
  const bundle = {
    version: 1,
    document: { width: 100, height: 100 },
    nodes: [
      {
        id: "8:1",
        name: "clear",
        type: "FRAME",
        width: 100,
        height: 100,
        fills: [],
        clipsContent: true,
        children: [
          {
            id: "8:2",
            name: "dot",
            type: "ELLIPSE",
            width: 20,
            height: 20,
            fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }],
          },
        ],
      },
    ],
  };
  const { css, blocked } = convertFigma(bundle as any);
  expect(css).not.toContain("-bg");
  // clipsContent maps to a frame-bounds clip-path on the group.
  expect(css).toContain("clip-path: path('M 0 0 H 100 V 100 H 0 Z')");
  expect(blocked).not.toContain("clips-content");
});

const at = (x: number, y: number) => [
  [1, 0, x],
  [0, 1, y],
];

test("a group's children are placed relative to the frame around it", () => {
  const dot = {
    id: "3",
    name: "dot",
    type: "RECTANGLE",
    width: 10,
    height: 10,
  };
  const { css } = convertFigma({
    document: { width: 200, height: 200 },
    nodes: [
      {
        id: "1",
        name: "outer",
        type: "GROUP",
        relativeTransform: at(100, 50),
        children: [
          {
            id: "2",
            name: "inner",
            type: "GROUP",
            relativeTransform: at(110, 50),
            children: [{ ...dot, relativeTransform: at(115, 60) }],
          },
        ],
      },
    ],
  });
  const [outer] = buildSceneGraph(parse(css)).children;
  const [inner] = outer.children;
  const place = (n: typeof outer) => [
    n.transform.translateX,
    n.transform.translateY,
  ];
  expect([outer, inner, inner.children[0]].map(place)).toEqual([
    [100, 50],
    [10, 0],
    [5, 10],
  ]);
});

test("with no document size the stage is the captured nodes' page box", () => {
  const box = { type: "RECTANGLE", width: 50, height: 40 };
  const { css } = convertFigma({
    document: {},
    nodes: [
      { ...box, id: "1", name: "a", absoluteTransform: at(1000, -300) },
      { ...box, id: "2", name: "b", absoluteTransform: at(1100, -260) },
    ],
  });
  const { canvas } = parse(css);
  expect([canvas?.width, canvas?.height]).toEqual([150, 80]);
  const [a, b] = buildSceneGraph(parse(css)).children;
  expect([a.transform.translateX, a.transform.translateY]).toEqual([0, 0]);
  expect([b.transform.translateX, b.transform.translateY]).toEqual([100, 40]);
});

test("the stage has room for strokes, except where a frame clips them", () => {
  const strokes = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }];
  const box = { type: "RECTANGLE", width: 20, height: 20 };
  const stroked = { ...box, name: "s", strokes, strokeWeight: 4 };
  const stage = (node: Partial<FigmaCaptureNode>) => {
    const { css } = convertFigma({
      document: {},
      nodes: [
        {
          id: "1",
          name: "a",
          type: "FRAME",
          absoluteTransform: at(100, 50),
          ...node,
        },
      ],
    });
    const sheet = parse(css);
    const { translateX, translateY } =
      buildSceneGraph(sheet).children[0].transform;
    return [sheet.canvas?.width, sheet.canvas?.height, translateX, translateY];
  };
  expect(stage(stroked)).toEqual([24, 24, 2, 2]);
  // A flat line is as tall as its stroke.
  expect(stage({ ...stroked, height: 0 })).toEqual([24, 4, 2, 2]);
  expect(
    stage({ ...stroked, strokes: [{ ...strokes[0], visible: false }] }),
  ).toEqual([20, 20, 0, 0]);
  // The child reaches 1px past the frame's right edge, and its stroke 2px more.
  const children = [{ ...stroked, id: "2", relativeTransform: at(11, 5) }];
  const frame = { type: "FRAME", width: 30, height: 30, children };
  expect(stage(frame)).toEqual([33, 30, 0, 0]);
  expect(stage({ ...frame, clipsContent: true })).toEqual([30, 30, 0, 0]);
});

test("a moving layer exported without its rotated frame still moves along that frame's axes", () => {
  const move = (value: number, t: number) => ({
    t,
    value: { type: "FLOAT" as const, value },
  });
  const layer = {
    id: "2",
    name: "r",
    type: "RECTANGLE",
    width: 20,
    height: 20,
    relativeTransform: at(5, 0),
    tracks: [
      { property: "TRANSLATION_X", keyframes: [move(0, 0), move(100, 1)] },
    ],
    timelineDuration: 1,
  };
  // The frame is turned 90deg, with its origin at (300, 40) on the page.
  const absoluteTransform = [
    [0, -1, 300],
    [1, 0, 45],
  ];
  const alone = (node: Partial<FigmaCaptureNode>) =>
    convertFigma({
      document: {},
      nodes: [{ ...layer, absoluteTransform, ...node }],
    }).css;
  const css = alone({});
  const [frame] = buildSceneGraph(parse(css)).children;
  expect(frame.transform.rotate).toBeCloseTo(90);
  expect(frame.children[0].transform.rotate).toBe(0);
  expect(css).toContain("0% { transform: translateX(5px); }");
  expect(css).toContain("100% { transform: translateX(105px); }");
  // Its box still fills the stage: x 0..20, y 0..20.
  expect([frame.transform.translateX, frame.transform.translateY]).toEqual([
    20, -5,
  ]);
  // Still, or in an upright frame, it needs no wrapper.
  expect(alone({ tracks: [] })).not.toContain("type: group");
  expect(alone({ absoluteTransform: at(300, 40) })).not.toContain(
    "type: group",
  );
});

test("a Plugin API gradientTransform places the gradient", () => {
  const gradientStops = [
    { position: 0, color: { r: 1, g: 0, b: 0 } },
    { position: 1, color: { r: 0, g: 0, b: 1 } },
  ];
  const fill = (type: string, gradientTransform: number[][]) =>
    convertFigma({
      document: { width: 100, height: 100 },
      nodes: [
        {
          id: "1",
          name: "r",
          type: "RECTANGLE",
          width: 100,
          height: 100,
          fills: [{ type, gradientTransform, gradientStops }],
        },
      ],
    });
  // Top to bottom: gradient x follows node y.
  const down = fill("GRADIENT_LINEAR", [
    [0, 1, 0],
    [-1, 0, 1],
  ]);
  expect(down.css).toContain("linear-gradient(from 50px 0px to 50px 100px");
  expect(down.warnings).toEqual([]);
  const radial = fill("GRADIENT_RADIAL", at(0, 0));
  expect(radial.css).toContain("radial-gradient(circle 50px at 50px 50px");
});
