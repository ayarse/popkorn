import { describe, expect, test } from "bun:test";
import {
  canClose,
  dragBox,
  penD,
  penRule,
  shapeRule,
  snapAngle,
  textRule,
} from "./create";
import {
  ancestorKeys,
  countBySelector,
  nodeAtKey,
  reconcileSelection,
  selectionFor,
  type TreeNode,
} from "./scene-keys";
import {
  cssString,
  keepUnit,
  lastValue,
  parseNumber,
  pickerColor,
  stepNumber,
  varName,
} from "./values";
import { clampScale, zoomAt, zoomToRect } from "./view";

const n = (id: string, children: TreeNode[] = [], className?: string) => ({
  id,
  className,
  children,
});
// root > [#pill > [#knob], .dot, .dot]
const tree: TreeNode = n("root", [
  n("pill", [n("knob")]),
  n("dot", [], "dot"),
  n("dot", [], "dot"),
]);

describe("scene keys", () => {
  test("nodeAtKey and ancestors", () => {
    expect(nodeAtKey(tree, "@")?.id).toBe("root");
    expect(nodeAtKey(tree, "@0.0")?.id).toBe("knob");
    expect(nodeAtKey(tree, "@5")).toBeNull();
    expect(ancestorKeys("@0.0")).toEqual(["@", "@0", "@0.0"]);
    expect(ancestorKeys("@")).toEqual(["@"]);
  });

  test("selectionFor picks the first node of a rule, ignoring :state()", () => {
    expect(selectionFor(tree, ".dot")).toEqual({
      selector: ".dot",
      id: "dot",
      key: "@1",
    });
    expect(selectionFor(tree, "#knob:state(on)")?.key).toBe("@0.0");
    expect(countBySelector(tree, ".dot")).toBe(2);
  });

  test("reconcile keeps a valid key, else falls back to the id, else clears", () => {
    const sel = { selector: ".dot", id: "dot", key: "@2" };
    expect(reconcileSelection(tree, sel)).toBe(sel);
    expect(reconcileSelection(tree, { ...sel, key: "@0" })?.key).toBe("@1");
    expect(reconcileSelection(tree, { ...sel, key: null })?.key).toBe("@1");
    expect(reconcileSelection(tree, { ...sel, id: "gone" })).toBeNull();
  });
});

describe("values", () => {
  test("numbers keep their unit", () => {
    expect(parseNumber("12px")).toEqual({ n: 12, unit: "px" });
    expect(parseNumber(".5")).toEqual({ n: 0.5, unit: "" });
    expect(parseNumber("calc(1px + 2px)")).toBeNull();
    expect(stepNumber("10px", 1)).toBe("11px");
    expect(stepNumber("-0.5", 10)).toBe("9.5");
    expect(stepNumber("50%", -10)).toBe("40%");
    expect(stepNumber("auto", 1)).toBeNull();
    expect(keepUnit("20", "10px")).toBe("20px");
    expect(keepUnit("20%", "10px")).toBe("20%");
    expect(keepUnit("20", undefined)).toBe("20");
    expect(keepUnit("red", "10px")).toBe("red");
  });

  test("picker colours only for exact hex", () => {
    expect(pickerColor("#ABC")).toBe("#aabbcc");
    expect(pickerColor("#112233")).toBe("#112233");
    expect(pickerColor("#11223344")).toBeNull();
    expect(pickerColor("red")).toBeNull();
    expect(pickerColor("linear-gradient(red, blue)")).toBeNull();
  });

  test("var references and last declaration", () => {
    expect(varName("var(--accent)")).toBe("--accent");
    expect(varName("var( --a-b , #fff)")).toBe("--a-b");
    expect(varName("calc(var(--a) * 2)")).toBeNull();
    const decls = [
      { property: "fill", value: "red" },
      { property: "fill", value: "blue" },
    ];
    expect(lastValue(decls, "fill")).toBe("blue");
    expect(lastValue(decls, "stroke")).toBeUndefined();
  });
});

describe("view", () => {
  test("zoomAt keeps the pointed spot still", () => {
    const v = zoomAt({ x: 10, y: 20, scale: 1 }, 110, 120, 2);
    // Content point under (110,120) was (100,100); it must still land there.
    expect(v.scale).toBe(2);
    expect(v.x + 100 * v.scale).toBe(110);
    expect(v.y + 100 * v.scale).toBe(120);
    expect(zoomAt(v, 0, 0, 1000).scale).toBe(256);
    expect(zoomAt(v, 0, 0, 1e-6).scale).toBe(0.02);
    // With fit 2 (scale 1 = 200%), the 25,600% cap is scale 128.
    expect(zoomAt(v, 0, 0, 1000, 2).scale).toBe(128);
    expect(clampScale(0.001, 0.5)).toBe(0.04);
  });

  test("zoomToRect centres the rect with padding, fitting the tighter axis", () => {
    // Under v, a content rect 0..100 x 0..50 draws at 10..210 x 20..120.
    const v = { x: 10, y: 20, scale: 2 };
    const out = zoomToRect(
      v,
      { x: 0, y: 0, width: 600, height: 400 },
      { x: 10, y: 20, width: 200, height: 100 },
      50,
    );
    expect(out.scale).toBe(5);
    // Content centre (50, 25) lands on the viewport centre (300, 200).
    expect(out.x + 50 * out.scale).toBe(300);
    expect(out.y + 25 * out.scale).toBe(200);
    // A zero-size rect zooms to the cap instead of dividing by zero.
    expect(
      zoomToRect(
        v,
        { x: 0, y: 0, width: 600, height: 400 },
        { x: 0, y: 0, width: 0, height: 0 },
        40,
      ).scale,
    ).toBe(256);
  });
});

// --- drag gestures: the ghost must land where the engine draws the written source ---

import {
  buildSceneGraph,
  computeLocalMatrix,
  IDENTITY_MATRIX,
  type Matrix3x3,
  multiplyMatrices,
  parse,
  type SceneNode,
} from "@popkorn/player";
import {
  resizeElement,
  rotateElement,
  rotationPivot,
} from "@/lib/source-edits";
import {
  type Affine,
  affineFrom3,
  apply,
  axisLock,
  corners,
  frameOf,
  fromMatrix,
  invert,
  measureQuad,
  resizeCursor,
  resizeDrag,
  resizeFactors,
  rotateDrag,
  rotation,
  toDOMMatrix,
} from "./manipulate";

type P = { x: number; y: number };

function find(src: string, id: string): SceneNode {
  const walk = (n: SceneNode): SceneNode | null =>
    n.id === id
      ? n
      : n.children.reduce<SceneNode | null>((f, c) => f ?? walk(c), null);
  return walk(buildSceneGraph(parse(src))) as SceneNode;
}

/** World matrix of a node: scene coords stand in for client px here. */
function worldOf(n: SceneNode | null): Matrix3x3 {
  const chain: SceneNode[] = [];
  for (let c = n; c; c = c.parent) chain.push(c);
  let m = IDENTITY_MATRIX;
  for (let i = chain.length - 1; i >= 0; i--)
    m = multiplyMatrices(m, computeLocalMatrix(chain[i]));
  return m;
}

const BOX_OF: Record<string, (n: SceneNode) => P[]> = {
  rect: (n) => {
    const s = n.shapeData as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    return corners({ x: s.x, y: s.y, width: s.width, height: s.height });
  },
  path: () => corners({ x: 0, y: 0, width: 100, height: 50 }),
};

/** Client quad, parent quad and measure for `id`, as the canvas would read them. */
function setup(src: string, id: string, type: string) {
  const n = find(src, id);
  const local = BOX_OF[type](n);
  const quad = local.map((c) => apply(fromMatrix(worldOf(n)), c));
  const parentQuad = local.map((c) =>
    apply(fromMatrix(computeLocalMatrix(n)), c),
  );
  const m = measureQuad(quad, parentQuad, fromMatrix(computeLocalMatrix(n)));
  if (!m) throw new Error("degenerate");
  const toParent = invert(fromMatrix(worldOf(n.parent)));
  if (!toParent) throw new Error("singular parent");
  return { n, m, toParent };
}

function landed(out: string, id: string, type: string): P[] {
  const n = find(out, id);
  return BOX_OF[type](n).map((c) => apply(fromMatrix(worldOf(n)), c));
}

/** The node's box (client) with a preview set the way `setPreviewTransform` stores it. */
function previewed(n: SceneNode, type: string, pv: Affine): P[] {
  const [a, b, c, d, e, f] = toDOMMatrix(pv);
  n.previewTransform = [a, c, e, b, d, f, 0, 0, 1];
  const out = BOX_OF[type](n).map((p) => apply(fromMatrix(worldOf(n)), p));
  n.previewTransform = null;
  return out;
}

const expectNear = (a: P[], b: P[]) =>
  a.forEach((p, i) => {
    expect(p.x).toBeCloseTo(b[i].x, 1);
    expect(p.y).toBeCloseTo(b[i].y, 1);
  });

// A skewing ancestor: rotated and non-uniformly scaled.
const wrap = (child: string) => `#par {
  transform: translate(300px, 200px) rotate(25deg) scale(2, 0.5);

  > ${child}
}`;

describe("drag gestures", () => {
  const PATH = wrap(`#p {
    type: path;
    d: path("M0 0 L100 0 L100 50 L0 50 Z");
    transform: translate(10px, 5px) rotate(10deg);
  }`);
  const RECT = wrap(`#r {
    type: rect;
    x: 10px;
    y: 20px;
    width: 80px;
    height: 40px;
    transform: rotate(-15deg);
    transform-origin: center;
  }`);

  for (const [src, id, type] of [
    [PATH, "p", "path"],
    [RECT, "r", "rect"],
  ] as const)
    for (const uniform of [false, true])
      test(`resize ${type}${uniform ? " (Shift)" : ""}: lands on the ghost`, () => {
        const { n, m } = setup(src, id, type);
        const r = resizeDrag(m, { hx: 1, hy: 1 }, { x: 37, y: -21 }, uniform);
        const res = resizeElement(src, `#${id}`, type, frameOf(n, m.box), r);
        if (!res.ok) throw new Error(res.error);
        expectNear(landed(res.source, id, type), r.ghost);
        expectNear(previewed(n, type, r.preview), r.ghost);
      });

  for (const [src, id, type] of [
    [PATH, "p", "path"],
    [RECT, "r", "rect"],
  ] as const)
    for (const uniform of [false, true])
      test(`resize ${type} from the centre (Alt${uniform ? "+Shift" : ""}): lands on the ghost, centre stays`, () => {
        const { n, m } = setup(src, id, type);
        const r = resizeDrag(
          m,
          { hx: 1, hy: 1 },
          { x: 37, y: -21 },
          uniform,
          true,
        );
        const res = resizeElement(src, `#${id}`, type, frameOf(n, m.box), r);
        if (!res.ok) throw new Error(res.error);
        const out = landed(res.source, id, type);
        expectNear(out, r.ghost);
        const before = landed(src, id, type);
        const mid = (q: P[]) => ({
          x: (q[0].x + q[2].x) / 2,
          y: (q[0].y + q[2].y) / 2,
        });
        expectNear([mid(out)], [mid(before)]);
      });

  for (const [src, id, type] of [
    [PATH, "p", "path"],
    [RECT, "r", "rect"],
  ] as const)
    for (const snap of [false, true])
      test(`rotate ${type}${snap ? " (Shift)" : ""}: lands on the ghost`, () => {
        const { n, m, toParent } = setup(src, id, type);
        const frame = frameOf(n, m.box);
        const a = apply(toParent, { x: 500, y: 100 });
        const b = apply(toParent, { x: 420, y: 330 });
        const pivot = rotationPivot(src, `#${id}`, type, frame);
        const r = rotateDrag(m, pivot, a, b, frame.rotate, snap);
        if (!r) throw new Error("no rotate");
        if (snap) expect(r.target % 15).toBe(0);
        const res = rotateElement(src, `#${id}`, type, frame, r.target);
        if (!res.ok) throw new Error(res.error);
        expectNear(landed(res.source, id, type), r.ghost);
        expectNear(previewed(n, type, r.preview), r.ghost);
      });
});

test("toDOMMatrix swaps the shear terms into DOMMatrix order", () => {
  const r = rotation(90, { x: 0, y: 0 });
  const [a, b, c, d] = toDOMMatrix(r);
  // DOMMatrix: x' = a·x + c·y, y' = b·x + d·y; a 90° turn takes (1, 0) to (0, 1).
  expect([a, b].map((v) => Math.round(v))).toEqual([0, 1]);
  expect([c, d].map((v) => Math.round(v))).toEqual([-1, 0]);
});

test("resizeFactors: edge handles scale one axis about the centre; Shift and clamps", () => {
  const b = { x: 0, y: 0, width: 100, height: 50 };
  expect(resizeFactors(b, { hx: 1, hy: 0 }, { x: 150, y: 999 }, false)).toEqual(
    {
      fx: 1.5,
      fy: 1,
      anchor: { x: 0, y: 25 },
    },
  );
  expect(
    resizeFactors(b, { hx: 1, hy: 0 }, { x: 150, y: 0 }, true),
  ).toMatchObject({
    fx: 1.5,
    fy: 1.5,
  });
  expect(
    resizeFactors(b, { hx: -1, hy: -1 }, { x: 300, y: 300 }, false),
  ).toMatchObject({
    fx: 0.01,
    fy: 0.02,
    anchor: { x: 100, y: 50 },
  });
});

test("a flat box (a straight line) measures, resizes along its length and rotates", () => {
  // A horizontal 100-unit line, its parent at 2x in client px.
  const local: Affine = [1, 0, 0, 1, 20, 30];
  const parentToClient: Affine = [2, 0, 0, 2, 5, 5];
  const toC = (p: P) => apply(parentToClient, p);
  const parentQuad = [
    { x: 20, y: 30 },
    { x: 120, y: 30 },
    { x: 120, y: 30 },
    { x: 20, y: 30 },
  ];
  const quad = parentQuad.map(toC);
  expect(measureQuad(quad, parentQuad, local)).toBeNull();
  const m = measureQuad(quad, parentQuad, local, parentToClient);
  if (!m) throw new Error("degenerate");
  expect(m.box).toEqual({ x: 0, y: 0, width: 100, height: 0 });
  // The end handle (a corner of the flat box) stretches the length only, with or without Shift.
  for (const uniform of [false, true]) {
    const r = resizeDrag(m, { hx: 1, hy: 1 }, { x: 100, y: 40 }, uniform);
    expect(r.fx).toBeCloseTo(1.5);
    expect(r.fy).toBe(1);
    expect(r.ghost.every((c) => Number.isFinite(c.x + c.y))).toBe(true);
    expectNear([r.ghost[1]], [toC({ x: 170, y: 30 })]);
  }
  const fromCentre = resizeDrag(
    m,
    { hx: -1, hy: 0 },
    { x: -20, y: 0 },
    true,
    true,
  );
  expect(fromCentre.fx).toBeCloseTo(1.2);
  expect(fromCentre.fy).toBe(1);
  // A turn about the line's centre keeps the centre and swings the ends.
  const r = rotateDrag(
    m,
    { x: 50, y: 0 },
    { x: 170, y: 30 },
    { x: 70, y: 130 },
    0,
    false,
  );
  if (!r) throw new Error("no rotate");
  expect(r.target).toBeCloseTo(90);
  expectNear([r.ghost[1]], [toC({ x: 70, y: 80 })]);
});

test("resizeFactors from the centre: the opposite side mirrors", () => {
  const b = { x: 0, y: 0, width: 100, height: 50 };
  expect(
    resizeFactors(b, { hx: 1, hy: 0 }, { x: 150, y: 0 }, false, true),
  ).toEqual({ fx: 2, fy: 1, anchor: { x: 50, y: 25 } });
  expect(
    resizeFactors(b, { hx: -1, hy: 1 }, { x: -50, y: 50 }, true, true),
  ).toMatchObject({ fx: 2, fy: 2 });
});

test("axisLock keeps the dominant axis", () => {
  expect(axisLock({ x: 30, y: -10 })).toEqual({ x: 30, y: 0, axis: "x" });
  expect(axisLock({ x: 3, y: -10 })).toEqual({ x: 0, y: -10, axis: "y" });
});

test("resizeCursor picks the nearest standard cursor for a direction", () => {
  expect(resizeCursor(1, 0)).toBe("ew-resize");
  expect(resizeCursor(-1, 0.1)).toBe("ew-resize");
  expect(resizeCursor(0, -1)).toBe("ns-resize");
  expect(resizeCursor(1, 1)).toBe("nwse-resize");
  expect(resizeCursor(1, -1)).toBe("nesw-resize");
  // A box rotated 30°: its right edge handle points 30° below the x axis.
  expect(resizeCursor(Math.cos(Math.PI / 6), Math.sin(Math.PI / 6))).toBe(
    "nwse-resize",
  );
});

test("affineFrom3 maps the triangle and inverts", () => {
  const s: [P, P, P] = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  const d: [P, P, P] = [
    { x: 5, y: 5 },
    { x: 5, y: 7 },
    { x: 2, y: 5 },
  ];
  const m = affineFrom3(s, d)!;
  expectNear([apply(m, { x: 1, y: 1 })], [{ x: 2, y: 7 }]);
  expectNear([apply(invert(m)!, { x: 2, y: 7 })], [{ x: 1, y: 1 }]);
  expect(affineFrom3([s[0], s[0], s[0]], d)).toBeNull();
});

describe("creation", () => {
  test("dragBox: any drag direction, Shift squares, click centres a default box", () => {
    expect(dragBox({ x: 50, y: 50 }, { x: 10, y: 30 }, false)).toEqual({
      x: 10,
      y: 30,
      width: 40,
      height: 20,
    });
    expect(dragBox({ x: 0, y: 0 }, { x: 40, y: -10 }, true)).toEqual({
      x: 0,
      y: -40,
      width: 40,
      height: 40,
    });
    expect(dragBox({ x: 50, y: 50 }, { x: 60, y: 30 }, false, true)).toEqual({
      x: 40,
      y: 30,
      width: 20,
      height: 40,
    });
    expect(dragBox({ x: 50, y: 50 }, { x: 60, y: 30 }, true, true)).toEqual({
      x: 30,
      y: 30,
      width: 40,
      height: 40,
    });
    expect(dragBox({ x: 100, y: 100 }, null, false)).toEqual({
      x: 50,
      y: 50,
      width: 100,
      height: 100,
    });
  });

  test("pen d: corners are L, a dragged handle makes C with its mirror, closing adds Z", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0, out: { x: 15, y: 5 } },
      { x: 10, y: 10 },
    ];
    expect(penD(pts, false)).toBe("M0 0 C0 0 5 -5 10 0 C15 5 10 10 10 10");
    expect(
      penD(
        pts.slice(0, 2).map(({ x, y }) => ({ x, y })),
        true,
      ),
    ).toBe("M0 0 L10 0");
    expect(
      penD(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 0, y: 10 },
        ],
        true,
      ),
    ).toBe("M0 0 L10 0 L0 10 L0 0 Z");
  });

  test("pen: Alt-split handles, two-point close needs a curve, Shift snaps to 15°", () => {
    const split = [
      { x: 0, y: 0 },
      { x: 10, y: 0, out: { x: 15, y: 5 }, in: { x: 10, y: -5 } },
      { x: 20, y: 0 },
    ];
    expect(penD(split, false)).toBe("M0 0 C0 0 10 -5 10 0 C15 5 20 0 20 0");
    expect(
      canClose([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ]),
    ).toBe(false);
    const lens = [
      { x: 0, y: 0, out: { x: 5, y: -5 } },
      { x: 10, y: 0 },
    ];
    expect(canClose(lens)).toBe(true);
    expect(penD(lens, true)).toBe("M0 0 C5 -5 10 0 10 0 C10 0 -5 5 0 0 Z");
    const s = snapAngle({ x: 0, y: 0 }, { x: 10, y: 1 });
    expect(s.x).toBeCloseTo(Math.hypot(10, 1), 6);
    expect(s.y).toBeCloseTo(0, 6);
    const d = snapAngle({ x: 0, y: 0 }, { x: 10, y: 11 });
    expect(d.x).toBeCloseTo(d.y, 6);
    expect(
      penRule(
        "p",
        [
          { x: 0, y: 0, out: { x: 4, y: 0 }, in: { x: 0, y: 4 } },
          { x: 10, y: 0 },
        ],
        false,
      ),
    ).toContain("d: 'M-5 0 C-1 0 5 0 5 0'");
  });

  test("penRule centres d on the anchors and places it with a translate", () => {
    const rule = penRule(
      "path-1",
      [
        { x: 100, y: 100 },
        { x: 140, y: 120 },
      ],
      false,
    );
    expect(rule).toContain("d: 'M-20 -10 L20 10';");
    expect(rule).toContain("transform: translate(120px, 110px);");
    expect(rule).toContain("stroke: #60a5fa;");
  });

  test("every creation rule parses cleanly", () => {
    for (const text of [
      shapeRule("rect", "rect-1", { x: 1, y: 2, width: 3, height: 4 }),
      shapeRule("ellipse", "ellipse-1", { x: 0, y: 0, width: 10, height: 20 }),
      textRule("text-1", { x: 5.555, y: 6 }),
      penRule(
        "path-1",
        [
          { x: 0, y: 0 },
          { x: 10, y: 0, out: { x: 12, y: 3 } },
          { x: 0, y: 9 },
        ],
        true,
      ),
    ]) {
      const sheet = parse(text);
      expect(sheet.diagnostics.filter((d) => d.severity === "error")).toEqual(
        [],
      );
      expect(sheet.rules).toHaveLength(1);
    }
  });

  test("cssString escapes quotes and newlines and keeps typed escapes", () => {
    expect(cssString('say "hi"')).toBe('"say \\"hi\\""');
    expect(cssString("a\\nb")).toBe('"a\\nb"');
    expect(cssString("end\\")).toBe('"end\\\\"');
    expect(
      parse(`#t { content: ${cssString('x "y" \\')}; }`).rules[0]
        .declarations[0].value,
    ).toEqual({
      type: "string",
      value: 'x "y" \\',
    });
  });
});
