import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "./parser.js";
import { serialize } from "./serializer.js";

// Strip position metadata (spans + diagnostics) before value-equality: serialize
// reformats text, so source offsets shift, but the AST *value* is unchanged. Same
// rationale that keeps diagnostics out of round-trip comparisons.
function sansPos<T>(node: T): T {
  return JSON.parse(
    JSON.stringify(node, (k, v) =>
      k === "span" ||
      k === "valueSpan" ||
      k === "selectorSpan" ||
      k === "preludeSpan" ||
      k === "diagnostics"
        ? undefined
        : v,
    ),
  );
}

// The correctness gate: serialize is value-preserving in both modes, i.e.
// parse(serialize(parse(src))) deep-equals parse(src).

test("minify: no optional whitespace, no trailing ; before }", () => {
  const out = serialize(parse("#box { width: 100px; fill: #ff0000; }"), {
    minify: true,
  });
  expect(out).toBe("#box{width:100px;fill:#ff0000}");
});

test("minify: number shortening is value-preserving (1.50→1.5, 2.0→2)", () => {
  const out = serialize(parse("#s { a: 1.50; b: 2.0; c: 0.7px; }"), {
    minify: true,
  });
  expect(out).toBe("#s{a:1.5;b:2;c:0.7px}");
  // Compare the AST value only — the synthetic a/b/c props raise
  // unknown-property diagnostics whose offsets differ between the two sources.
  expect(sansPos(parse(out).rules)).toEqual(
    sansPos(parse("#s { a: 1.50; b: 2.0; c: 0.7px; }").rules),
  );
});

test("round-trip: :root overflow survives serialize + re-parse", () => {
  const src = ":root { width: 800px; height: 600px; overflow: visible; }";
  const out = serialize(parse(src));
  expect(out).toContain("overflow: visible");
  expect(parse(out).canvas).toEqual({
    width: 800,
    height: 600,
    overflow: "visible",
  });
});

test("round-trip: :root duration survives pretty and minified", () => {
  const src = ":root { width: 800px; height: 600px; duration: 2.5s; }";
  for (const minify of [false, true]) {
    const out = serialize(parse(src), { minify });
    expect(out).toContain(minify ? "duration:2500ms" : "duration: 2500ms");
    expect(parse(out).canvas?.duration).toBe(2500);
  }
});

test("pretty: 2-space indent, one decl per line", () => {
  expect(serialize(parse("#box { width: 100px; fill: #ff0000; }"))).toBe(
    "#box {\n  width: 100px;\n  fill: #ff0000;\n}\n",
  );
});

test("minify: nested child (>) and pseudo-state (&:) survive", () => {
  const src = "#p { type: group; > #c { r: 20px; } &:hover { fill: #f00; } }";
  const out = serialize(parse(src), { minify: true });
  expect(sansPos(parse(out))).toEqual(sansPos(parse(src)));
  expect(out).toBe("#p{type:group;>#c{r:20px}&:hover{fill:#f00}}");
});

test("state-block child rule (&:hover > #c) round-trips both modes", () => {
  const src =
    "#card { fill: #111; &:hover { fill: #2a2a4a; > #icon { transform: rotate(15deg); } } }";
  const min = serialize(parse(src), { minify: true });
  expect(sansPos(parse(min))).toEqual(sansPos(parse(src)));
  expect(min).toBe(
    "#card{fill:#111;&:hover{fill:#2a2a4a;>#icon{transform:rotate(15deg)}}}",
  );
  expect(sansPos(parse(serialize(parse(src))))).toEqual(sansPos(parse(src)));
});

test("skew transform functions round-trip in both modes", () => {
  const src = "#s { transform: skew(15deg, 5deg) skewX(30deg) skewY(-10deg); }";
  expect(sansPos(parse(serialize(parse(src), { minify: true })))).toEqual(
    sansPos(parse(src)),
  );
  expect(sansPos(parse(serialize(parse(src))))).toEqual(sansPos(parse(src)));
});

test("calc() round-trips (precedence + var/input operands) in both modes", () => {
  const src =
    "#s { cx: calc((var(--i) + 2) * 3px); cy: calc(100px - var(--k) / 2); }";
  // Compare the AST value only — the undeclared var() operands raise
  // (offset-bearing) info diagnostics that differ between the two sources.
  expect(sansPos(parse(serialize(parse(src), { minify: true })))).toEqual(
    sansPos(parse(src)),
  );
  expect(sansPos(parse(serialize(parse(src))))).toEqual(sansPos(parse(src)));
});

test("min/max/clamp round-trip (bare, nested calc, both modes)", () => {
  const src =
    "#s { cx: min(100px, 20px + 5px); cy: clamp(0px, var(--i), 50px); r: calc(max(2, 3) * 4px); }";
  const bare = serialize(parse(src));
  // A bare math function serializes as itself, not wrapped in calc().
  expect(bare).toContain("min(100px, (20px + 5px))");
  expect(bare).toContain("clamp(0px, var(--i), 50px)");
  expect(sansPos(parse(serialize(parse(src), { minify: true })))).toEqual(
    sansPos(parse(src)),
  );
  expect(sansPos(parse(bare))).toEqual(sansPos(parse(src)));
});

test(":root background round-trips for named colors and rgb()/rgba()", () => {
  const src = ":root { width: 400px; height: 300px; background: red; }";
  expect(sansPos(parse(serialize(parse(src), { minify: true })))).toEqual(
    sansPos(parse(src)),
  );
  expect(sansPos(parse(serialize(parse(src))))).toEqual(sansPos(parse(src)));

  const rgbSrc = ":root { background: rgba(26, 26, 46, 0.5); }";
  expect(sansPos(parse(serialize(parse(rgbSrc), { minify: true })))).toEqual(
    sansPos(parse(rgbSrc)),
  );
  expect(sansPos(parse(serialize(parse(rgbSrc))))).toEqual(
    sansPos(parse(rgbSrc)),
  );
});

const examplesDir = fileURLToPath(
  new URL("../../../examples", import.meta.url),
);
function collectCss(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory())
      out.push(
        ...collectCss(`${dir}/${entry.name}`, `${prefix}${entry.name}/`),
      );
    else if (entry.name.endsWith(".css")) out.push(`${prefix}${entry.name}`);
  }
  return out;
}

for (const file of collectCss(examplesDir)) {
  for (const minify of [false, true]) {
    test(`round-trip ${minify ? "minify" : "pretty"}: ${file}`, () => {
      const ast = parse(readFileSync(`${examplesDir}/${file}`, "utf8"));
      expect(sansPos(parse(serialize(ast, { minify })))).toEqual(sansPos(ast));
    });
  }
}

test("multi-layer mask + mask-composite round-trip in both modes", () => {
  const src =
    "#a { type: rect; } #b { type: rect; } #c { type: rect; mask: #a alpha, #b luminance-invert; mask-composite: subtract, add; }";
  for (const minify of [false, true]) {
    const out = serialize(parse(src), { minify });
    expect(sansPos(parse(out))).toEqual(sansPos(parse(src)));
    expect(out).toContain(
      minify
        ? "mask:#a alpha,#b luminance-invert"
        : "#a alpha, #b luminance-invert",
    );
  }
  // Crush renames ids but keeps every mask layer pointing at its source.
  const crushed = serialize(parse(src), { crush: true });
  const c = parse(crushed).rules.find((r) =>
    r.declarations.some((d) => d.property === "mask"),
  );
  const ids = parse(crushed).rules.map((r) =>
    r.selector.type === "id" ? r.selector.name : "",
  );
  const refs = JSON.stringify(
    c?.declarations.find((d) => d.property === "mask")?.value,
  ).match(/#[\w-]+/g);
  expect(refs?.length).toBe(2);
  for (const ref of refs ?? []) expect(ids).toContain(ref.slice(1));
});

test("strings with quotes, backslashes and line breaks round-trip", () => {
  const value = "a\"b'c\\d\ne\r\tf\\n\\";
  const sheet = parse("#t { type: text; content: 'x'; }");
  sheet.rules[0].declarations[1].value = { type: "string", value };
  for (const opts of [{}, { minify: true }, { crush: true }]) {
    const back = parse(serialize(sheet, opts));
    expect(back.diagnostics).toEqual([]);
    expect(back.rules[0].declarations[1].value).toEqual({
      type: "string",
      value,
    });
  }
});

test("var() fallbacks round-trip, nested ones included", () => {
  const src =
    "#a { type: circle; r: var(--r, 40px); fill: var(--a, var(--b, rgb(1, 2, 3))); cx: calc(var(--x, 2px) * 2); }";
  for (const minify of [false, true])
    expect(sansPos(parse(serialize(parse(src), { minify })))).toEqual(
      sansPos(parse(src)),
    );
});
