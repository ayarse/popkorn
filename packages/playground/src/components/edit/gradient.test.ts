import { describe, expect, test } from "bun:test";
import * as G from "@/components/edit/gradient";
import { parse } from "../../../../popkorn-parser/src/parser";
import { buildSceneGraph } from "../../../../popkorn-player/src/scene/builder";
import { parsePaint } from "../../../../popkorn-player/src/scene/value-parsers";

const fmt = G.formatGradient;
const must = (v: string) => {
  const g = G.parseGradient(v);
  if (!g) throw new Error(`unparsed: ${v}`);
  return g;
};

/** The player's own reading of `fill: v`. */
function playerGradient(v: string) {
  const ast = parse(`#a { type: rect; fill: ${v}; }`);
  const decl = ast.rules[0].declarations.find((d) => d.property === "fill");
  const p = decl && parsePaint(decl.value);
  return p?.type === "gradient" ? p.gradient : null;
}

const EDITABLE = [
  "linear-gradient(90deg, #ff0000 0%, #0000ff 100%)",
  "linear-gradient(#fff, rgb(0, 0, 0) 40%, red)",
  "linear-gradient(0.25turn in oklab, #0011ff, #fff300)",
  "linear-gradient(from 0 0 to 100 0, #000, #fff)",
  "radial-gradient(#ffffff 0%, #000000 100%)",
  "radial-gradient(circle 40 at 10 20 from 5 5, #fff, #000)",
  "conic-gradient(from 0deg, #ff0000 0deg, #00ff00 120deg, #0000ff 240deg)",
  "conic-gradient(in oklch longer hue, #0011ff, #fff300, #0011ff)",
];

describe("gradient", () => {
  test("untouched input formats back byte-identical", () => {
    for (const v of [...EDITABLE, "linear-gradient(90deg,#f00   0%,#00f)"])
      expect(fmt(must(v))).toBe(v);
  });

  test("falls back on what the editor can't round-trip", () => {
    for (const v of [
      "repeating-linear-gradient(45deg, #222 0%, #eee 10%)",
      "linear-gradient(#f00, 30%, #00f)",
      "linear-gradient(#f00 10% 20%, #00f)",
      "linear-gradient(calc(45deg + 1deg), #f00, #00f)",
      "linear-gradient(#f00, #00f), linear-gradient(#0f0, #000)",
      "linear-gradient(to right, #f00, #00f)",
      "radial-gradient(ellipse at 10 20, #f00, #00f)",
      "linear-gradient(#f00 10px, #00f)",
      "linear-gradient(in oklab 90deg, #f00, #00f)",
      "linear-gradient(#f00)",
      "linear-gradient(45deg, var(--a), #fff 80%)",
      "#ff0000",
    ])
      expect(G.parseGradient(v)).toBeNull();
  });

  test("agrees with the player's kind, angle and offsets", () => {
    for (const v of EDITABLE) {
      const g = must(v);
      const p = playerGradient(v);
      expect(p?.type).toBe(`${g.kind}-gradient`);
      expect(p?.stops.map((s) => s.offset * 100)).toEqual(
        G.stopPositions(g).map((x) => expect.closeTo(x, 5) as never),
      );
      if (p?.type === "linear-gradient")
        expect(p.angle).toBeCloseTo(G.gradientAngle(g));
      if (p?.type === "conic-gradient")
        expect(p.from).toBeCloseTo(G.gradientAngle(g));
    }
  });

  test("implicit positions stay implicit until moved", () => {
    const g = must("linear-gradient(#000, #888, #fff)");
    expect(G.stopPositions(g)).toEqual([0, 50, 100]);
    expect(fmt(G.setStopColor(g, 1, "#123456"))).toBe(
      "linear-gradient(#000, #123456, #fff)",
    );
    expect(fmt(G.setStopPos(g, 1, 30))).toBe(
      "linear-gradient(#000, #888 30%, #fff)",
    );
  });

  test("add interpolates and writes out positions; remove keeps two", () => {
    const g = must("linear-gradient(90deg, #000000, #ffffff)");
    const { g: a, index } = G.addStop(g, 50);
    expect(index).toBe(1);
    expect(fmt(a)).toBe(
      "linear-gradient(90deg, #000000 0%, #808080 50%, #ffffff 100%)",
    );
    expect(fmt(G.removeStop(a, 1) as G.Gradient)).toBe(
      "linear-gradient(90deg, #000000 0%, #ffffff 100%)",
    );
    expect(G.removeStop(g, 0)).toBeNull();
  });

  test("move then sort follows the moved stop", () => {
    const g = must("linear-gradient(#f00 0%, #0f0 50%, #00f 100%)");
    const moved = G.setStopPos(g, 0, 75);
    expect(fmt(moved)).toBe("linear-gradient(#f00 75%, #0f0 50%, #00f 100%)");
    const { g: s, index } = G.sortStops(moved, 0);
    expect(index).toBe(1);
    expect(fmt(s)).toBe("linear-gradient(#0f0 50%, #f00 75%, #00f 100%)");
    expect(G.sortStops(g, 2).g).toBe(g);
  });

  test("conic positions keep their angle unit", () => {
    const g = must("conic-gradient(#f00 0deg, #00f 0.5turn)");
    expect(G.stopPositions(g)).toEqual([0, 50]);
    expect(fmt(G.setStopPos(g, 1, 25))).toBe(
      "conic-gradient(#f00 0deg, #00f 0.25turn)",
    );
  });

  test("angle keeps its unit, or is inserted where the player reads it", () => {
    expect(
      fmt(
        G.setGradientAngle(must("linear-gradient(0.25turn, #f00, #00f)"), 180),
      ),
    ).toBe("linear-gradient(0.5turn, #f00, #00f)");
    expect(
      fmt(
        G.setGradientAngle(must("linear-gradient(in oklab, #f00, #00f)"), 45),
      ),
    ).toBe("linear-gradient(45deg in oklab, #f00, #00f)");
    expect(
      fmt(G.setGradientAngle(must("conic-gradient(in oklab, #f00, #00f)"), 90)),
    ).toBe("conic-gradient(in oklab from 90deg, #f00, #00f)");
    expect(
      playerGradient("conic-gradient(in oklab from 90deg, #f00, #00f)"),
    ).toMatchObject({ from: 90 });
    expect(G.gradientAngle(must("linear-gradient(#f00, #00f)"))).toBe(180);
  });

  test("type switch keeps stops and interpolation, drops geometry", () => {
    const c = must(
      "conic-gradient(in oklab from 30deg at 5 5, #f00, #0f0 90deg, #00f)",
    );
    expect(fmt(G.switchKind(c, "linear"))).toBe(
      "linear-gradient(90deg in oklab, #f00, #0f0 25%, #00f)",
    );
    expect(fmt(G.switchKind(c, "radial"))).toBe(
      "radial-gradient(in oklab, #f00, #0f0 25%, #00f)",
    );
    expect(fmt(G.fromSolid("#ff0000", "linear"))).toBe(
      "linear-gradient(90deg, #ff0000 0%, #ff000000 100%)",
    );
    expect(fmt(G.fromSolid("#ff0000", "conic"))).toBe(
      "conic-gradient(#ff0000 0%, #ff000000 100%)",
    );
  });

  test("params expose only what the player reads", () => {
    const r = must("radial-gradient(circle 40 at 10 20 from 5 5, #fff, #000)");
    expect(G.gradientParams(r).map((p) => p.label)).toEqual([
      "R",
      "X",
      "Y",
      "FX",
      "FY",
    ]);
    expect(fmt(G.setPreludeToken(r, 1, "50"))).toBe(
      "radial-gradient(circle 50 at 10 20 from 5 5, #fff, #000)",
    );
  });

  test("flip mirrors positions", () => {
    expect(fmt(G.flipStops(must("linear-gradient(#f00 10%, #00f)")))).toBe(
      "linear-gradient(#00f, #f00 90%)",
    );
  });

  test("coarse angle units still step by a degree", () => {
    const g = must("linear-gradient(0.25turn, #f00, #00f)");
    const next = G.setGradientAngle(g, G.gradientAngle(g) + 1);
    expect(G.gradientAngle(next)).toBeCloseTo(91);
    const r = must("linear-gradient(1rad, #f00, #00f)");
    expect(G.gradientAngle(G.setGradientAngle(r, 58))).toBeCloseTo(58, 2);
  });

  test("the player drops var() stops and ignores a gradient-valued variable", () => {
    const fillOf = (src: string) =>
      buildSceneGraph(parse(src)).children[0].fillGradient;
    const rect = "type: rect; width: 10px; height: 10px;";
    expect(
      fillOf(
        `:root { --a: #ff0000; } #a { ${rect} fill: linear-gradient(90deg, var(--a), #0000ff); }`,
      )?.stops,
    ).toHaveLength(1);
    expect(
      fillOf(
        `:root { --g: linear-gradient(90deg, #ff0000, #0000ff); } #a { ${rect} fill: var(--g); }`,
      ),
    ).toBeNull();
  });
});
