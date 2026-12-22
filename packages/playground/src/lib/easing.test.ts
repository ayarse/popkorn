import { describe, expect, test } from "bun:test";
import { applyEasing } from "@popkorn/player";
import {
  EASING_PRESETS,
  formatBezier,
  formatTimingFunction,
  KEYWORD_POINTS,
  matchPreset,
  parseEasing,
  toTimingFunction,
} from "./easing";
import { isEasing } from "./timeline-edits";

describe("parseEasing", () => {
  test("classifies keywords, beziers and raw values", () => {
    expect(parseEasing(" ease-out ")).toEqual({
      kind: "keyword",
      keyword: "ease-out",
      points: [0, 0, 0.58, 1],
    });
    expect(parseEasing("step-end")).toEqual({
      kind: "keyword",
      keyword: "step-end",
      points: null,
    });
    expect(parseEasing("cubic-bezier(.2, -0.5, 0.3,1.6)")).toEqual({
      kind: "bezier",
      points: [0.2, -0.5, 0.3, 1.6],
    });
    for (const raw of [
      "steps(4, end)",
      "linear(0, 0.5 40%, 1)",
      "var(--ease)",
      "cubic-bezier(1.2, 0, 0.3, 1)",
      "cubic-bezier(0.2, 0, 0.3)",
      "bogus",
    ])
      expect(parseEasing(raw)).toEqual({ kind: "raw" });
  });
});

describe("formatBezier", () => {
  test("rounds to 3 decimals and stays valid for the keyframe writer", () => {
    expect(formatBezier([0.123456, -0.00001, 1 / 3, 1.5])).toBe(
      "cubic-bezier(0.123, 0, 0.333, 1.5)",
    );
    for (const p of [
      [0, -0.6, 1, 1.6],
      [0.5, -0.004, 0.25, 2],
    ] as const) {
      const s = formatBezier([...p]);
      expect(isEasing(s)).toBe(true);
      expect(parseEasing(s).kind).toBe("bezier");
    }
  });
});

test("keyword points match the player's named curves", () => {
  for (const [kw, [x1, y1, x2, y2]] of Object.entries(KEYWORD_POINTS))
    for (const t of [0.1, 0.35, 0.5, 0.8])
      expect(applyEasing(t, kw as "ease")).toBeCloseTo(
        applyEasing(t, { type: "cubic-bezier", x1, y1, x2, y2 }),
        5,
      );
});

test("every preset is a player-supported easing and matches itself", () => {
  for (const p of EASING_PRESETS) {
    expect(isEasing(p.value)).toBe(true);
    expect(toTimingFunction(p.value)).not.toBeNull();
    expect(matchPreset(p.value)).toBe(p);
  }
  expect(matchPreset("cubic-bezier(.34,1.56,.64,1)")?.label).toBe("Back out");
  expect(matchPreset("cubic-bezier(0.25, 0.1, 0.25, 1)")).toBeUndefined();
});

test("toTimingFunction covers steps for plotting", () => {
  expect(toTimingFunction("steps(3, start)")).toEqual({
    type: "steps",
    count: 3,
    position: "jump-start",
  });
  expect(toTimingFunction("steps(2)")).toEqual({
    type: "steps",
    count: 2,
    position: "jump-end",
  });
  expect(toTimingFunction("step-end")).toBe("step-end");
  expect(toTimingFunction("var(--e)")).toBeNull();
});

test("formatTimingFunction round-trips player values", () => {
  expect(formatTimingFunction("ease-in")).toBe("ease-in");
  expect(
    formatTimingFunction({
      type: "cubic-bezier",
      x1: 0.1,
      y1: -0.5,
      x2: 0.3,
      y2: 1,
    }),
  ).toBe("cubic-bezier(0.1, -0.5, 0.3, 1)");
  expect(
    formatTimingFunction({ type: "steps", count: 3, position: "jump-start" }),
  ).toBe("steps(3, jump-start)");
  const lin = formatTimingFunction({
    type: "linear",
    points: [
      { input: 0, output: 0 },
      { input: 0.4, output: 1.2 },
      { input: 1, output: 1 },
    ],
  });
  expect(lin).toBe("linear(0 0%, 1.2 40%, 1 100%)");
  expect(isEasing(lin)).toBe(true);
});

test("bounce and elastic presets start at 0, end at 1 and read back as drawn", () => {
  const at = (label: string, t: number) => {
    const p = EASING_PRESETS.find((x) => x.label === label)!;
    return applyEasing(t, toTimingFunction(p.value)!);
  };
  for (const label of ["Bounce out", "Elastic out"]) {
    expect(at(label, 0)).toBe(0);
    expect(at(label, 1)).toBe(1);
  }
  expect(at("Bounce out", 1 / 2.75)).toBeCloseTo(1, 1); // first landing
  expect(at("Bounce out", 1.5 / 2.75)).toBeCloseTo(0.75, 2); // top of the rebound
  expect(at("Elastic out", 0.15)).toBeGreaterThan(1.3);
  expect(toTimingFunction("linear(0, 0.5 40%, 1)")).toEqual({
    type: "linear",
    points: [
      { input: 0, output: 0 },
      { input: 0.4, output: 0.5 },
      { input: 1, output: 1 },
    ],
  });
});
