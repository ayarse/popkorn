import { expect, test } from "bun:test";
import { parse } from "@popkorn/parser";
import { buildSceneGraph } from "./scene/builder.js";
import type { CircleData, SceneNode } from "./scene/types.js";

const build = (src: string) => buildSceneGraph(parse(src));
const ids = (n: SceneNode) => n.children.map((c) => c.id);
const byId = (n: SceneNode, id: string): SceneNode => {
  const found = n.children.find((c) => c.id === id);
  if (!found) throw new Error(`no child #${id} (have ${ids(n).join(", ")})`);
  return found;
};
const cx = (n: SceneNode) => (n.shapeData as CircleData).cx;
const cy = (n: SceneNode) => (n.shapeData as CircleData).cy;

// --- expansion count & order -------------------------------------------------

test("repeat stamps N consecutive siblings in document order", () => {
  const root = build(`
    #a { type: rect; width: 1px; }
    #field { type: circle; r: 5px; repeat: 3; }
    #z { type: rect; width: 1px; }
  `);
  expect(ids(root)).toEqual(["a", "field-1", "field-2", "field-3", "z"]);
  // Every copy carries the declared shape.
  for (const c of root.children.filter((c) => c.id.startsWith("field")))
    expect((c.shapeData as CircleData).r).toBe(5);
});

test("repeat: 1 ≡ absent — no suffix, single node keeps its id", () => {
  const root = build(`#solo { type: circle; r: 2px; repeat: 1; }`);
  expect(ids(root)).toEqual(["solo"]);
});

test("count folds a static calc()", () => {
  const root = build(`#c { type: rect; width: 1px; repeat: calc(2 + 2); }`);
  expect(ids(root)).toEqual(["c-1", "c-2", "c-3", "c-4"]);
});

// --- derived ids incl. descendant re-suffix ----------------------------------

test("descendants re-suffix under the copy id", () => {
  const root = build(`
    #field { type: group; repeat: 2;
      > #arm { type: rect; width: 2px;
        > #tip { type: circle; r: 1px; }
      }
    }
  `);
  const f2 = byId(root, "field-2");
  const arm2 = byId(f2, "arm-2");
  expect(arm2.id).toBe("arm-2");
  expect(byId(arm2, "tip-2").id).toBe("tip-2");
});

// --- sibling-index() / sibling-count() ---------------------------------------

test("sibling-index/count count ALL siblings, resolved per copy", () => {
  const root = build(`
    #row { type: group;
      > #bg { type: rect; width: 10px; }
      > #dot { type: circle; r: 2px; repeat: 3;
               cx: calc(sibling-index() * 10px);
               cy: calc(sibling-count() * 1px); }
    }
  `);
  const row = byId(root, "row");
  // bg is sibling 1; the three dots are siblings 2..4, of a total count 4.
  expect(cx(byId(row, "dot-1"))).toBe(20);
  expect(cx(byId(row, "dot-2"))).toBe(30);
  expect(cx(byId(row, "dot-3"))).toBe(40);
  expect(cy(byId(row, "dot-1"))).toBe(4);
});

test("sibling-index resolves inside an @keyframes bound to each copy", () => {
  const root = build(`
    #dot { type: circle; r: 2px; repeat: 3;
           animation: shift 1s linear; }
    @keyframes shift { to { cx: calc(sibling-index() * 100px); } }
  `);
  const at = (n: SceneNode) =>
    n.animations[0].tracks
      .find((t) => t.property === "cx")!
      .stops.find((s) => s.offset === 1)!.value;
  expect(at(byId(root, "dot-1"))).toBe(100);
  expect(at(byId(root, "dot-2"))).toBe(200);
  expect(at(byId(root, "dot-3"))).toBe(300);
});

// --- per-copy override precedence --------------------------------------------

test("a later pure-property rule overrides one copy", () => {
  const root = build(`
    #dot { type: circle; r: 2px; fill: #000000; repeat: 3; }
    #dot-2 { fill: #ff0000; }
  `);
  expect(ids(root)).toEqual(["dot-1", "dot-2", "dot-3"]);
  expect(byId(root, "dot-1").fill).toBe("#000000");
  expect(byId(root, "dot-2").fill).toBe("#ff0000");
  expect(byId(root, "dot-3").fill).toBe("#000000");
});

// --- use: + repeat: composition ----------------------------------------------

test("use: composes with repeat: — each copy is a symbol instance", () => {
  const root = build(`
    @define dot { type: circle; r: 4px; fill: #00f;
      > #halo { type: circle; r: 8px; } }
    #field { use: dot; repeat: 3; }
  `);
  expect(ids(root)).toEqual(["field-1", "field-2", "field-3"]);
  const f2 = byId(root, "field-2");
  expect((f2.shapeData as CircleData).r).toBe(4);
  // Symbol child namespaced under the derived instance id, unique per copy.
  expect(f2.children[0].id).toBe("field-2.halo");
});

// --- nested repeat multiplicativity ------------------------------------------

test("nested repeat multiplies", () => {
  const root = build(`
    #outer { type: group; repeat: 2;
      > #inner { type: rect; width: 1px; repeat: 3; } }
  `);
  expect(ids(root)).toEqual(["outer-1", "outer-2"]);
  expect(ids(byId(root, "outer-1"))).toEqual([
    "inner-1-1",
    "inner-1-2",
    "inner-1-3",
  ]);
  expect(ids(byId(root, "outer-2"))).toEqual([
    "inner-2-1",
    "inner-2-2",
    "inner-2-3",
  ]);
});

// --- random(per-element) distinctness ----------------------------------------

test("random(per-element) rolls independently per copy", () => {
  const root = build(`
    #p { type: circle; r: 2px; repeat: 8;
         cx: random(per-element, 0px, 1000px); }
  `);
  const xs = root.children.map((c) => (c.shapeData as CircleData).cx);
  // Not all identical — each copy seeds off its distinct derived id.
  expect(new Set(xs).size).toBeGreaterThan(1);
});

// --- diagnostics -------------------------------------------------------------

test("repeat: 0 is a diagnostic", () => {
  expect(() => build(`#a { type: rect; width: 1px; repeat: 0; }`)).toThrow(
    /repeat/,
  );
});

test("negative repeat is a diagnostic", () => {
  expect(() => build(`#a { type: rect; width: 1px; repeat: -3; }`)).toThrow(
    /repeat/,
  );
});

test("non-integer repeat is a diagnostic", () => {
  expect(() => build(`#a { type: rect; width: 1px; repeat: 2.5; }`)).toThrow(
    /positive integer/,
  );
});

test("reactive repeat is a diagnostic", () => {
  expect(() =>
    build(`#a { type: rect; width: 1px; repeat: input(cursor.x); }`),
  ).toThrow(/reactive|static count/);
});

test("over-cap repeat is a diagnostic", () => {
  expect(() => build(`#a { type: rect; width: 1px; repeat: 10001; }`)).toThrow(
    /cap/,
  );
});

test("repeat inside @define stamps copies per instance, counted by a parameter", () => {
  const root = build(`
    @define burst {
      --n: 2;
      > #dot { type: circle; r: 2px; repeat: var(--n); cx: calc(sibling-index() * 10px); fill: #111; }
      > #dot-2 { fill: #f00; }
    }
    #a { use: burst; --n: 3; }
    #b { use: burst; repeat: 2; }
  `);
  const a = byId(root, "a");
  expect(ids(a)).toEqual(["a.dot-1", "a.dot-2", "a.dot-3"]);
  expect(a.children.map(cx)).toEqual([10, 20, 30]);
  expect(a.children.map((c) => c.fill)).toEqual(["#111", "#f00", "#111"]);
  expect(ids(byId(root, "b-2"))).toEqual(["b-2.dot-1", "b-2.dot-2"]);
});

test("mask: #id inside a repeat or a symbol finds the copy's own source", () => {
  const maskOf = (root: SceneNode) => {
    const out: Record<string, string | undefined> = {};
    const visit = (n: SceneNode) => {
      if (n.mask) out[n.id] = n.mask.source.id;
      n.children.forEach(visit);
    };
    visit(root);
    return out;
  };
  const parts = `> #hole { type: circle; r: 5px; fill: #000; }
    > #abc { type: circle; r: 5px; fill: #000; }
    > #photo { type: rect; width: 9px; height: 9px; fill: #f00; mask: #hole; }
    > #hex { type: rect; width: 9px; height: 9px; fill: #abc; mask: #abc luminance; }`;
  const outer = "#hole { type: circle; r: 1px; fill: #000; }";
  expect(maskOf(build(`${outer} #b { repeat: 2; ${parts} }`))).toEqual({
    "photo-1": "hole-1",
    "hex-1": "abc-1",
    "photo-2": "hole-2",
    "hex-2": "abc-2",
  });
  expect(
    maskOf(
      build(`@define s { ${parts} } #a { use: s; } #b { use: s; repeat: 2; }`),
    ),
  ).toMatchObject({
    "a.photo": "a.hole",
    "b-1.photo": "b-1.hole",
    "b-2.photo": "b-2.hole",
  });
  // Nested symbols and repeats, a scoped var() carrying the id, and a source outside every copy.
  expect(
    maskOf(
      build(`${outer}
        @define in { > #m { type: circle; r: 1px; fill: #000; } > #x { type: rect; mask: var(--w); } --w: #m; }
        @define out { > #g { repeat: 2; > #i { use: in; } > #y { type: rect; mask: #hole; } } }
        #a { use: out; }`),
    ),
  ).toEqual({
    "a.g.i-1.x": "a.g.i-1.m",
    "a.g.y-1": "hole",
    "a.g.i-2.x": "a.g.i-2.m",
    "a.g.y-2": "hole",
  });
  const hex = build(`#b { repeat: 1; ${parts} }`).children[0].children[3];
  expect(hex.fill).toBe("#abc");
});

test("repeat on the @define itself is a diagnostic", () => {
  expect(() =>
    build(`
      @define d { type: circle; r: 2px; repeat: 3; }
      #x { use: d; }
    `),
  ).toThrow(/@define/);
});

test("a derived id colliding with a declared node is a diagnostic", () => {
  expect(() =>
    build(`
      #field { type: circle; r: 2px; repeat: 3; }
      #field-3 { type: rect; width: 9px; }
    `),
  ).toThrow(/collide|duplicate/);
});

test("use: and a repeat override keep every named :state(), replacing only the same one", () => {
  const machine =
    "@machine m { initial: one; state one {} state two {} state three {} }";
  const states =
    "&:state(one) { opacity: 0.1; } &:state(two) { opacity: 0.2; } &:state(m.three) { opacity: 0.3; }";
  const seen = (css: string, i = 0) =>
    buildSceneGraph(parse(`${machine} ${css}`)).children[i].stateStyles.map(
      (s) => [s.name, s.styles.opacity],
    );

  expect(
    seen(
      `@define s { type: rect; ${states} } #a { use: s; &:state(two) { opacity: 0.9; } }`,
    ),
  ).toEqual([
    ["one", 0.1],
    ["three", 0.3],
    ["two", 0.9],
  ]);
  expect(
    seen(`#a { type: rect; repeat: 2; ${states} } #a-1 { fill: #f00; }`),
  ).toEqual([
    ["one", 0.1],
    ["two", 0.2],
    ["three", 0.3],
  ]);
});
