import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import {
  buildKeyframeTracks,
  interpolateKeyframes,
} from "./animation/keyframes.js";
import {
  getPropHandler,
  gradientsCompatible,
  interpolateColor,
  interpolateGradient,
  interpolatePath,
  interpolateProp,
  pathsCompatible,
} from "./animation/registry.js";
import { parseColor } from "./renderer/color.js";
import { computeTrim } from "./renderer/stroke.js";
import type { GradientData } from "./renderer/types.js";
import { buildSceneGraph } from "./scene/builder.js";
import { matchPaths } from "./scene/morph.js";
import {
  createSceneNode,
  resetNodeToBase,
  snapshotNode,
} from "./scene/node.js";
import {
  computePathBounds,
  computePathLength,
  dropCollapsed,
  outlineLength,
  parsePath,
} from "./scene/path-parser.js";
import type { PathData, SceneNode } from "./scene/types.js";

function firstNode(css: string): SceneNode {
  return buildSceneGraph(parse(css)).children[0];
}

const grad = (stops: [number, string][], angle = 0): GradientData => ({
  type: "linear-gradient",
  angle,
  stops: stops.map(([offset, color]) => ({ offset, color })),
});

// --- (1) gradient lerp -------------------------------------------------------

test("interpolateGradient: offset and color lerp at the midpoint", () => {
  const a = grad([
    [0, "#000000"],
    [1, "#ff0000"],
  ]);
  const b = grad([
    [0.4, "#ffffff"],
    [1, "#0000ff"],
  ]);
  const mid = interpolateGradient(a, b, 0.5) as GradientData;
  expect(mid.stops[0].offset).toBeCloseTo(0.2, 6);
  const c0 = parseColor(mid.stops[0].color);
  expect(c0.r).toBe(128); // (0 + 255)/2 rounded
  const c1 = parseColor(mid.stops[1].color);
  expect(c1.r).toBe(128); // ff -> 00
  expect(c1.b).toBe(128); // 00 -> ff
});

test("gradientsCompatible: type mismatch and stop-count mismatch are incompatible", () => {
  const lin = grad([
    [0, "#000"],
    [1, "#fff"],
  ]);
  const rad: GradientData = { type: "radial-gradient", stops: lin.stops };
  const threeStops = grad([
    [0, "#000"],
    [0.5, "#888"],
    [1, "#fff"],
  ]);
  expect(gradientsCompatible(lin, threeStops)).toBe(false);
  expect(gradientsCompatible(lin, rad)).toBe(false);
});

test("interpolateProp: incompatible gradients step to the departing value", () => {
  const handler = getPropHandler("fill")!;
  const a = grad([
    [0, "#000"],
    [1, "#fff"],
  ]);
  const b = grad([
    [0, "#000"],
    [0.5, "#888"],
    [1, "#fff"],
  ]);
  // Mid-segment holds `from`; never crashes on the mismatched stop counts.
  expect(interpolateProp(handler, a, b, 0.5)).toBe(a);
});

// --- (2) gradient deep-copy on reset ----------------------------------------

test("resetNodeToBase: mutating a live gradient stop does not corrupt the base", () => {
  const node = createSceneNode("g", "rect");
  node.shapeData = {
    type: "rect",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rx: 0,
    ry: 0,
  };
  node.fillGradient = grad([
    [0, "#ff0000"],
    [1, "#0000ff"],
  ]);
  node.base = snapshotNode(node);

  resetNodeToBase(node);
  // Corrupt the live stops.
  node.fillGradient!.stops[0].offset = 0.9;
  node.fillGradient!.stops[0].color = "#00ff00";

  // A fresh reset must restore pristine authored stops.
  resetNodeToBase(node);
  expect(node.fillGradient!.stops[0].offset).toBe(0);
  expect(node.fillGradient!.stops[0].color).toBe("#ff0000");
  // The base itself must never have aliased the live array.
  expect(node.base.fillGradient!.stops[0].offset).toBe(0);
});

// --- (3) path morph midpoint -------------------------------------------------

test("interpolatePath: numeric args lerp pairwise at the midpoint", () => {
  const a = parsePath("M0 0 L10 0");
  const b = parsePath("M0 0 L20 40");
  const mid = interpolatePath(a, b, 0.5);
  const l = mid[1] as { type: "L"; x: number; y: number };
  expect(l.type).toBe("L");
  expect(l.x).toBeCloseTo(15, 6);
  expect(l.y).toBeCloseTo(20, 6);
});

test("interpolatePath: cubic control points lerp pairwise", () => {
  const a = parsePath("M0 0 C0 0 10 10 20 20");
  const b = parsePath("M0 0 C0 0 30 10 40 20");
  const mid = interpolatePath(a, b, 0.5);
  const c = mid[1] as { type: "C"; x2: number; x: number };
  expect(c.x2).toBeCloseTo(20, 6);
  expect(c.x).toBeCloseTo(30, 6);
});

// --- (4) incompatible path steps --------------------------------------------

test("pathsCompatible / interpolateProp: mismatched command sequences step", () => {
  const a = parsePath("M0 0 L10 0");
  const b = parsePath("M0 0 C0 0 5 5 10 0"); // L vs C at index 1
  expect(pathsCompatible(a, b)).toBe(false);
  const handler = getPropHandler("d")!;
  expect(interpolateProp(handler, a, b, 0.5)).toBe(a);
});

// --- (5) outline-length cache invalidates during a morph --------------------

test("outlineLength cache invalidates when d morphs (trim tracks the new length)", () => {
  const css = `
    #p {
      type: path;
      d: 'M0 0 L100 0';
      stroke: #000;
      stroke-width: 1;
      trim-end: 50%;
      animation: grow 1s linear 1;
    }
    @keyframes grow {
      0% { d: 'M0 0 L100 0'; }
      100% { d: 'M0 0 L300 0'; }
    }
  `;
  const node = firstNode(css);

  // Base state: 100-unit outline, half trimmed -> a 50-unit dash window.
  resetNodeToBase(node);
  expect(outlineLength(node)).toBeCloseTo(100, 6);
  const baseTrim = computeTrim(node)!;

  // Sample at the end: the morphed path is 300 units long. The registry's `d`
  // apply must have flagged the outline-length cache dirty for this to update.
  resetNodeToBase(node);
  interpolateKeyframes(node, node.animations[0].tracks, 1);
  expect((node.shapeData as PathData).commands[1]).toMatchObject({ x: 300 });
  expect(outlineLength(node)).toBeCloseTo(300, 6);
  const endTrim = computeTrim(node)!;
  // trim-end 50% of a longer outline => a longer visible dash than at base.
  expect(endTrim.length).toBeGreaterThan(baseTrim.length);
});

// --- gradient animates end-to-end through the pipeline ----------------------

test("fill gradient animates through @keyframes (interpolated at the midpoint)", () => {
  const css = `
    #r {
      type: rect; x: 0; y: 0; width: 10; height: 10;
      fill: linear-gradient(0deg, #000000 0%, #ffffff 100%);
      animation: recolor 1s linear 1;
    }
    @keyframes recolor {
      0% { fill: linear-gradient(0deg, #000000 0%, #ffffff 100%); }
      100% { fill: linear-gradient(0deg, #ff0000 0%, #ffffff 100%); }
    }
  `;
  const node = firstNode(css);
  resetNodeToBase(node);
  interpolateKeyframes(node, node.animations[0].tracks, 0.5);
  expect(parseColor(node.fillGradient!.stops[0].color).r).toBe(128);
});

// --- (n) named / hsl color parsing ------------------------------------------

test("parseColor: named color resolves (not black)", () => {
  expect(parseColor("red")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
});

test("parseColor: hsl() resolves", () => {
  // hsl(120,100%,50%) == pure green
  expect(parseColor("hsl(120, 100%, 50%)")).toEqual({
    r: 0,
    g: 255,
    b: 0,
    a: 1,
  });
});

test("interpolateColor: named endpoints interpolate through color, not black", () => {
  const mid = parseColor(interpolateColor("red", "blue", 0.5));
  // was rgb(0,0,0) before named-color support
  expect(mid.r).toBe(128);
  expect(mid.b).toBe(128);
  expect(mid.r + mid.g + mid.b).toBeGreaterThan(0);
});

test("builder: fill: hsl(...) produces a non-null fill", () => {
  const node = firstNode(`
    #r { type: rect; x: 0; y: 0; width: 10; height: 10; fill: hsl(120, 100%, 50%); }
  `);
  expect(node.fill).not.toBeNull();
  expect(node.fill).not.toBeUndefined();
  expect(parseColor(node.fill as string)).toEqual({ r: 0, g: 255, b: 0, a: 1 });
});

test("builder: fill: red (named color) resolves to #ff0000-equivalent", () => {
  const node = firstNode(`
    #r { type: rect; x: 0; y: 0; width: 10; height: 10; fill: red; }
  `);
  expect(node.fill).not.toBeNull();
  expect(node.fill).not.toBeUndefined();
  expect(parseColor(node.fill as string)).toEqual({ r: 255, g: 0, b: 0, a: 1 });
});

// --- (6) mismatched paths are matched at build time -------------------------

const SQUARE = "M0 0 L100 0 L100 100 L0 100 Z";
const letters = (p: PathData["commands"]) => p.map((c) => c.type).join("");

test("matchPaths: one structure, same outlines, across counts, arcs and holes", () => {
  const paths = [
    SQUARE,
    "M50 0 L100 100 L0 100 Z",
    "M0 50 A50 50 0 1 1 100 50 A50 50 0 1 1 0 50 Z",
    // Opposite winding, with a hole.
    "M0 0 L0 100 L100 100 L100 0 Z M30 30 L70 30 L70 70 L30 70 Z",
    "M0 0 Q50 -50 100 0 T200 0 H250 V50",
  ].map(parsePath);
  const out = matchPaths(paths)!;
  expect(new Set(out.map(letters)).size).toBe(1);
  out.forEach((p, i) => {
    expect(computePathLength(p)).toBeCloseTo(computePathLength(paths[i]), 0);
    if (i === 2 || i === 4) return; // computePathBounds is loose on arcs and control points
    const [a, b] = [computePathBounds(p), computePathBounds(paths[i])];
    for (const k of ["x", "y", "width", "height"] as const)
      expect(a[k]).toBeCloseTo(b[k], 1);
  });
});

test("matchPaths: aligns start point and winding, so a re-drawn square stays still", () => {
  // Same square from another corner, the other way round, closed by hand.
  const other = "M100 100 L100 0 L0 0 L0 100 L100 100 Z";
  const [a, b] = matchPaths([parsePath(SQUARE), parsePath(other)])!;
  const mid = interpolatePath(a, b, 0.5);
  expect(computePathLength(mid)).toBeCloseTo(400, 3);
});

test("matchPaths: a hole keeps its winding against a turned outline", () => {
  const ring = "M0 0 L0 100 L100 100 L100 0 Z M30 30 L70 30 L70 70 L30 70 Z";
  const [, r] = matchPaths([parsePath(SQUARE), parsePath(ring)])!;
  const signed = (from: number, to: number) => {
    const pts = r.slice(from, to).filter((c) => "x" in c) as {
      x: number;
      y: number;
    }[];
    return pts.reduce((sum, p, i) => {
      const q = pts[(i + 1) % pts.length];
      return sum + p.x * q.y - q.x * p.y;
    }, 0);
  };
  const second = r.findIndex((c, i) => i > 0 && c.type === "M");
  expect(signed(0, second) * signed(second, r.length)).toBeLessThan(0);
});

test("matchPaths: paths that already pair keep their authored correspondence", () => {
  const turned = "M100 0 L100 100 L0 100 L0 0 Z"; // same letters, next corner
  const paths = [SQUARE, turned, "M50 0 L100 100 L0 100 Z"].map(parsePath);
  const [a, b] = matchPaths(paths)!;
  const want = interpolatePath(paths[0], paths[1], 0.5);
  const got = interpolatePath(a, b, 0.5);
  expect(computePathLength(got)).toBeCloseTo(computePathLength(want), 3);
});

const MORPH = (easing: string) => `
  #p { type: path; d: '${SQUARE}'; fill: #000; animation: m 1s ${easing} infinite; }
  @keyframes m { 50% { d: 'M50 0 L100 100 L0 100 Z'; } 100% { d: '${SQUARE}'; } }
`;

test("a mismatched d morph interpolates, through the implicit base keyframe too", () => {
  const warnings: string[] = [];
  const root = buildSceneGraph(parse(MORPH("linear")), (w) => warnings.push(w));
  const node = root.children[0];
  expect(warnings).toEqual([]);
  resetNodeToBase(node);
  interpolateKeyframes(node, node.animations[0].tracks, 0.25, "linear");
  const sd = node.shapeData as PathData;
  // Half way from the square's flat top to the triangle's point.
  const length = computePathLength(sd.commands);
  expect(length).toBeGreaterThan(330);
  expect(length).toBeLessThan(395);
});

test("held keyframes keep the paths exactly as written", () => {
  const node = firstNode(MORPH("step-end"));
  expect((node.shapeData as PathData).commands).toEqual(parsePath(SQUARE));
  expect(letters(node.animations[0].tracks[0].stops[0].value as never)).toBe(
    "MLLZ",
  );
});

test("a mismatched clip-path and a state transition are matched too", () => {
  const node = firstNode(`
    #p { type: path; d: '${SQUARE}'; clip-path: path('${SQUARE}');
      transition: d 1s; animation: c 1s infinite;
      &:hover { d: 'M50 0 L100 100 L0 100 Z'; } }
    @keyframes c { 50% { clip-path: path('M50 0 L100 100 L0 100 Z'); } }
  `);
  const hover = node.hoverStyles!.overrides!.d as PathData["commands"];
  expect(pathsCompatible((node.shapeData as PathData).commands, hover)).toBe(
    true,
  );
  const clip = node.base.clipPath as { commands: PathData["commands"] };
  const stop = node.animations[0].tracks[0].stops[0].value;
  expect(pathsCompatible(clip.commands, stop as PathData["commands"])).toBe(
    true,
  );
});

test("a subpath that hasn't grown yet is not painted", () => {
  const two = `${SQUARE} M30 30 L70 30 L70 70 Z`;
  const node = firstNode(`
    #p { type: path; d: '${SQUARE}'; stroke: #000; animation: m 1s linear infinite; }
    @keyframes m { 50% { d: '${two}'; } }
  `);
  expect(node.growsSubpaths).toBe(true);
  const rest = (node.shapeData as PathData).commands;
  const subpaths = (p: typeof rest) => p.filter((c) => c.type === "M").length;
  expect(subpaths(rest)).toBe(2);
  expect(subpaths(dropCollapsed(rest))).toBe(1);
  const full = node.animations[0].tracks[0].stops[0].value as typeof rest;
  expect(dropCollapsed(full)).toBe(full);
});

test("a morph to an empty path steps and says so", () => {
  const warnings: string[] = [];
  buildSceneGraph(
    parse(`#p { type: path; d: '${SQUARE}'; animation: m 1s; }
      @keyframes m { 0% { d: '${SQUARE}'; } 100% { d: 'M5 5'; } }`),
    (w) => warnings.push(w),
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("@keyframes m: d paths");
});
