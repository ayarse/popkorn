import { expect, test } from "bun:test";
import {
  applyCommandsToPath,
  computePathBounds,
  flattenToSubpaths,
  type PathSink,
  parsePath,
} from "./path-parser.js";

test("parsePath splits compact concatenated decimals into separate numbers", () => {
  // Compact SVG notation: ".2-1.96" must tokenize as -0.2, -1.96, not one number.
  const commands = parsePath("M0 0a.99.99 0 0 1-.2-1.96");

  expect(commands.length).toBe(2);
  expect(commands[0]).toEqual({ type: "M", x: 0, y: 0 });

  const arc = commands[1];
  expect(arc.type).toBe("A");
  if (arc.type !== "A") throw new Error("expected arc command");
  expect(arc.rx).toBeCloseTo(0.99);
  expect(arc.ry).toBeCloseTo(0.99);
  expect(arc.angle).toBe(0);
  expect(arc.largeArc).toBe(false);
  expect(arc.sweep).toBe(true);
  expect(arc.x).toBeCloseTo(-0.2);
  expect(arc.y).toBeCloseTo(-1.96);

  for (const cmd of commands) {
    for (const value of Object.values(cmd)) {
      if (typeof value === "number") {
        expect(Number.isNaN(value)).toBe(false);
      }
    }
  }
});

// SVG arc flags are single chars; svgo glues them onto the following number.
// Each case asserts flags AND the endpoint (no NaN from a swallowed coordinate).
const arcFlagCases: Array<{
  d: string;
  largeArc: boolean;
  sweep: boolean;
  x: number;
  y: number;
}> = [
  { d: "M0 0a5 5 0 011.5.5", largeArc: false, sweep: true, x: 1.5, y: 0.5 },
  { d: "M0 0a.5.5 0 01.3.3", largeArc: false, sweep: true, x: 0.3, y: 0.3 },
  { d: "M0 0A5 5 0 1 1 1.5.5", largeArc: true, sweep: true, x: 1.5, y: 0.5 },
  { d: "M0 0a5 5 0 105 5", largeArc: true, sweep: false, x: 5, y: 5 },
];

for (const c of arcFlagCases) {
  test(`parsePath reads packed/spaced arc flags: ${c.d}`, () => {
    const commands = parsePath(c.d);
    const arc = commands[1];
    expect(arc.type).toBe("A");
    if (arc.type !== "A") throw new Error("expected arc command");
    expect(arc.largeArc).toBe(c.largeArc);
    expect(arc.sweep).toBe(c.sweep);
    expect(arc.x).toBeCloseTo(c.x);
    expect(arc.y).toBeCloseTo(c.y);

    for (const cmd of commands) {
      for (const value of Object.values(cmd)) {
        if (typeof value === "number") {
          expect(Number.isNaN(value)).toBe(false);
        }
      }
    }
  });
}

test("Z returns the pen to the subpath start for render and flatten alike", () => {
  const cmds = parsePath("M0 0 L10 10 Z H5");
  const lines: number[][] = [];
  const noop = () => {};
  const sink: PathSink = {
    moveTo: noop,
    lineTo: (x, y) => lines.push([x, y]),
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    ellipse: noop,
    closePath: noop,
  };
  applyCommandsToPath(sink, cmds);
  expect(lines.at(-1)).toEqual([5, 0]);
  expect(flattenToSubpaths(cmds)[0].at(-1)).toEqual({ x: 5, y: 0 });
});

test("truncated commands end the path at the last complete command", () => {
  const m = { type: "M", x: 0, y: 0 };
  const l = { type: "L", x: 1, y: 1 };
  expect(parsePath("M0 0a1 1 0 0")).toEqual([m]);
  expect(parsePath("M0 0 a5 5 0 1.5 5 5")).toEqual([m]);
  expect(parsePath("M0 0 L1 1 C1 2 3 4 5")).toEqual([m, l]);
  expect(parsePath("M0 0 L1 1 Q1 2 3")).toEqual([m, l]);
  expect(parsePath("M0 0 L1 1 L2")).toEqual([m, l]);
  expect(parsePath("M0 0 L1 1 L2 Z")).toEqual([m, l]);
  expect(parsePath("M0")).toEqual([]);
});

// Bounds cull, crop filter layers and gate stroke hit-testing, so they must cover the drawn curve.
test("computePathBounds covers arcs and reflected S/T control points", () => {
  const box = (d: string) => computePathBounds(parsePath(d));
  const semi = box("M100 200 A100 100 0 0 1 300 200");
  expect(semi.y).toBeCloseTo(100, 9);
  expect(semi.height).toBeCloseTo(100, 9);
  // A quarter arc adds nothing beyond its ends.
  expect(box("M0 10 A10 10 0 0 1 10 0")).toEqual({
    x: 0,
    y: 0,
    width: 10,
    height: 10,
  });

  for (const d of [
    "M100 200 A100 100 0 0 1 300 200",
    "M100 200 A100 100 0 0 0 300 200",
    "M10 10 A80 30 35 1 0 60 40",
    "M10 10 A80 30 -70 1 1 60 40",
    "M10 10 A80 30 35 0 1 60 40",
    "M0 100 Q50 0 100 100 T200 100",
    "M0 0 C0 90 40 90 50 0 S90 -20 100 0",
  ]) {
    const b = box(d);
    for (const p of flattenToSubpaths(parsePath(d)).flat()) {
      expect(p.x).toBeGreaterThanOrEqual(b.x - 1e-9);
      expect(p.x).toBeLessThanOrEqual(b.x + b.width + 1e-9);
      expect(p.y).toBeGreaterThanOrEqual(b.y - 1e-9);
      expect(p.y).toBeLessThanOrEqual(b.y + b.height + 1e-9);
    }
  }
});
