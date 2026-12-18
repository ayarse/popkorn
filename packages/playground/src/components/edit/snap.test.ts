import { describe, expect, test } from "bun:test";
import { type Box, snapMove, snapTargets } from "./snap";

const box = (minX: number, minY: number, w: number, h: number): Box => ({
  minX,
  minY,
  maxX: minX + w,
  maxY: minY + h,
});

describe("snapMove", () => {
  test("edge-to-edge inside tolerance snaps", () => {
    // Moving right edge 10 + 3 = 13 lands on target left edge 15.
    const r = snapMove(box(0, 0, 10, 10), 3, 100, [box(15, 500, 10, 10)]);
    expect(r.dx).toBe(5);
    expect(r.dy).toBe(100);
  });

  test("exactly tolerance snaps, just outside does not", () => {
    const t = [box(20, 500, 10, 10)];
    expect(snapMove(box(0, 0, 10, 10), 5, 100, t).dx).toBe(10);
    const r = snapMove(box(0, 0, 10, 10), 4.9, 100, t);
    expect(r.dx).toBe(4.9);
    expect(r.guides).toEqual([]);
  });

  test("centre-to-centre", () => {
    // Moving centre 5 + 47 = 52 meets target centre 50; edges are 8+ px away.
    const r = snapMove(box(0, 0, 10, 10), 47, 300, [box(30, 500, 40, 40)]);
    expect(r.dx).toBe(50 - 5);
  });

  test("both axes snap to different targets", () => {
    const r = snapMove(box(0, 0, 10, 10), 98, 199, [
      box(100, 500, 10, 10),
      box(500, 200, 10, 10),
    ]);
    expect(r.dx).toBe(100);
    expect(r.dy).toBe(200);
  });

  test("ties prefer an edge pair over a centre pair", () => {
    // Moved x 2..22: centre 12 is 3 from the first target's centre 15, max edge 22 is 3 from the second's left 25.
    const centreT = box(-35, 500, 100, 10);
    const edgeT = box(25, 600, 10, 10);
    const r = snapMove(box(0, 0, 20, 10), 2, 300, [centreT, edgeT]);
    expect(r.dx).toBe(5);
  });

  test("nearest of several targets wins", () => {
    const r = snapMove(box(0, 0, 10, 10), 0, 300, [
      box(14, 500, 5, 5),
      box(11, 600, 5, 5),
      box(13, 700, 5, 5),
    ]);
    expect(r.dx).toBe(1);
  });

  test("guide axis/at/from/to for a known case", () => {
    // Moved box x 20..30, y 50..60; target x 30..40, y 0..10: left edge meets at x = 30.
    const r = snapMove(box(0, 0, 10, 10), 18, 50, [box(30, 0, 10, 10)]);
    expect(r.dx).toBe(20);
    expect(r.guides).toEqual([{ axis: "x", at: 30, from: 0, to: 60 }]);
  });

  test("coincident targets each produce a guide", () => {
    const r = snapMove(box(0, 0, 10, 10), 49, 300, [
      box(50, 0, 3, 3),
      box(50, 100, 12, 12),
      box(50, 1000, 3, 3),
    ]);
    expect(r.dx).toBe(50);
    expect(r.guides.map((g) => [g.axis, g.at, g.from, g.to])).toEqual([
      ["x", 50, 0, 310],
      ["x", 50, 100, 310],
      ["x", 50, 300, 1003],
    ]);
  });

  test("empty targets return the input delta", () => {
    expect(snapMove(box(0, 0, 10, 10), 3, 4, [])).toEqual({
      dx: 3,
      dy: 4,
      guides: [],
    });
  });
});

describe("snapTargets", () => {
  test("rotated quad gives its axis-aligned bounds", () => {
    const diamond = [
      { x: 10, y: 0 },
      { x: 20, y: 10 },
      { x: 10, y: 20 },
      { x: 0, y: 10 },
    ];
    expect(snapTargets([diamond])).toEqual([
      { minX: 0, minY: 0, maxX: 20, maxY: 20 },
    ]);
  });

  test("skips empty and non-finite quads", () => {
    const bad = [
      { x: 0, y: 0 },
      { x: Number.NaN, y: 1 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const good = [
      { x: 1, y: 2 },
      { x: 3, y: 2 },
      { x: 3, y: 4 },
      { x: 1, y: 4 },
    ];
    expect(snapTargets([[], bad, good])).toEqual([
      { minX: 1, minY: 2, maxX: 3, maxY: 4 },
    ]);
  });
});
