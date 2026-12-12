import { describe, expect, test } from "bun:test";
import {
  formatColor,
  hsvToRgb,
  rgbToHsv,
  sceneColors,
  toHex,
  withAlpha,
} from "@/components/edit/color";
import * as E from "@/components/edit/enums";
import { numberView, storeNumber } from "@/components/edit/values";
import { getDeclarations, setDeclarations } from "@/lib/source-edits";
import * as P from "../../../../popkorn-player/src/scene/types";

describe("colour", () => {
  test("hsv round-trips", () => {
    for (const hex of ["#ff0000", "#00ff80", "#123456", "#ffffff", "#000000"]) {
      const c = { r: 0, g: 0, b: 0, a: 1, ...rgbOf(hex) };
      expect(toHex(hsvToRgb(rgbToHsv(c)))).toBe(hex);
    }
  });
  test("format keeps the source notation", () => {
    const c = { r: 255, g: 0, b: 0, a: 0.5 };
    expect(formatColor(c, "#00f")).toBe("#ff000080");
    expect(formatColor({ ...c, a: 1 }, "white")).toBe("#ff0000");
    expect(formatColor(c, "rgb(1, 2, 3)")).toBe("rgba(255, 0, 0, 0.5)");
    expect(formatColor({ ...c, a: 1 }, "rgba(1,2,3,.4)")).toBe(
      "rgb(255, 0, 0)",
    );
  });
  test("withAlpha", () => {
    expect(withAlpha("#ff0000", 0.25)).toBe("#ff000040");
    expect(withAlpha("var(--x)", 0.5)).toBeNull();
  });
  test("scene palette: root colour vars and literal values, not selectors", () => {
    const src = `:root { --ink: #112233; --gap: 4px; }
#abc { fill: #ff0000; stroke: rgb(0, 0, 255); &:hover { fill: #ff0000; } }
#b { fill: #F00; }`;
    const p = sceneColors(src, getDeclarations(src, "root") ?? []);
    expect(p.vars).toEqual([{ name: "--ink", value: "#112233" }]);
    expect(p.literals).toEqual(["#112233", "#ff0000", "rgb(0, 0, 255)"]);
  });
});

function rgbOf(hex: string) {
  const n = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return { r: n(1), g: n(3), b: n(5) };
}

describe("number view", () => {
  test("keeps the unit and scales only unitless values", () => {
    const op = numberView("0.5", { scale: 100 })!;
    expect(op.shown).toBe(50);
    expect(storeNumber(75, op)).toBe("0.75");
    const pct = numberView("50%", { scale: 100 })!;
    expect(pct.shown).toBe(50);
    expect(storeNumber(60, pct)).toBe("60%");
    expect(storeNumber(12, numberView("10px")!)).toBe("12px");
    expect(storeNumber(3, numberView(undefined, { unit: "px" })!)).toBe("3px");
    expect(numberView("var(--x)")).toBeNull();
    expect(numberView("calc(1px + 2px)")).toBeNull();
  });
});

describe("enum tables", () => {
  test("mirror the player's", () => {
    expect([...E.BLEND_MODES]).toEqual([...P.BLEND_MODES]);
    expect([...E.STROKE_LINE_CAPS]).toEqual([...P.STROKE_LINE_CAPS]);
    expect([...E.STROKE_LINE_JOINS]).toEqual([...P.STROKE_LINE_JOINS]);
    expect([...E.FILL_RULES]).toEqual([...P.FILL_RULES]);
    expect([...E.TEXT_ANCHORS]).toEqual([...P.TEXT_ANCHORS]);
    expect([...E.TEXT_TRANSFORMS]).toEqual([...P.TEXT_TRANSFORMS]);
    expect([...E.FONT_STYLES]).toEqual([...P.FONT_STYLES]);
    expect([...E.ANIMATION_DIRECTIONS]).toEqual([...P.ANIMATION_DIRECTIONS]);
    expect([...E.ANIMATION_FILL_MODES]).toEqual([...P.ANIMATION_FILL_MODES]);
    expect([...E.EASING_KEYWORDS]).toEqual([...P.EASING_KEYWORDS]);
  });
  test("every fallback is one of its options or a named reset", () => {
    for (const [p, s] of Object.entries(E.ENUMS))
      if (p !== "stroke-dasharray") expect(s.options).toContain(s.fallback);
  });
});

describe("catch-all", () => {
  const decls = [
    { property: "type", value: "rect" },
    { property: "x", value: "1px" },
    { property: "r", value: "4px" },
    { property: "border", value: "2px solid red" },
    { property: "--k", value: "1" },
    { property: "fill", value: "red" },
    { property: "cursor", value: "pointer" },
    { property: "cursor", value: "default" },
    { property: "font-size", value: "12px" },
  ];
  test("unclaimed properties land once, with the winning value", () => {
    const claimed = E.claimedProps({
      type: "rect",
      isText: false,
      isStage: false,
    });
    const other = E.otherDecls(decls, claimed);
    expect(other).toEqual([
      { property: "r", value: "4px" },
      { property: "border", value: "2px solid red" },
      { property: "--k", value: "1" },
      { property: "cursor", value: "default" },
      { property: "font-size", value: "12px" },
    ]);
    for (const d of decls)
      expect(
        claimed.has(d.property) || other.some((o) => o.property === d.property),
      ).toBe(true);
  });
  test("stage claims only what the stage sections render", () => {
    const claimed = E.claimedProps({
      type: "group",
      isText: false,
      isStage: true,
    });
    expect(claimed.has("opacity")).toBe(false);
    expect(claimed.has("duration")).toBe(true);
  });
});

describe("source writes the inspector relies on", () => {
  test("root background reads back as fill, so the stage row shows it set", () => {
    expect(getDeclarations(":root { background: #111; }", "root")).toEqual([
      { property: "fill", value: "#111" },
    ]);
  });
  test("fill written by canonical name lands on a background alias in place", () => {
    const src = ":root { width: 10px; }\n#a { type: rect; background: red; }";
    const r = setDeclarations(src, "#a", { fill: "#00ff00" });
    expect(r.ok && r.source).toContain("background: #00ff00;");
  });
  test("removing a stroke set by border is refused, so the row writes none", () => {
    const src = "#a { type: rect; border: 2px solid red; }";
    expect(setDeclarations(src, "#a", { stroke: null }).ok).toBe(false);
    const r = setDeclarations(src, "#a", { stroke: "none" });
    expect(r.ok && r.source).toContain("stroke: none;");
  });
  test("adding a stroke with its width is one write", () => {
    const r = setDeclarations("#a { type: rect; }", "#a", {
      stroke: "#000000",
      "stroke-width": "1px",
    });
    expect(r.ok && getDeclarations(r.source, "#a")).toEqual([
      { property: "type", value: "rect" },
      { property: "stroke", value: "#000000" },
      { property: "stroke-width", value: "1px" },
    ]);
  });
  test("a stage edit with no :root rule creates one", () => {
    const src = "#a { type: rect; }";
    expect(getDeclarations(src, "root")).toBeNull();
    const r = setDeclarations(`:root {\n}\n\n${src}`, "root", {
      background: "#ffffff",
    });
    expect(r.ok && r.source).toBe(
      ":root {\n  background: #ffffff;\n}\n\n#a { type: rect; }",
    );
  });
});
