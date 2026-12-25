import { expect, test } from "bun:test";
import { parse, type Value } from "@popkorn/parser";
import { buildSceneGraph } from "./builder.js";
import { foldSiblingFns } from "./sibling.js";
import {
  foldVariables,
  hasVariableReference,
  resolveStaticVars,
} from "./static-vars.js";

const val = (src: string): Value =>
  parse(`#b { r: ${src}; }`).rules[0].declarations[0].value;

const vars = new Map<string, Value>([["--lo", val("4px")]]);

test("resolveStaticVars: inlines static var()s inside random() operands", () => {
  const out = resolveStaticVars(val("random(var(--lo), 10px)"), vars);
  expect(out).toMatchObject({ type: "random", min: { value: 4, unit: "px" } });
});

test("resolveStaticVars: keeps round()'s strategy when folding leaves", () => {
  const out = resolveStaticVars(
    val("calc(round(up, var(--lo) * input(cursor.x), 5px))"),
    vars,
  );
  expect(JSON.stringify(out)).toContain('"strategy":"up"');
});

test("resolveStaticVars: returns the same object when nothing is static", () => {
  const v = val("var(--reactive) 2px");
  expect(resolveStaticVars(v, vars)).toBe(v);
});

test("hasVariableReference: random() operands are build-time, not bindings", () => {
  expect(hasVariableReference(val("random(var(--lo), 10px)"))).toBe(false);
  expect(hasVariableReference(val("calc(var(--lo) + 1px)"))).toBe(true);
});

test("foldSiblingFns: folds sibling-index() inside random() operands", () => {
  const out = foldSiblingFns(val("random(0px, calc(sibling-index() * 10px))"), {
    index: 3,
    count: 5,
  });
  expect(JSON.stringify(out)).not.toContain("sibling-index");
});

test("time-remap resolves a shared var() easing", () => {
  const scene = buildSceneGraph(
    parse(
      ":root { --e0: cubic-bezier(0, 0, 1, 1); } #a { type: group; time-remap: 0s 0s var(--e0), 1s 3s; }",
    ),
  );
  expect(scene.children[0].timeRemap).toEqual([
    {
      input: 0,
      output: 0,
      easing: { type: "cubic-bezier", x1: 0, y1: 0, x2: 1, y2: 1 },
    },
    { input: 1000, output: 3000, easing: undefined },
  ]);
});

const folded = (css: string) =>
  foldVariables(parse(`:root { ${css} }`).variables);

test("foldVariables: follows chains, and leaves cycles and input() unresolved", () => {
  const v = folded(
    "--a: var(--b); --b: var(--c, 1px); --c: #fff; --x: f(var(--y)); --y: f(var(--x)); --i: input(cursor.x); --j: var(--i);",
  );
  expect(v.get("--a")).toMatchObject({ type: "color", value: "#fff" });
  expect(v.get("--x")).toMatchObject({ type: "function" });
  expect(resolveStaticVars(val("var(--j)"), v)).toMatchObject({
    type: "variable",
  });
});

test("foldVariables: a doubling chain is refused, not expanded", () => {
  let css = "--v0: 1px;";
  for (let i = 1; i < 60; i++)
    css += `--v${i}: f(var(--v${i - 1}), var(--v${i - 1}));`;
  expect(() => folded(css)).toThrow("custom properties expand");
});

test("resolveStaticVars: a list var splices into function args and like lists", () => {
  const v = folded(
    "--rgb: 1, 2, 3; --pair: 4px 5px; --stops: red 0%, blue 9%;",
  );
  const args = (src: string) => {
    const out = resolveStaticVars(val(src), v);
    return out.type === "function" ? out.args.length : 0;
  };
  expect(args("rgba(var(--rgb), 0.5)")).toBe(4);
  expect(args("linear-gradient(90deg, var(--stops))")).toBe(5);
  expect(resolveStaticVars(val("1px var(--pair)"), v)).toMatchObject({
    values: [{ value: 1 }, { value: 4 }, { value: 5 }],
  });
  // Groups of a comma list stay groups.
  const groups = resolveStaticVars(val("var(--pair), var(--pair)"), v);
  expect(groups.type === "list" && groups.values.length).toBe(2);
});
