import { expect, test } from "bun:test";
import type { StyleSheet } from "./ast.js";
import { parse } from "./parser.js";
import { serialize } from "./serializer.js";

const decls = (sheet: StyleSheet) =>
  serialize(sheet, { minify: true }).replace(/^#a\{|\}$/g, "");
const codes = (src: string) => parse(src).diagnostics.map((d) => d.code);

test("@function: args, typed defaults, locals and nested calls expand in the parser", () => {
  const src = `
    #a { cx: --dbl(--dbl(3)); cy: --dbl(); fill: --ink(); translate: --pt(4px) ; }
    @function --dbl(--x <number>: 5) returns <number> { result: var(--y); --y: calc(var(--x) * 2); }
    @function --ink() { result: #abc; }
    @function --pt(--x type(<length> | <percentage>), --y: var(--x)) { result: var(--x) var(--y); }`;
  const sheet = parse(src);
  expect(sheet.diagnostics).toEqual([]);
  expect(decls(sheet)).toBe(
    "cx:calc((calc((3*2))*2));cy:calc((5*2));fill:#abc;translate:4px 4px",
  );
  expect(parse(serialize(sheet)).rules[0].declarations[0].value).toEqual(
    sheet.rules[0].declarations[0].value,
  );
});

test("@function: a caller's var() is never captured by a parameter of the same name", () => {
  const src = `
    @function --inner(--x) { result: calc(var(--x) + var(--free)); }
    @function --outer(--x) { result: --inner(calc(var(--x) * 2)); }
    #a { --x: 1; --free: 2; r: --outer(var(--x)); }`;
  expect(decls(parse(src))).toContain(
    "r:calc((calc((var(--x)*2)) + var(--free)))",
  );
  expect(codes(src)).toEqual([]);
});

test("@function: a list result splices, and random(--ident) still parses", () => {
  const src = `
    @function --timing(--d) { result: var(--d) ease-in-out; }
    @keyframes k { 0% { opacity: --half(); } }
    @function --half() { result: 0.5; }
    #a { animation: k --timing(2s) infinite; r: random(--k, 1px, --half()); cx: random(--half(), 1); }`;
  const sheet = parse(src);
  expect(decls({ ...sheet, keyframes: [] })).toBe(
    "animation:k 2s ease-in-out infinite;r:random(--k,1px,0.5);cx:random(0.5,1)",
  );
  expect(sheet.keyframes[0].blocks[0].declarations[0].value).toEqual({
    type: "number",
    value: 0.5,
  });
});

test("@function: bad calls and definitions are reported, not thrown", () => {
  const f = "@function --f(--x) { result: var(--x); }";
  expect(codes(`${f} #a { r: --g(1); }`)).toEqual(["unknown-function"]);
  expect(codes(`${f} #a { r: --f(); }`)).toEqual(["invalid-call"]);
  expect(codes(`${f} #a { r: --f(1, 2); }`)).toEqual(["invalid-call"]);
  expect(codes("@function --f() { result: --f(); } #a { r: --f(); }")).toEqual([
    "invalid-call",
  ]);
  expect(
    codes(
      "@function --f() { --a: var(--a); result: var(--a); } #a { r: --f(); }",
    ),
  ).toEqual(["invalid-call"]);
  expect(codes("@function --f() { r: 1; } #a { r: --f(); }")).toEqual([
    "unknown-property",
    "invalid-function",
  ]);
  expect(() => parse("@function --f() { @media x {} }")).toThrow(/only/);
});

test("@function: a doubling chain is capped", () => {
  let src = "@function --f0(--x) { result: calc(var(--x) + var(--x)); }";
  for (let i = 1; i < 40; i++)
    src += `@function --f${i}(--x) { result: --f${i - 1}(calc(var(--x) + var(--x))); }`;
  expect(() => parse(`${src} #a { r: --f39(1); }`)).toThrow(/more than/);
});
