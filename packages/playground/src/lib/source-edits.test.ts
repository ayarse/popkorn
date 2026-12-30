import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  addRule,
  deleteRule,
  describeRule,
  duplicateRule,
  getDeclarations,
  groupRule,
  groupRules,
  inheritedDeclarations,
  isPerCopy,
  nodeCustomProps,
  overriddenProps,
  renameRule,
  reorderRule,
  resetOverrides,
  ruleSelectorFor,
  setDeclaration,
  setDeclarations,
  symbolDeclarations,
  symbolUsers,
  ungroupRule,
  uniqueId,
  viewSelector,
  writtenDecls,
} from "./source-edits";

// Helper: assert ok and return the new source.
function ok(r: ReturnType<typeof setDeclaration>): string {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.source;
}

// --- replace -----------------------------------------------------------------

test("replace splices only the value; comments and neighbours untouched", () => {
  const src = `#a {
  type: rect; /* body */
  fill:   #f00 ; /* keep */
  stroke: blue;
}`;
  const out = ok(setDeclaration(src, "#a", "fill", "#0f0"));
  expect(out).toBe(src.replace("#f00", "#0f0"));
});

test("duplicate declarations: the last (winning) one is edited", () => {
  const src = "#a { type: rect; fill: red; fill: blue; }";
  const out = ok(setDeclaration(src, "#a", "fill", "green"));
  expect(out).toBe("#a { type: rect; fill: red; fill: green; }");
});

// --- add ---------------------------------------------------------------------

test("add on a multi-line rule uses the sibling indent", () => {
  const src = "#a {\n    type: rect;\n    fill: red;\n}";
  const out = ok(setDeclaration(src, "#a", "opacity", "0.5"));
  expect(out).toBe(
    "#a {\n    type: rect;\n    fill: red;\n    opacity: 0.5;\n}",
  );
});

test("add on a single-line rule stays inline", () => {
  const out = ok(
    setDeclaration("#a { type: rect; fill: red; }", "#a", "opacity", "0.5"),
  );
  expect(out).toBe("#a { type: rect; fill: red; opacity: 0.5; }");
});

test("add after a declaration with no trailing semicolon", () => {
  const out = ok(setDeclaration("#a { type: rect }", "#a", "fill", "red"));
  expect(out).toBe("#a { type: rect; fill: red; }");
});

test("add to an empty rule body, single-line and multi-line", () => {
  expect(ok(setDeclaration("#a {}", "#a", "fill", "red"))).toBe(
    "#a { fill: red; }",
  );
  expect(ok(setDeclaration("#a {\n}", "#a", "fill", "red"))).toBe(
    "#a {\n  fill: red;\n}",
  );
});

test("add to an empty :state() block", () => {
  const src = "#a {\n  type: rect;\n  &:state(m.on) {}\n}";
  const out = ok(setDeclaration(src, "#a:state(m.on)", "fill", "red"));
  expect(out).toBe("#a {\n  type: rect;\n  &:state(m.on) { fill: red; }\n}");
});

// --- remove ------------------------------------------------------------------

test("remove deletes the line without leaving a blank line", () => {
  const src = "#a {\n  type: rect;\n  fill: red;\n  opacity: 1;\n}";
  const out = ok(setDeclaration(src, "#a", "fill", null));
  expect(out).toBe("#a {\n  type: rect;\n  opacity: 1;\n}");
});

test("remove on a single line leaves no stray semicolon", () => {
  expect(
    ok(
      setDeclaration("#a { type: rect; fill: red; x: 1; }", "#a", "fill", null),
    ),
  ).toBe("#a { type: rect; x: 1; }");
  expect(
    ok(setDeclaration("#a { type: rect; fill: red }", "#a", "fill", null)),
  ).toBe("#a { type: rect; }");
});

test("remove drops every duplicate so no earlier value resurfaces", () => {
  const out = ok(
    setDeclaration(
      "#a { fill: red; type: rect; fill: blue; }",
      "#a",
      "fill",
      null,
    ),
  );
  expect(out).toBe("#a { type: rect; }");
});

// --- shorthands and aliases --------------------------------------------------

test("1:1 alias is edited in place under its written name", () => {
  const out = ok(
    setDeclaration("#a { type: rect; background: red; }", "#a", "fill", "blue"),
  );
  expect(out).toBe("#a { type: rect; background: blue; }");
  expect(
    ok(setDeclaration("#a { type: rect; left: 4px; }", "#a", "x", "8px")),
  ).toBe("#a { type: rect; left: 8px; }");
});

test("component of a multi-value shorthand: longhand inserted after it", () => {
  const src = "#a {\n  type: rect;\n  border: 2px solid red;\n  opacity: 1;\n}";
  const out = ok(setDeclaration(src, "#a", "stroke", "blue"));
  expect(out).toBe(
    "#a {\n  type: rect;\n  border: 2px solid red;\n  stroke: blue;\n  opacity: 1;\n}",
  );
});

test("longhand before a later animation shorthand is not edited in place", () => {
  const src = "#a { animation-duration: 1s; animation: spin 2s; }";
  const out = ok(setDeclaration(src, "#a", "animation-duration", "3s"));
  expect(out).toBe(
    "#a { animation-duration: 1s; animation: spin 2s; animation-duration: 3s; }",
  );
});

test("removing a property set only by a shorthand fails", () => {
  const r = setDeclaration(
    "#a { border: 2px solid red; }",
    "#a",
    "stroke",
    null,
  );
  expect(r.ok).toBe(false);
});

test("the shorthand itself can be set by its written name", () => {
  const out = ok(
    setDeclaration("#a { border-radius: 4px; }", "#a", "border-radius", "8px"),
  );
  expect(out).toBe("#a { border-radius: 8px; }");
});

// --- resolution --------------------------------------------------------------

test("nested child rules and :state() blocks resolve", () => {
  const src = `#pill {
  type: group;
  > #knob { type: circle; fill: white; }
  &:state(sw.on) { opacity: 0.5; }
}`;
  expect(ok(setDeclaration(src, "#knob", "fill", "black"))).toContain(
    "> #knob { type: circle; fill: black; }",
  );
  expect(
    ok(setDeclaration(src, "#pill:state(sw.on)", "opacity", "1")),
  ).toContain("&:state(sw.on) { opacity: 1; }");
  expect(setDeclaration(src, "#nope", "fill", "red").ok).toBe(false);
});

test("custom property on :root", () => {
  const src =
    ":root {\n  width: 100px;\n  --accent: #f00;\n}\n#a { fill: var(--accent); }";
  expect(ok(setDeclaration(src, "root", "--accent", "#0f0"))).toBe(
    src.replace("#f00", "#0f0"),
  );
  expect(ok(setDeclaration(src, ":root", "--glow", "2px"))).toContain(
    "  --accent: #f00;\n  --glow: 2px;\n}",
  );
});

// --- validation --------------------------------------------------------------

test("a value that breaks the parse is rejected", () => {
  const src = "#a { type: rect; fill: red; }";
  for (const v of [
    "rgb(1,2",
    "}",
    "red; } #x { fill: blue",
    "red; stroke: blue",
    "",
  ]) {
    const r = setDeclaration(src, "#a", "fill", v);
    expect(r.ok).toBe(false);
  }
});

test("setDeclarations applies several edits in one result", () => {
  const src = "#a {\n  type: rect;\n  x: 1px;\n}";
  const out = ok(
    setDeclarations(src, "#a", { x: "5px", y: "6px", type: "rect" }),
  );
  expect(out).toBe("#a {\n  type: rect;\n  x: 5px;\n  y: 6px;\n}");
  expect(setDeclarations(src, "#a", { x: "5px", y: "rgb(" }).ok).toBe(false);
});

// --- reading -----------------------------------------------------------------

test("getDeclarations returns raw text in order with alias naming", () => {
  const src =
    "#a { fill: var(--accent); width: calc(10px + 2px); background: red; border: 2px solid blue; }";
  expect(getDeclarations(src, "#a")).toEqual([
    { property: "fill", value: "var(--accent)" },
    { property: "width", value: "calc(10px + 2px)" },
    { property: "fill", value: "red" },
    { property: "border", value: "2px solid blue" },
  ]);
  expect(getDeclarations(src, "#b")).toBeNull();
});

test("describeRule reports kind, symbol, repeat and var() refs", () => {
  const src = `@define dot { type: circle; r: 2px; }
.d { use: dot; repeat: 6; fill: var(--a); stroke: var(--b, var(--a)); }
:root { --a: red; }`;
  expect(describeRule(src, ".d")).toEqual({
    kind: "class",
    isSymbol: true,
    hasRepeat: true,
    customProps: ["--a", "--b"],
  });
  expect(describeRule(src, "root")?.kind).toBe("root");
  expect(describeRule(src, "#x")).toBeNull();
});

// --- direct manipulation -----------------------------------------------------

import {
  buildSceneGraph,
  computeLocalMatrix,
  IDENTITY_MATRIX,
  multiplyMatrices,
  parse as parseScene,
  type SceneNode,
  transformPoint,
} from "@popkorn/player";
import { frameOf } from "@/components/edit/manipulate";
import {
  type Box,
  describeMovability,
  moveElement,
  moveElements,
  type Pt,
  resizeElement,
  rotateElement,
  rotationPivot,
  setTransformChannels,
  wrapInGroup,
} from "./source-edits";
import { autoKeyEdit } from "./timeline-edits";

function nodeById(src: string, id: string): SceneNode {
  const walk = (n: SceneNode): SceneNode | null =>
    n.id === id
      ? n
      : n.children.reduce<SceneNode | null>((f, c) => f ?? walk(c), null);
  const n = walk(buildSceneGraph(parseScene(src)));
  if (!n) throw new Error(`no node ${id}`);
  return n;
}

/** Scene position of a local point of node `id`, through the engine's own matrices. */
function world(src: string, id: string, p: Pt): Pt {
  let m = IDENTITY_MATRIX;
  const chain: SceneNode[] = [];
  for (let n: SceneNode | null = nodeById(src, id); n; n = n.parent)
    chain.push(n);
  for (let i = chain.length - 1; i >= 0; i--)
    m = multiplyMatrices(m, computeLocalMatrix(chain[i]));
  return transformPoint(m, p.x, p.y);
}

const near = (a: Pt, b: Pt, eps = 0.02) => {
  expect(Math.abs(a.x - b.x)).toBeLessThan(eps);
  expect(Math.abs(a.y - b.y)).toBeLessThan(eps);
};

test("move: a static rect rewrites x/y, keeping each value's unit", () => {
  const src = "#a { type: rect; x: 10; y: 20px; width: 50px; height: 50px; }";
  expect(describeMovability(src, "#a", "rect")?.move).toEqual({
    how: "geometry",
  });
  expect(ok(moveElement(src, "#a", "rect", 5.256, -3))).toBe(
    "#a { type: rect; x: 15.26; y: 17px; width: 50px; height: 50px; }",
  );
});

test("move: a circle with no cx/cy adds them in px", () => {
  const src = "#c { type: circle; r: 10px; }";
  expect(ok(moveElement(src, "#c", "circle", 4, 6))).toBe(
    "#c { type: circle; r: 10px; cx: 4px; cy: 6px; }",
  );
});

test("move: a path gets a translate; other functions keep their order", () => {
  const src = `#p {
  type: path;
  d: path("M0 0 L100 0 L100 50 Z");
  transform: rotate(30deg) scale(2);
  transform-origin: 50px 25px;
}`;
  expect(describeMovability(src, "#p", "path")?.move).toEqual({
    how: "transform",
  });
  const out = ok(moveElement(src, "#p", "path", 12, -7));
  expect(out).toContain(
    "transform: translate(12px, -7px) rotate(30deg) scale(2);",
  );
  near(world(out, "p", { x: 100, y: 50 }), {
    x: world(src, "p", { x: 100, y: 50 }).x + 12,
    y: world(src, "p", { x: 100, y: 50 }).y - 7,
  });
});

test("move: translate(a) zeroes y, so a move writes both axes", () => {
  const src = "#g { transform: translate(10px) rotate(5deg); }";
  expect(ok(moveElement(src, "#g", "group", 1, 2))).toBe(
    "#g { transform: translate(11px, 2px) rotate(5deg); }",
  );
});

test("move: a rotated rect moves by translate, not geometry", () => {
  const src =
    "#a { type: rect; x: 0; y: 0; width: 40px; height: 20px; transform: rotate(45deg); }";
  const out = ok(moveElement(src, "#a", "rect", 3, 4));
  expect(out).toContain("transform: translate(3px, 4px) rotate(45deg);");
  expect(out).toContain("x: 0;");
});

test("move: matrix() edits its translate args; scale and rotate are disabled", () => {
  const src = "#g { transform: matrix(1, 0, 0, 1, 10, 20); }";
  const mv = describeMovability(src, "#g", "group")!;
  expect(mv.scale.how).toBe("disabled");
  expect(mv.rotate.how).toBe("disabled");
  expect(ok(moveElement(src, "#g", "group", 1, 1))).toBe(
    "#g { transform: matrix(1, 0, 0, 1, 11, 21); }",
  );
});

test("move: bound values and motion paths are read-only, with a reason", () => {
  const bound = "#a { type: rect; x: var(--x); width: 10px; height: 10px; }";
  const mv = describeMovability(bound, "#a", "rect")!.move;
  expect(mv).toEqual({
    how: "disabled",
    reason: "x is var(--x), not a plain number",
  });
  expect(moveElement(bound, "#a", "rect", 1, 1).ok).toBe(false);
  const tf = "#g { transform: translate(calc(2 * 4px), 0); }";
  expect(describeMovability(tf, "#g", "group")!.move.how).toBe("disabled");
  const op = "#g { offset-path: path('M0 0 L10 10'); }";
  expect(describeMovability(op, "#g", "group")!.move.how).toBe("disabled");
});

const SPIN = `@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
`;

test("move: an animated element inside a sole-child wrapper moves the wrapper", () => {
  const src = `${SPIN}#w {
  transform: translate(100px, 50px);
  > #s { type: rect; width: 10px; height: 10px; animation: spin 1s linear infinite; }
}`;
  expect(describeMovability(src, "#s", "rect")!.move).toEqual({
    how: "wrapper",
    selector: "#w",
  });
  expect(ok(moveElement(src, "#s", "rect", 5, 5))).toContain(
    "transform: translate(105px, 55px);",
  );
});

test("move: an animated element without a wrapper gets one", () => {
  const src = `${SPIN}#s {
  type: rect;
  width: 10px;
  height: 10px;
  z-index: 2;
  animation: spin 1s linear infinite;
}
#t { type: rect; width: 5px; height: 5px; }`;
  const mv = describeMovability(src, "#s", "rect")!.move;
  expect(mv).toEqual({
    how: "wrap",
    reason: "its transform is animated by @keyframes",
    refusal: null,
  });
  const moved = ok(moveElement(src, "#s", "rect", 1, 2));
  expect(moved).toContain("#s-wrap {\n  transform: translate(1px, 2px);");
  const wrapped = wrapInGroup(src, "#s");
  const out = ok(wrapped);
  expect(out).toContain(
    "#s-wrap {\n  transform: translate(0px, 0px);\n  z-index: 2;\n\n  > #s {",
  );
  expect(out).not.toMatch(/#s \{[^}]*z-index/);
  near(world(out, "s", { x: 10, y: 10 }), world(src, "s", { x: 10, y: 10 }));
  expect(describeMovability(out, "#s", "rect")!.move).toEqual({
    how: "wrapper",
    selector: "#s-wrap",
  });
});

test("wrapInGroup refuses class rules and sibling-index formulas", () => {
  expect(wrapInGroup(`${SPIN}.dot { animation: spin 1s; }`, ".dot").ok).toBe(
    false,
  );
  const si = `${SPIN}#d { x: calc(sibling-index() * 4); animation: spin 1s; }`;
  expect(describeMovability(si, "#d", "rect")!.move).toMatchObject({
    how: "wrap",
    refusal: "it uses sibling-index(), which wrapping would change",
  });
});

test("moveElements: one valid source for the whole set, refused ones skipped", () => {
  const src = `${SPIN}#a { type: rect; x: 1px; y: 2px; width: 4px; height: 4px; }
#w {
  transform: translate(10px, 10px);
  > #s { type: rect; width: 10px; height: 10px; animation: spin 1s linear infinite; }
}
#n { type: rect; width: 5px; height: 5px; translate: 1px 2px; }
.dot { type: circle; cx: 1; cy: 1; r: 2; }`;
  const r = moveElements(src, [
    { selector: "#a", type: "rect", dx: 5, dy: -1 },
    { selector: "#s", type: "rect", dx: 5, dy: -1 },
    { selector: "#n", type: "rect", dx: 5, dy: -1 },
    { selector: ".dot", type: "circle", dx: 5, dy: -1 },
    { selector: ".dot", type: "circle", dx: 5, dy: -1 },
  ]);
  const out = ok(r);
  expect(out).toContain("#a { type: rect; x: 6px; y: 1px;");
  expect(out).toContain("transform: translate(15px, 9px);");
  expect(out).toContain(".dot { type: circle; cx: 6; cy: 0; r: 2; }");
  expect(r.ok && r.skipped?.map((x) => x.selector)).toEqual(["#n"]);
  expect(() => parseScene(out)).not.toThrow();
  expect(
    ok(moveElements(src, [{ selector: "#a", type: "rect", dx: 5, dy: -1 }])),
  ).toBe(ok(moveElement(src, "#a", "rect", 5, -1)));
  expect(
    moveElements(src, [{ selector: "#n", type: "rect", dx: 1, dy: 1 }]).ok,
  ).toBe(false);
});

test("move: a shared class rule is movable (moves every element it draws)", () => {
  const src = ".dot { type: circle; cx: 1; cy: 1; r: 2; }";
  expect(ok(moveElement(src, ".dot", "circle", 1, 1))).toBe(
    ".dot { type: circle; cx: 2; cy: 2; r: 2; }",
  );
});

test("move: animated x on a rect falls back to translate", () => {
  const src = `@keyframes slide { to { x: 50px; } }
#a { type: rect; width: 5px; height: 5px; animation: slide 1s; }`;
  expect(describeMovability(src, "#a", "rect")!.move.how).toBe("transform");
});

test("setTransformChannels keeps functions it does not write", () => {
  expect(
    setTransformChannels("skewX(10deg) translateY(4px)", { tx: 3, ty: 5 }),
  ).toBe("skewX(10deg) translateY(5px) translateX(3px)");
  expect(setTransformChannels("rotate(10deg)", { sx: 2, sy: 2 })).toBe(
    "rotate(10deg) scale(2)",
  );
  expect(setTransformChannels("scale(2)", { sx: 2, sy: 3 })).toBe(
    "scale(2, 3)",
  );
  expect(setTransformChannels("rotate(10deg)", { rotate: 1.234 })).toBe(
    "rotate(1.23deg)",
  );
  expect(setTransformChannels("var(--t)", { tx: 1 })).toBeNull();
});

/** A rect's own box. */
const rectBox = (x: number, y: number, w: number, h: number): Box => ({
  x,
  y,
  width: w,
  height: h,
});

test("resize: rect geometry about the opposite corner, anchor fixed under a centred rotation", () => {
  const src = `#a {
  type: rect;
  x: 10px;
  y: 10px;
  width: 100px;
  height: 40px;
  transform: rotate(30deg);
  transform-origin: center;
}`;
  expect(describeMovability(src, "#a", "rect")!.scale.how).toBe("geometry");
  const box = rectBox(10, 10, 100, 40);
  const frame = frameOf(nodeById(src, "a"), box);
  const anchor = { x: 110, y: 50 }; // bottom-right stays
  const out = ok(
    resizeElement(src, "#a", "rect", frame, { fx: 1.5, fy: 0.5, anchor }),
  );
  expect(out).toContain("width: 150px;");
  expect(out).toContain("height: 20px;");
  expect(out).toContain("x: -40px;");
  near(world(out, "a", anchor), world(src, "a", anchor));
});

test("resize: circle writes cx/cy/r", () => {
  const src = "#c { type: circle; cx: 50; cy: 50; r: 10; }";
  const frame = frameOf(nodeById(src, "c"), rectBox(40, 40, 20, 20));
  const out = ok(
    resizeElement(src, "#c", "circle", frame, {
      fx: 2,
      fy: 2,
      anchor: { x: 40, y: 40 },
    }),
  );
  expect(out).toBe("#c { type: circle; cx: 60; cy: 60; r: 20; }");
});

const PATH = `#p {
  type: path;
  d: path("M0 0 L100 0 L100 50 L0 50 Z");
  transform: translate(200px, 100px) rotate(20deg);
}`;

test("resize: a path writes scale() and a numeric origin, keeping the anchor fixed", () => {
  const frame = frameOf(nodeById(PATH, "p"), rectBox(0, 0, 100, 50));
  const anchor = { x: 0, y: 0 };
  const out = ok(
    resizeElement(PATH, "#p", "path", frame, { fx: 2, fy: 1.5, anchor }),
  );
  expect(out).toContain("transform-origin: 50px 25px;");
  expect(out).toMatch(/rotate\(20deg\) scale\(2, 1.5\);/);
  near(world(out, "p", anchor), world(PATH, "p", anchor));
  const far = { x: 100, y: 50 };
  const before = world(PATH, "p", far);
  const a0 = world(PATH, "p", anchor);
  const after = world(out, "p", far);
  // The far corner moved twice/1.5x as far from the anchor along the element's own axes.
  expect(Math.hypot(after.x - a0.x, after.y - a0.y)).toBeCloseTo(
    Math.hypot(200, 75),
    1,
  );
  expect(Math.hypot(before.x - a0.x, before.y - a0.y)).toBeCloseTo(
    Math.hypot(100, 50),
    1,
  );
});

test("resize: a skewed path is disabled", () => {
  const src =
    '#p { type: path; d: path("M0 0 L10 10"); transform: skewX(10deg); }';
  expect(describeMovability(src, "#p", "path")!.scale).toEqual({
    how: "disabled",
    reason: "a skewed element can't be resized exactly",
  });
  expect(describeMovability(src, "#p", "path")!.rotate.how).toBe("transform");
});

test("rotate: a path adds a centred numeric origin; the pivot stays put", () => {
  const frame = frameOf(nodeById(PATH, "p"), rectBox(0, 0, 100, 50));
  const pivot = rotationPivot(PATH, "#p", "path", frame);
  expect(pivot).toEqual({ x: 50, y: 25 });
  const out = ok(rotateElement(PATH, "#p", "path", frame, 65));
  expect(out).toContain("rotate(65deg)");
  expect(out).toContain("transform-origin: 50px 25px;");
  near(world(out, "p", pivot), world(PATH, "p", pivot));
});

test("rotate: a rect keeps its keyword origin and writes only rotate", () => {
  const src =
    "#a { type: rect; width: 10px; height: 10px; transform-origin: center; }";
  const frame = frameOf(nodeById(src, "a"), rectBox(0, 0, 10, 10));
  expect(ok(rotateElement(src, "#a", "rect", frame, 15))).toBe(
    "#a { type: rect; width: 10px; height: 10px; transform-origin: center; transform: rotate(15deg); }",
  );
});

test("wrapInGroup: a nested rule keeps its place among its siblings", () => {
  const src = `${SPIN}#g {
  transform: translate(10px, 10px);

  > #a { type: rect; width: 4px; height: 4px; }
  > #s { type: rect; width: 4px; height: 4px; animation: spin 1s; }
}`;
  const out = ok(wrapInGroup(src, "#s"));
  expect(out).toContain(
    "  > #s-wrap {\n    transform: translate(0px, 0px);\n\n    > #s {",
  );
  near(world(out, "s", { x: 4, y: 4 }), world(src, "s", { x: 4, y: 4 }));
  expect(ok(moveElement(out, "#s", "rect", 2, 3))).toContain(
    "translate(2px, 3px)",
  );
});

test("turn/rad angles and :state() transforms disable transform writes", () => {
  const turn = "#g { transform: rotate(0.5turn); }";
  expect(describeMovability(turn, "#g", "group")!.rotate).toEqual({
    how: "disabled",
    reason: "its transform uses units other than px and deg",
  });
  const st = `@machine m { initial: a; state a {} }
#g { transform: translate(1px, 1px); &:state(a) { transform: rotate(10deg); } }`;
  expect(describeMovability(st, "#g", "group")!.move).toEqual({
    how: "disabled",
    reason: "a :hover or :state() block also sets its transform",
  });
});

// --- structure ---------------------------------------------------------------

const bad = (r: { ok: boolean; error?: string }) => {
  if (r.ok) throw new Error("expected a refusal");
  return (r as { error: string }).error;
};

test("uniqueId skips used ids, references and repeat copies", () => {
  expect(uniqueId("#a { type: rect; }", "rect")).toBe("rect-1");
  expect(uniqueId("#rect-1 { type: rect; }", "rect")).toBe("rect-2");
  expect(uniqueId("#a { mask: #rect-1; } /* #rect-2 */", "rect")).toBe(
    "rect-2",
  );
  expect(uniqueId("#rect { type: rect; repeat: 3; }", "rect")).toBe("rect-4");
});

const RECT = "#n {\n  type: rect;\n  width: 10px;\n}";

test("addRule appends at the top level with a blank line, in the file's indent", () => {
  const src =
    ":root { width: 100px; height: 100px; }\n\n#a {\n    type: rect;\n}\n";
  expect(ok(addRule(src, RECT))).toBe(
    `${src}\n#n {\n    type: rect;\n    width: 10px;\n}\n`,
  );
});

test("addRule keeps a one-line file on one line", () => {
  expect(ok(addRule("#a { type: rect; }", RECT))).toBe(
    "#a { type: rect; } #n { type: rect; width: 10px; }",
  );
});

test("addRule into a group lands as its last child", () => {
  const src = "#g {\n  type: group;\n\n  > #a { type: rect; }\n}\n";
  expect(ok(addRule(src, RECT, { parent: "#g" }))).toBe(
    "#g {\n  type: group;\n\n  > #a { type: rect; }\n\n  > #n {\n    type: rect;\n    width: 10px;\n  }\n}\n",
  );
  expect(bad(addRule("#r { type: rect; }", RECT, { parent: "#r" }))).toContain(
    "not a group",
  );
});

test("addRule refuses text that does not parse or collides with a repeat copy", () => {
  expect(bad(addRule("#a { type: rect; }", "#n { type: rect"))).toBeTruthy();
  expect(
    bad(addRule("#a { type: rect; repeat: 2; }", "#a-1 { type: rect; }")),
  ).toContain("would no longer build");
});

test("deleteRule removes the rule, its children and one blank line", () => {
  const src =
    "#a { type: rect; }\n\n#g {\n  type: group;\n  > #c { type: rect; }\n}\n\n#b { type: rect; }\n";
  expect(ok(deleteRule(src, "#g"))).toBe(
    "#a { type: rect; }\n\n#b { type: rect; }\n",
  );
  const nested =
    "#g {\n  type: group;\n  > #c { type: rect; }\n  > #d { type: rect; }\n}\n";
  expect(ok(deleteRule(nested, "#c"))).toBe(
    "#g {\n  type: group;\n  > #d { type: rect; }\n}\n",
  );
  expect(ok(deleteRule("#a { type: rect; } #b { type: rect; }", "#a"))).toBe(
    "#b { type: rect; }",
  );
});

test("deleteRule refuses mask sources, trigger targets, state targets and ambiguity", () => {
  const mask = "#m { type: rect; mask: #w; }\n#w { type: rect; }\n";
  expect(bad(deleteRule(mask, "#w"))).toContain("referenced elsewhere (line 1");
  const nestedMask =
    "#m { type: rect; mask: #w; }\n#g { > #w { type: rect; } }\n";
  expect(bad(deleteRule(nestedMask, "#g"))).toContain("its child #w");
  const hover =
    "#g {\n  > #c { type: rect; }\n  &:hover { > #c { fill: red; } }\n}\n";
  expect(bad(deleteRule(hover, "#c"))).toContain("referenced elsewhere");
  expect(
    bad(deleteRule("#a { type: rect; }\n#a { type: rect; }", "#a")),
  ).toContain("2 rules are named #a");
  expect(
    bad(deleteRule("@define s { > #c { type: rect; } }\n#i { use: s; }", "#c")),
  ).toContain("symbol definition");
  expect(
    bad(
      deleteRule(
        "#a { type: rect; x: calc(sibling-index() * 10px); }\n#b { type: rect; }",
        "#b",
      ),
    ),
  ).toContain("sibling-index");
  expect(
    bad(deleteRule("#a { type: rect; repeat: 3; }\n#a-2 { fill: red; }", "#a")),
  ).toContain("referenced elsewhere");
  expect(bad(deleteRule("#a { type: rect; }", "root"))).toContain("stage");
});

test("deleteRule ignores the id inside strings and comments", () => {
  expect(
    ok(
      deleteRule(
        '#w { type: rect; }\n#t { type: text; content: "#w"; } /* #w */',
        "#w",
      ),
    ),
  ).toBe('#t { type: text; content: "#w"; } /* #w */');
});

test("renameRule rewrites selectors, masks, state targets and machine triggers", () => {
  const src = [
    "#m { type: rect; mask: #w alpha; }",
    "#g {\n  > #w { type: rect; }\n  &:hover { > #w { fill: red; } }\n}",
    '#t { type: text; content: "#w"; }',
    "@machine m {\n  initial: idle;\n  state idle { to: on on click(#w); }\n  state on { }\n}",
  ].join("\n");
  const out = ok(renameRule(src, "#w", "wipe"));
  expect(out).toBe(
    src.replace(/#w(?=[ ;)])/g, "#wipe").replace('"#wipe"', '"#w"'),
  );
  expect(out).toContain('content: "#w"');
});

test("renameRule refuses invalid, taken, class and hex-like ids", () => {
  const src = "#a { type: rect; }\n#b { type: rect; }\n.c { type: rect; }";
  expect(bad(renameRule(src, "#a", "1x"))).toContain("not a valid id");
  expect(bad(renameRule(src, "#a", "b"))).toContain("already used");
  expect(bad(renameRule(src, ".c", "d"))).toContain("only id rules");
  expect(
    bad(
      renameRule(
        "@define s { > #c { type: rect; } }\n#i { use: s; }",
        "#c",
        "d",
      ),
    ),
  ).toContain("symbol definition");
  expect(
    bad(renameRule("#bad { type: rect; fill: #bad; }", "#bad", "x")),
  ).toContain("hex colour");
  expect(ok(renameRule("#bad { type: rect; }", "#bad", "good"))).toBe(
    "#good { type: rect; }",
  );
  expect(
    bad(
      renameRule(
        "#a { type: rect; repeat: 2; }\n#a-2 { fill: red; }",
        "#a",
        "z",
      ),
    ),
  ).toContain("repeat copy");
});

test("reorderRule permutes siblings in place, keeping separators", () => {
  const src = "#a { type: rect; }\n\n#b { type: rect; }\n#c { type: rect; }\n";
  expect(ok(reorderRule(src, "#a", "forward"))).toBe(
    "#b { type: rect; }\n\n#a { type: rect; }\n#c { type: rect; }\n",
  );
  expect(ok(reorderRule(src, "#a", "front"))).toBe(
    "#b { type: rect; }\n\n#c { type: rect; }\n#a { type: rect; }\n",
  );
  expect(ok(reorderRule(src, "#c", "back"))).toBe(
    "#c { type: rect; }\n\n#a { type: rect; }\n#b { type: rect; }\n",
  );
  expect(ok(reorderRule(src, "#a", "backward"))).toBe(src);
  const nested =
    "#g {\n  type: group;\n  > #a { type: rect; }\n  > #b {\n    type: rect;\n  }\n}";
  expect(ok(reorderRule(nested, "#b", "backward"))).toBe(
    "#g {\n  type: group;\n  > #b {\n    type: rect;\n  }\n  > #a { type: rect; }\n}",
  );
});

test("reorderRule skips :root and refuses z-index and sibling math", () => {
  const src = "#a { type: rect; }\n:root { width: 10px; }\n#b { type: rect; }";
  expect(ok(reorderRule(src, "#a", "forward"))).toBe(
    "#b { type: rect; }\n:root { width: 10px; }\n#a { type: rect; }",
  );
  expect(
    bad(
      reorderRule(
        "#a { type: rect; }\n#b { type: rect; z-index: 1; }",
        "#a",
        "forward",
      ),
    ),
  ).toContain("z-index");
  expect(
    bad(
      reorderRule(
        "#a { type: rect; }\n#b { type: rect; x: calc(sibling-index() * 1px); }",
        "#a",
        "forward",
      ),
    ),
  ).toContain("sibling-index");
});

test("groupRule wraps in a fresh group-N", () => {
  const out = ok(
    groupRule("#a { type: rect; }\n#group-1 { type: group; }", "#a"),
  );
  expect(out).toContain(
    "#group-2 {\n  transform: translate(0px, 0px);\n\n  > #a { type: rect; }\n}",
  );
  expect(bad(groupRule(".c { type: rect; }", ".c"))).toContain("class rule");
});

test("groupRules wraps adjacent siblings in one group at their place", () => {
  const src =
    "#a {\n  type: rect;\n}\n\n#b {\n  type: rect;\n}\n\n#c {\n  type: rect;\n}\n";
  const out = ok(groupRules(src, ["#b", "#a"]));
  expect(out).toBe(
    "#group-1 {\n  transform: translate(0px, 0px);\n\n  > #a {\n    type: rect;\n  }\n  > #b {\n    type: rect;\n  }\n}\n\n#c {\n  type: rect;\n}\n",
  );
  expect(nodeById(out, "a")).toBeTruthy();
  expect(bad(groupRules(src, ["#a", "#c"]))).toContain("adjacent");
  const nested = "#g { type: group; > #x { type: rect; } }\n#y { type: rect; }";
  expect(bad(groupRules(nested, ["#x", "#y"]))).toContain("siblings");
  expect(
    bad(
      groupRules("#a { type: rect; z-index: 2; } #b { type: rect; }", [
        "#a",
        "#b",
      ]),
    ),
  ).toContain("z-index");
  expect(
    ok(groupRules("#a { type: rect; } #b { type: rect; }", ["#a", "#b"])),
  ).toBe(
    "#group-1 { transform: translate(0px, 0px); > #a { type: rect; } > #b { type: rect; } }",
  );
  const inGroup =
    "#g {\n  type: group;\n  > #x {\n    type: rect;\n  }\n  > #y {\n    type: rect;\n  }\n}\n";
  expect(ok(groupRules(inGroup, ["#x", "#y"]))).toBe(
    "#g {\n  type: group;\n  > #group-1 {\n    transform: translate(0px, 0px);\n\n    > #x {\n      type: rect;\n    }\n    > #y {\n      type: rect;\n    }\n  }\n}\n",
  );
  const commented = "#a { type: rect; }\n/* keep */\n#b { type: rect; }\n";
  const kept = ok(groupRules(commented, ["#a", "#b"]));
  expect(kept).toContain("/* keep */");
  expect(kept).toContain("> #a { type: rect; }");
  expect(() => parseScene(kept)).not.toThrow();
});

test("duplicateRule copies the subtree after the original with fresh ids", () => {
  const src =
    "#a { type: rect; }\n\n#g {\n  type: group;\n  > #c { type: rect; mask: #m; }\n  > #m { type: rect; }\n  &:hover { > #c { fill: red; } }\n}\n";
  const r = duplicateRule(src, "#g");
  expect(ok(r)).toBe(
    `${src.trimEnd()}\n\n#g-1 {\n  type: group;\n  > #c-1 { type: rect; mask: #m-1; }\n  > #m-1 { type: rect; }\n  &:hover { > #c-1 { fill: red; } }\n}\n`,
  );
  expect(r.ok && r.ids?.get("c")).toBe("c-1");
  const nested = "#g {\n  type: group;\n  > #rect-1 { type: rect; }\n}\n";
  expect(ok(duplicateRule(nested, "#rect-1"))).toBe(
    "#g {\n  type: group;\n  > #rect-1 { type: rect; }\n  > #rect-2 { type: rect; }\n}\n",
  );
  expect(ok(duplicateRule("#a { type: rect; } #b { type: rect; }", "#a"))).toBe(
    "#a { type: rect; } #a-1 { type: rect; } #b { type: rect; }",
  );
});

test("duplicateRule refuses classes, repeats, symbols, sibling functions and mask sources", () => {
  expect(bad(duplicateRule(".c { type: rect; }", ".c"))).toContain("class");
  expect(bad(duplicateRule("#a { type: rect; repeat: 3; }", "#a"))).toContain(
    "repeat",
  );
  expect(
    bad(
      duplicateRule(
        "#a { type: rect; x: calc(sibling-index() * 10px); }\n#b { type: rect; }",
        "#b",
      ),
    ),
  ).toContain("sibling-index");
  expect(
    bad(
      duplicateRule("#m { type: rect; mask: #w; }\n#w { type: rect; }", "#w"),
    ),
  ).toContain("mask source");
  expect(
    bad(
      duplicateRule("@define s { > #c { type: rect; } }\n#i { use: s; }", "#c"),
    ),
  ).toContain("symbol definition");
});

test("duplicateRule then moveElement moves only the copy (geometry and wrapper)", () => {
  const geo =
    "#a {\n  type: rect;\n  x: 10px;\n  y: 20px;\n  width: 5px;\n  height: 5px;\n}\n";
  const d1 = duplicateRule(geo, "#a");
  if (!d1.ok) throw new Error(d1.error);
  const id = d1.ids?.get("a");
  const out = ok(moveElement(d1.source, `#${id}`, "rect", 7, -3));
  expect(out.startsWith(geo.trimEnd())).toBe(true);
  expect(out).toContain(`#${id} {\n  type: rect;\n  x: 17px;\n  y: 17px;`);

  const wrapped = [
    "@keyframes spin { to { transform: rotate(360deg); } }",
    "#w {\n  transform: translate(50px, 60px);\n\n  > #s { type: rect; width: 4px; height: 4px; animation: spin 1s; }\n}",
    "",
  ].join("\n");
  const d2 = duplicateRule(wrapped, "#w");
  if (!d2.ok) throw new Error(d2.error);
  const child = d2.ids?.get("s");
  expect(child).toBe("s-1");
  const moved = ok(moveElement(d2.source, `#${child}`, "rect", 5, 5));
  expect(moved.startsWith(wrapped.trimEnd())).toBe(true);
  expect(moved).toContain(
    "#w-1 {\n  transform: translate(55px, 65px);\n\n  > #s-1 {",
  );
});

// --- auto-key and animated transforms ----------------------------------------

const HEAD = ":root { width: 800px; height: 600px; duration: 5s; }\n";

/** A keyed canvas edit at `timeMs`, as app.tsx composes it: the write from the live pose, then autoKeyEdit. */
function keyAt(
  src: string,
  timeMs: number,
  edit: (s: string) => ReturnType<typeof resizeElement>,
): string {
  const next = ok(edit(src));
  const r = autoKeyEdit(src, next, "#p", { timeMs, lengthMs: 5000 });
  if (!r?.ok) throw new Error("not keyed");
  return r.source;
}

/** The node's frame at the playhead: the static rule with its transform swapped for the live value. */
const liveFrame = (src: string, transform: string, box: Box) =>
  frameOf(
    nodeById(
      src.replace(/(#p \{[^}]*transform: )[^;]*/, `$1${transform}`),
      "p",
    ),
    box,
  );

test("auto-key: resizes at two times key the live pose, static rule and origin untouched", () => {
  const box = rectBox(0, 0, 10, 10);
  const live = (t: string) => (p: string) => (p === "transform" ? t : null);
  let a = `${HEAD}#p { type: path; d: 'M0 0 L10 10'; transform: translate(100px, 100px) scale(2); }`;
  const s0 = "translate(100px, 100px) scale(2)";
  a = keyAt(a, 1000, (s) =>
    resizeElement(
      s,
      "#p",
      "path",
      liveFrame(s, s0, box),
      { fx: 1.5, fy: 1, anchor: { x: 0, y: 0 } },
      live(s0),
    ),
  );
  const s1 = "translate(100px, 100px) scale(3, 2)";
  expect(a).toMatch(
    /20%[^{]*\{ transform: translate\(100px, 100px\) scale\(3, 2\); \}/,
  );
  // At 3s the pose holds the first key; the anchor (10, 10) stays put through translate.
  a = keyAt(a, 3000, (s) =>
    resizeElement(
      s,
      "#p",
      "path",
      liveFrame(s, s1, box),
      { fx: 1, fy: 2, anchor: { x: 10, y: 10 } },
      live(s1),
    ),
  );
  expect(a).toMatch(
    /60%[^{]*\{ transform: translate\(100px, 80px\) scale\(3, 4\); \}/,
  );
  expect(a).not.toContain("-wrap");
  expect(a).not.toContain("transform-origin");
  expect(a).toContain(
    "#p { type: path; d: 'M0 0 L10 10'; transform: translate(100px, 100px) scale(2);",
  );
});

test("auto-key: rotates at two times key the live pose about the box centre, no origin added", () => {
  const box = rectBox(0, 0, 10, 10);
  const live = (t: string) => (p: string) => (p === "transform" ? t : null);
  let a = `${HEAD}#p { type: path; d: 'M0 0 L10 10'; transform: translate(100px, 100px); }`;
  const s0 = "translate(100px, 100px)";
  a = keyAt(a, 1000, (s) =>
    rotateElement(s, "#p", "path", liveFrame(s, s0, box), 90, live(s0)),
  );
  expect(a).toMatch(
    /20%[^{]*\{ transform: translate\(110px, 100px\) rotate\(90deg\); \}/,
  );
  const s1 = "translate(110px, 100px) rotate(90deg)";
  const f1 = liveFrame(a, s1, box);
  expect(rotationPivot(a, "#p", "path", f1)).toEqual({ x: 5, y: 5 });
  a = keyAt(a, 3000, (s) =>
    rotateElement(s, "#p", "path", liveFrame(s, s1, box), 180, live(s1)),
  );
  expect(a).toMatch(
    /60%[^{]*\{ transform: translate\(110px, 110px\) rotate\(180deg\); \}/,
  );
  expect(a).not.toContain("-wrap");
  expect(a).not.toContain("transform-origin");
  expect(a).toContain(
    "#p { type: path; d: 'M0 0 L10 10'; transform: translate(100px, 100px); animation:",
  );
});

const LOOP = `${HEAD}@keyframes bob { to { transform: translate(0px, 20px); } }
#p { type: path; d: 'M0 0 L10 10'; animation: bob 1s infinite alternate; }`;

test("auto-key: an authored loop is not keyed into; the edit goes to the wrapper", () => {
  const live = () => "translate(0px, 10px)";
  const mv = describeMovability(LOOP, "#p", "path", true)!;
  expect(mv.move.how).toBe("wrap");
  expect(mv.rotate.how).toBe("wrap");
  expect(mv.scale).toEqual({
    how: "disabled",
    reason:
      "its transform is animated by a shared or hand-written animation; change its size in the inspector",
  });
  const moved = ok(moveElement(LOOP, "#p", "path", 5, 0, live));
  expect(moved).toContain("#p-wrap {\n  transform: translate(5px, 0px);");
  expect(moved).toContain(
    "@keyframes bob { to { transform: translate(0px, 20px); } }",
  );
  // A track named the way auto-key names this element's transform track is keyed in place.
  const own = LOOP.replaceAll("bob", "p-transform-2");
  expect(describeMovability(own, "#p", "path", true)!.move.how).toBe(
    "transform",
  );
  expect(describeMovability(own, "#p", "path", true)!.rotate.how).toBe(
    "transform",
  );
  expect(describeMovability(own, "#q", "path", true)).toBeNull();
  const other = LOOP.replaceAll("bob", "q-transform");
  expect(describeMovability(other, "#p", "path", true)!.move.how).toBe("wrap");
});

test("rotate without auto-key: an animated element turns its wrapper about its own pivot", () => {
  const src = `${HEAD}@keyframes spin { to { transform: rotate(360deg); } }
#s { type: rect; x: 20px; y: 30px; width: 10px; height: 10px; animation: spin 2s infinite; }`;
  const mv = describeMovability(src, "#s", "rect")!;
  expect(mv.rotate).toMatchObject({ how: "wrap", refusal: null });
  expect(mv.scale.how).toBe("geometry");
  const box = rectBox(20, 30, 10, 10);
  const frame = frameOf(nodeById(src, "s"), box);
  const pivot = rotationPivot(src, "#s", "rect", frame);
  expect(pivot).toEqual({ x: 25, y: 35 });
  const out = ok(rotateElement(src, "#s", "rect", frame, 30));
  expect(out).toContain("#s-wrap {");
  expect(out).toMatch(/#s-wrap \{[^>]*rotate\(30deg\)/);
  expect(out).toContain(
    "@keyframes spin { to { transform: rotate(360deg); } }",
  );
  near(world(out, "s", pivot), world(src, "s", pivot));
  const c = world(src, "s", { x: 20, y: 30 });
  const r = (30 * Math.PI) / 180;
  const d = { x: c.x - 25, y: c.y - 35 };
  near(world(out, "s", { x: 20, y: 30 }), {
    x: 25 + d.x * Math.cos(r) - d.y * Math.sin(r),
    y: 35 + d.x * Math.sin(r) + d.y * Math.cos(r),
  });
  // A second turn reads the wrapper's frame and keeps the same pivot.
  expect(describeMovability(out, "#s", "rect")!.rotate).toEqual({
    how: "wrapper",
    selector: "#s-wrap",
  });
  const w = frameOf(nodeById(out, "s-wrap"), rectBox(0, 0, 0, 0));
  const out2 = ok(rotateElement(out, "#s", "rect", frame, 75, undefined, w));
  expect(out2).toMatch(/rotate\(75deg\)/);
  near(world(out2, "s", pivot), world(src, "s", pivot));
});

test("resize without auto-key: a transform-scaled animated element is refused in plain words", () => {
  const src = `${HEAD}@keyframes p-transform { to { transform: rotate(360deg); } }
#p { type: path; d: 'M0 0 L10 10'; animation: p-transform 2s infinite; }`;
  expect(describeMovability(src, "#p", "path")!.scale).toEqual({
    how: "disabled",
    reason:
      "its transform is animated; turn on auto-key to resize it at the playhead, or change its size in the inspector",
  });
  // Auto-key wouldn't help with a hand-written loop, so the wording leaves it out.
  const spin = src.replaceAll("p-transform", "spin");
  expect(describeMovability(spin, "#p", "path")!.scale).toMatchObject({
    reason:
      "its transform is animated by a shared or hand-written animation; change its size in the inspector",
  });
});

test("rotate without auto-key: mid-turn, the wrapper turns about the element's live pivot, origin rounded", () => {
  const src = `${HEAD}@keyframes spin { to { transform: rotate(360deg); } }
#s { type: rect; x: 20px; y: 30px; width: 10px; height: 10px; transform: rotate(40deg); animation: spin 2s infinite; }`;
  const frame = frameOf(nodeById(src, "s"), rectBox(20, 30, 10, 10));
  expect(frame.rotate).toBe(40);
  const pivot = rotationPivot(src, "#s", "rect", frame);
  const out = ok(rotateElement(src, "#s", "rect", frame, 25));
  expect(out).toMatch(
    /transform-origin: -?\d+(?:\.\d{1,2})?px -?\d+(?:\.\d{1,2})?px;/,
  );
  near(world(out, "s", pivot), world(src, "s", pivot));
});

test("auto-key: geometry resizes at two times key x/width from the live box, static rule untouched", () => {
  const head = `${HEAD}#p { type: rect; x: 10px; y: 10px; width: 20px; height: 10px; }`;
  const at = (s: string, box: Box, fx: number, timeMs: number) => {
    const n = nodeById(
      s.replace(
        /x: 10px; y: 10px; width: 20px/,
        `x: ${box.x}px; y: 10px; width: ${box.width}px`,
      ),
      "p",
    );
    return keyAt(s, timeMs, (src) =>
      resizeElement(
        src,
        "#p",
        "rect",
        frameOf(n, box),
        { fx, fy: 1, anchor: { x: box.x, y: 10 } },
        () => null,
      ),
    );
  };
  let a = at(head, rectBox(10, 10, 20, 10), 2, 1000);
  expect(a).toMatch(/20%[^{]*\{ width: 40px; \}/);
  // At 3s the live box is the first key's 40px wide; doubling it keys 80px, not 40px.
  a = at(a, rectBox(10, 10, 40, 10), 2, 3000);
  expect(a).toMatch(/60%[^{]*\{ width: 80px; \}/);
  expect(a).not.toContain("transform");
  expect(a).toContain(
    "#p { type: rect; x: 10px; y: 10px; width: 20px; height: 10px;",
  );
});

// --- states, symbols and repeats ---------------------------------------------

const SCENE = `@machine m { initial: a; state a { to: b on click(#g); } state b {} }
@define dot {
  type: circle;
  r: 5px;
  fill: red;
  > #inner { type: circle; r: 2px; }
}
@define big { use: dot; r: 9px; }
#g {
  type: group;
  > #ray { repeat: 3; type: circle; cx: calc(sibling-index() * 10px); }
}
#i { use: dot; cx: 10px; fill: blue; animation-duration: 2s; &:state(b) { fill: green; } }
#j { use: big; }`;

test("a missing :hover block is created on first edit and removed with its last declaration", () => {
  const added = ok(setDeclarations(SCENE, "#ray:hover", { fill: "red" }));
  expect(added).toContain(
    "cx: calc(sibling-index() * 10px);\n    &:hover {\n      fill: red;\n    }\n  }",
  );
  expect(getDeclarations(added, "#ray:hover")).toEqual([
    { property: "fill", value: "red" },
  ]);
  const removed = ok(setDeclarations(added, "#ray:hover", { fill: null }));
  expect(removed).not.toContain("&:hover");
  expect(getDeclarations(removed, "#ray")).toEqual(
    getDeclarations(SCENE, "#ray"),
  );
  // Resetting in a block that doesn't exist is a no-op, not an error.
  expect(ok(setDeclarations(SCENE, "#g:active", { fill: null }))).toBe(SCENE);
});

test("a machine state block is written qualified and matches an unqualified one", () => {
  const g = ok(
    setDeclarations(
      SCENE,
      viewSelector("#g", { kind: "machine", machine: "m", state: "b" }),
      { opacity: "0.5" },
    ),
  );
  expect(g).toContain("  &:state(m.b) {\n    opacity: 0.5;\n  }\n}");
  // #i already has `&:state(b)`: the qualified query edits it instead of adding a second block.
  const i = ok(setDeclarations(SCENE, "#i:state(m.b)", { stroke: "red" }));
  expect(i).toContain("&:state(b) { fill: green; stroke: red; }");
  expect(i.match(/&:state/g)).toHaveLength(1);
});

test("@name edits the @define block itself", () => {
  expect(getDeclarations(SCENE, "@dot")?.map((d) => d.property)).toEqual([
    "type",
    "r",
    "fill",
  ]);
  const out = ok(setDeclarations(SCENE, "@dot", { r: "7px" }));
  expect(out).toContain("type: circle;\n  r: 7px;\n  fill: red;");
  expect(describeRule(SCENE, "@dot")?.isSymbol).toBe(true);
});

test("symbol instances: inherited declarations, overrides and reset", () => {
  expect(symbolUsers(SCENE, "dot")).toEqual(["#i", "#j"]);
  expect(
    symbolDeclarations(SCENE, "big").map((d) => `${d.property}:${d.value}`),
  ).toEqual(["type:circle", "r:5px", "fill:red", "r:9px"]);
  const own = getDeclarations(SCENE, "#i") ?? [];
  expect([...overriddenProps(own, symbolDeclarations(SCENE, "dot"))]).toEqual([
    "fill",
  ]);
  // A longhand at the use site overrides the symbol's shorthand.
  expect([
    ...overriddenProps(
      [{ property: "animation-duration" }],
      [{ property: "animation" }],
    ),
  ]).toEqual(["animation-duration"]);
  const out = ok(resetOverrides(SCENE, "#i"));
  expect(out).toContain("#i { use: dot; cx: 10px; animation-duration: 2s;");
});

test("node selectors resolve to the rule that draws them", () => {
  expect(ruleSelectorFor(SCENE, "#ray-2")).toBe("#ray");
  expect(ruleSelectorFor(SCENE, "#i.inner")).toBe("#inner");
  expect(ruleSelectorFor(SCENE, "#g")).toBe("#g");
  expect(ruleSelectorFor(SCENE, "#nope-1")).toBe("#nope-1");
  // A part whose id is also a top-level rule stays unresolved rather than editing that rule.
  const clash = `${SCENE}\n#inner { type: rect; }`;
  expect(ruleSelectorFor(clash, "#i.inner")).toBe("#i.inner");
  expect(isPerCopy("calc(sibling-index() * 10px)")).toBe(true);
  expect(isPerCopy("random(per-element, 0, 1)")).toBe(true);
  expect(isPerCopy("10px")).toBe(false);
});

test("auto-key leaves a state-block edit static", () => {
  const next = ok(setDeclarations(SCENE, "#g:state(m.b)", { opacity: "0.5" }));
  expect(autoKeyEdit(SCENE, next, "#g", { timeMs: 500 })).toBeNull();
});

test("dragging a per-copy formula is refused with the formula named", () => {
  const mv = describeMovability(SCENE, "#ray", "circle");
  expect(mv?.move).toEqual({
    how: "disabled",
    reason:
      "its cx varies by copy (calc(sibling-index() * 10px)); edit the formula in the inspector",
  });
});

/** Where the node's own geometry is drawn: a move may land in its geometry or its transform. */
function drawn(src: string, id: string): Pt {
  const sd = nodeById(src, id).shapeData as unknown as Record<string, number>;
  return world(src, id, { x: sd.x ?? sd.cx ?? 0, y: sd.y ?? sd.cy ?? 0 });
}

test("ungroupRule undoes groupRules, and pushes the group's move into its children", () => {
  const src =
    "#a {\n  type: rect;\n  x: 1px;\n}\n\n#b {\n  type: rect;\n}\n\n#c {\n  type: rect;\n}\n";
  const grouped = ok(groupRules(src, ["#a", "#b"]));
  const plain = ungroupRule(grouped, "#group-1");
  expect(plain).toMatchObject({ children: ["#a", "#b"] });
  expect(ok(plain).replace(/\n+/g, "\n")).toBe(src.replace(/\n+/g, "\n"));

  const moved = ok(moveElement(grouped, "#group-1", "group", 5, 7));
  const out = ok(ungroupRule(moved, "#group-1"));
  for (const id of ["a", "b"]) near(drawn(out, id), drawn(moved, id));
  expect(nodeById(out, "a").shapeData).toMatchObject({ x: 6, y: 7 });
});

test("ungroupRule: nested and inline groups keep comments, order and parent", () => {
  const src = `#out {
  type: group;
  transform: rotate(10deg);

  > #g {
    /* pair */
    transform: translate(3px, 4px);

    > #x { type: circle; r: 2px; }
    > #y {
      type: group;
      > #z { type: rect; }
    }
  }
  > #last { type: rect; }
}`;
  const out = ok(ungroupRule(src, "#g"));
  expect(out).toContain("/* pair */");
  expect(out).toContain("\n  > #y {\n");
  expect(nodeById(out, "out").children.map((c) => c.id)).toEqual([
    "x",
    "y",
    "last",
  ]);
  for (const id of ["x", "z"]) near(drawn(out, id), drawn(src, id));
  const inline = "#g { > #x { type: rect; } } #y { type: rect; }";
  expect(nodeById(ok(ungroupRule(inline, "#g")), "x").parent!.id).toBe("root");
});

test("ungroupRule refuses what it can't keep, with a reason", () => {
  const g = (decls: string, child = "", rest = "") =>
    bad(
      ungroupRule(
        `${SPIN}#g { ${decls} > #x { type: rect; ${child} } } ${rest}`,
        "#g",
      ),
    );
  expect(g("opacity: 0.5;")).toContain("opacity");
  expect(g("transform: scale(2);")).toContain("scaled");
  expect(g("animation: spin 1s;")).toContain("animation");
  expect(g("", "z-index: 2;")).toContain("z-index");
  expect(g("", "x: calc(sibling-index() * 2);")).toContain("sibling-index");
  expect(g("", "", "#m { type: rect; mask: #g; }")).toContain("referenced");
  expect(g("transform: translate(1px, 0px);", "animation: spin 1s;")).toContain(
    "#x needs the group",
  );
  expect(bad(ungroupRule("#r { type: rect; }", "#r"))).toContain("group");
});

// --- symbol-provided values --------------------------------------------------

const gallery = (name: string) =>
  readFileSync(
    new URL(`../../../../examples/popkorn/${name}.css`, import.meta.url),
    "utf8",
  );

test("a move starts from the position the symbol provides", () => {
  const watch = gallery("15-procedural--astronomical-watch");
  const out = ok(moveElement(watch, "#track-inner", "circle", 10, -5));
  expect(nodeById(out, "track-inner").shapeData).toMatchObject({
    cx: 250,
    cy: 235,
    r: 58,
  });
  expect(nodeById(out, "track-mid").shapeData).toMatchObject({ cx: 240 });

  const src = `@define base { type: rect; x: 40px; y: 20px; width: 10px; height: 10px; }
@define mid { use: base; y: 30px; }
@define turned { type: rect; transform: translate(5px, 6px) scale(2); }
#a { use: mid; }
#b { use: turned; transform: translate(7px, 0px); }`;
  expect(
    nodeById(ok(moveElement(src, "#a", "rect", 1, 1)), "a").shapeData,
  ).toMatchObject({ x: 41, y: 31 });
  expect(
    nodeById(ok(moveElement(src, "#b", "rect", 1, 1)), "b").transform,
  ).toMatchObject({ translateX: 8, translateY: 1, scaleX: 2, scaleY: 2 });
});

test("a move of a symbol's per-copy formula is refused", () => {
  const watch = gallery("15-procedural--astronomical-watch");
  expect(bad(moveElement(watch, "#stars", "circle", 10, 0))).toContain(
    "varies by copy",
  );
  // The same through a rule that overrides one copy.
  const src =
    "#dot { type: circle; repeat: 3; r: 2px; cx: calc(sibling-index() * 10px); }\n#dot-2 { fill: red; }";
  expect(bad(moveElement(src, "#dot-2", "circle", 10, 0))).toContain(
    "varies by copy",
  );
});

test("a symbol's motion path or animated transform refuses the move", () => {
  const src = `@keyframes spin { to { transform: rotate(360deg); } }
@define swim { type: rect; offset-path: path("M 0 0 L 9 9"); }
@define spinner { type: rect; animation: spin 1s infinite; }
#a { use: swim; }
#b { use: spinner; }
#c { use: spinner; animation: none; }`;
  expect(bad(moveElement(src, "#a", "rect", 1, 1))).toContain("motion path");
  expect(bad(moveElement(src, "#b", "rect", 1, 1))).toContain("animated");
  // An own `animation` replaces the symbol's.
  expect(ok(moveElement(src, "#c", "rect", 1, 1))).toContain("x: 1px");
});

test("a transform in the symbol's own :hover blocks a move of the instance", () => {
  const src = `@define s { type: rect; transform: translate(1px, 0); &:hover { transform: scale(2); } }
#a { use: s; }`;
  expect(bad(moveElement(src, "#a", "rect", 1, 1))).toContain(":hover");
});

test("a circle placed by x/y moves and resizes by x/y", () => {
  const src = "#c { type: circle; x: 100px; y: 50px; r: 20px; }";
  const out = ok(moveElement(src, "#c", "circle", 10, 5));
  expect(out).toBe("#c { type: circle; x: 110px; y: 55px; r: 20px; }");
  expect(nodeById(out, "c").shapeData).toMatchObject({ cx: 130, cy: 75 });
  const frame = frameOf(nodeById(src, "c"), {
    x: 100,
    y: 50,
    width: 40,
    height: 40,
  });
  const big = ok(
    resizeElement(src, "#c", "circle", frame, {
      fx: 2,
      fy: 2,
      anchor: { x: 100, y: 50 },
    }),
  );
  expect(big).toBe("#c { type: circle; x: 100px; y: 50px; r: 40px; }");
  // Keyed, the centre is written from where the player draws it.
  const live = (p: string) => (p === "cx" ? "120px" : "70px");
  expect(ok(moveElement(src, "#c", "circle", 10, 5, live))).toContain(
    "cx: 130px; cy: 75px;",
  );
});

test("a part name two symbols share is refused, not edited in the first", () => {
  const koi = gallery("04-symbols-and-motion-path");
  expect(ruleSelectorFor(koi, "#elder.tail")).toBe("#elder.tail");
  expect(ruleSelectorFor(koi, "#elder.dorsal")).toBe("#dorsal");
  expect(bad(setDeclarations(koi, "#tail", { opacity: "0.5" }))).toContain(
    "ambiguous",
  );
  const mv = describeMovability(koi, "#elder.tail", "group");
  expect(mv?.move).toMatchObject({ how: "disabled" });
  expect(bad(moveElement(koi, "#elder.tail", "group", 1, 1))).toContain(
    "#tail",
  );
});

test("a repeat copy never resolves to a symbol part that has its name", () => {
  const src = `@define s { > #ray-2 { type: rect; } }
#ray { type: rect; repeat: 3; }
#i { use: s; }`;
  expect(ruleSelectorFor(src, "#ray-2")).toBe("#ray");
  expect(ruleSelectorFor(src, "#i.ray-2")).toBe("#ray-2");
});

test("nodeCustomProps lists element and symbol properties, not :root ones", () => {
  const src = `:root { --a: 1; } @define s { --b: 2; } #g { --c: 3; > #k { --d: 4; type: rect; } }`;
  expect([...nodeCustomProps(src)].sort()).toEqual(["--b", "--c", "--d"]);
});

test("a symbol's state block reads as it is written, not as its expanded longhands", () => {
  const src =
    "@define s { type: rect; &:hover { border: 2px solid red; opacity: 0.5; } }\n#a { use: s; }";
  expect(writtenDecls(src, inheritedDeclarations(src, "#a:hover"))).toEqual([
    { property: "border", value: "2px solid red" },
    { property: "opacity", value: "0.5" },
  ]);
});
