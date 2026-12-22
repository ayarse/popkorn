import { describe, expect, test } from "bun:test";
import type { Selection } from "./scene-keys";
import {
  alignDeltas,
  childKeys,
  clickScope,
  clickTarget,
  deeperTarget,
  marqueeSelection,
  moveDelta,
  quadsTouch,
  rectQuad,
  toggleIn,
  topmost,
  unionBox,
} from "./select-logic";
import type { Box } from "./snap";

const s = (key: string): Selection => ({
  selector: `#n${key}`,
  id: `n${key}`,
  key,
});

describe("click depth", () => {
  test("flat scene: a click selects the hit shape itself", () => {
    expect(clickTarget("@3", null)).toBe("@3");
    expect(clickTarget("@3", "@1")).toBe("@3");
  });
  test("a click selects the top-level ancestor", () => {
    expect(clickTarget("@1.2.0", null)).toBe("@1");
    expect(clickTarget("@1.2.0", "@0")).toBe("@1");
  });
  test("clicking inside the selection keeps it; no deeper on re-click", () => {
    expect(clickTarget("@1.2.0", "@1")).toBe("@1");
    expect(clickTarget("@1.2.0", "@1.2")).toBe("@1.2");
  });
  test("inside a group, a click picks siblings at the same depth", () => {
    expect(clickTarget("@1.3.0", "@1.2")).toBe("@1.3");
    expect(clickTarget("@2.0", "@1.2")).toBe("@2");
  });
  test("@10 is not inside @1", () => {
    expect(clickTarget("@10.0", "@1.0")).toBe("@10");
  });
  test("a selected node holding the hit wins, the deepest one first", () => {
    // Mixed depths: primary @2, plus a deep @1.2.0 picked by Cmd+Shift-click.
    expect(clickTarget("@1.2.0", "@2", false, ["@1.2.0", "@2"])).toBe("@1.2.0");
    expect(clickTarget("@1.2.0", "@2", false, ["@1", "@1.2", "@2"])).toBe(
      "@1.2",
    );
    expect(clickTarget("@1.3", "@2", false, ["@1.2.0", "@2"])).toBe("@1");
  });
  test("Cmd/Ctrl selects the deepest hit", () => {
    expect(clickTarget("@1.2.0", null, true)).toBe("@1.2.0");
  });
  test("double-click goes one level deeper, else null", () => {
    expect(deeperTarget("@1.2.0", "@1")).toBe("@1.2");
    expect(deeperTarget("@1.2.0", "@1.2")).toBe("@1.2.0");
    expect(deeperTarget("@1.2.0", "@1.2.0")).toBeNull();
    expect(deeperTarget("@3", "@1")).toBeNull();
    expect(deeperTarget("@3", null)).toBeNull();
  });
});

describe("selection sets", () => {
  test("toggle adds as primary and removes", () => {
    const a = s("@0");
    const b = s("@1");
    expect(toggleIn([a], b)).toEqual([a, b]);
    expect(toggleIn([a, b], { ...a })).toEqual([b]);
  });
  test("topmost drops nodes under a selected ancestor", () => {
    expect(topmost(["@1.2", "@0", "@1", "@1"])).toEqual(["@0", "@1"]);
  });
  test("marquee with Shift toggles against the start set", () => {
    const [a, b, c] = [s("@0"), s("@1"), s("@2")];
    expect(marqueeSelection([a, b], [b, c], false)).toEqual([b, c]);
    expect(marqueeSelection([a, b], [b, c], true)).toEqual([a, c]);
  });
});

describe("quad intersection", () => {
  const rect = rectQuad({ x: 0, y: 0 }, { x: 10, y: 10 });
  test("touching, not containment", () => {
    expect(quadsTouch(rect, rectQuad({ x: 8, y: 8 }, { x: 20, y: 20 }))).toBe(
      true,
    );
    expect(quadsTouch(rect, rectQuad({ x: 11, y: 0 }, { x: 20, y: 5 }))).toBe(
      false,
    );
  });
  test("a rotated quad uses its real outline, not its bounding box", () => {
    // Diamond centred at (20, 20); its bounding box reaches (10, 10), the diamond does not.
    const diamond = [
      { x: 20, y: 10 },
      { x: 30, y: 20 },
      { x: 20, y: 30 },
      { x: 10, y: 20 },
    ];
    expect(
      quadsTouch(rectQuad({ x: 9, y: 9 }, { x: 13, y: 13 }), diamond),
    ).toBe(false);
    expect(
      quadsTouch(rectQuad({ x: 9, y: 9 }, { x: 16, y: 16 }), diamond),
    ).toBe(true);
  });
  test("a flat line quad is hit when crossed", () => {
    const line = [
      { x: 0, y: 0 },
      { x: 20, y: 20 },
      { x: 20, y: 20 },
      { x: 0, y: 0 },
    ];
    expect(quadsTouch(rectQuad({ x: 8, y: 9 }, { x: 12, y: 11 }), line)).toBe(
      true,
    );
    expect(quadsTouch(rectQuad({ x: 12, y: 0 }, { x: 18, y: 6 }), line)).toBe(
      false,
    );
  });
  test("union box", () => {
    expect(
      unionBox([rect, rectQuad({ x: -5, y: 4 }, { x: 3, y: 30 })]),
    ).toEqual({ minX: -5, minY: 0, maxX: 10, maxY: 30 });
    expect(unionBox([])).toBeNull();
  });
});

describe("move delta", () => {
  const drag = { x0: 100, y0: 100, x: 300, y: 90, mod: false };
  test("Shift-drag of (200, -10) is a pure horizontal move", () => {
    expect(moveDelta({ ...drag, shift: true, snap: null }, 5)).toEqual({
      dx: 200,
      dy: 0,
      guides: [],
    });
  });
  test("the axis lock holds even when a snap target would pull the other axis", () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    // A target whose top edge sits 3px above the box would snap y without the lock.
    const targets = [{ minX: 500, minY: -3, maxX: 600, maxY: 50 }];
    const free = moveDelta(
      { ...drag, y: 100, shift: false, snap: { box, targets } },
      5,
    );
    expect(free.dy).toBe(-3);
    const locked = moveDelta(
      { ...drag, shift: true, snap: { box, targets } },
      5,
    );
    expect(locked.dx).toBe(200);
    expect(locked.dy).toBe(0);
    expect(locked.guides.every((g) => g.axis === "x")).toBe(true);
  });
});

test("select all: the children of the primary's parent, or the top level", () => {
  expect(childKeys(clickScope(null), 3)).toEqual(["@0", "@1", "@2"]);
  expect(childKeys(clickScope("@1"), 2)).toEqual(["@0", "@1"]);
  expect(childKeys(clickScope("@1.0.2"), 2)).toEqual(["@1.0.0", "@1.0.1"]);
});

test("alignDeltas: edges, centres and equal gaps", () => {
  const box = (minX: number, maxX: number): Box => ({
    minX,
    maxX,
    minY: minX * 2,
    maxY: maxX * 2,
  });
  const boxes = [box(50, 60), box(0, 10), box(12, 32)];
  expect(alignDeltas(boxes, "left")).toEqual([-50, 0, -12]);
  expect(alignDeltas(boxes, "right")).toEqual([0, 50, 28]);
  expect(alignDeltas(boxes, "center")).toEqual([-25, 25, 8]);
  expect(alignDeltas(boxes, "bottom")).toEqual([0, 100, 56]);
  // Outer two stay; 60 long, 40 filled, so two gaps of 10.
  expect(alignDeltas(boxes, "distribute-x")).toEqual([0, 0, 8]);
  expect(alignDeltas(boxes, "distribute-y")).toEqual([0, 0, 16]);
});
