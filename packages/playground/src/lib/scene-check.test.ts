import { expect, test } from "bun:test";
import { checkScene } from "./scene-check";

const REMOTE = "https://evil.example/x.png";
const PNG = "data:image/png;base64,AAAA";
const image = (decls: string, rest = "") =>
  `:root { width: 10px; height: 10px; } #a { type: image; ${decls} } ${rest}`;

test("a scene that can't be built is refused", () => {
  expect(() => checkScene("#a { use: nope; }")).toThrow("can't be played");
  expect(() => checkScene('#a { content: "x }')).toThrow("parse errors");
});

const refused: Record<string, string> = {
  url: image(`content: url("${REMOTE}");`),
  "single quotes": image(`content: url('${REMOTE}');`),
  "bare string": image(`content: "${REMOTE}";`),
  "protocol-relative": image(`content: url("//evil.example/x.png");`),
  "relative path": image(`content: url("/examples/x.png");`),
  "upper case": image(`content: url("HTTPS://evil.example/x.png");`),
  escapes: image(`content: url("\\https://evil.example/x.png");`),
  blob: image(`content: url("blob:https://evil.example/1");`),
  hover: image(`content: url("${PNG}"); &:hover { content: "${REMOTE}"; }`),
  active: image(`content: "${PNG}"; &:active { content: url("${REMOTE}"); }`),
  "machine state": image(
    `content: "${PNG}"; &:state(on) { content: url("${REMOTE}"); }`,
    "@machine m { initial: off; state off { to: on on click(#a); } state on { to: off on click(#a); } }",
  ),
  "state child": `#g { type: group; &:hover { > #a { content: "${REMOTE}"; } } > #a { type: image; content: "${PNG}"; } }`,
  variable: `:root { --i: url("${REMOTE}"); } ${image("content: var(--i);")}`,
  "variable chain": `:root { --j: "${REMOTE}"; --i: var(--j); } ${image("content: var(--i);")}`,
  "variable cycle": `:root { --j: var(--i, "${REMOTE}"); --i: var(--j); } ${image("content: var(--i);")}`,
  fallback: image(`content: var(--none, url("${REMOTE}"));`),
  "variable in a state": `:root { --i: "${REMOTE}"; } ${image(`content: "${PNG}"; &:hover { content: var(--i); }`)}`,
  symbol: `@define pic { type: image; content: url("${REMOTE}"); } #a { use: pic; }`,
  "symbol part": `@define pic { type: group; > #p { type: image; content: url("${REMOTE}"); } } #a { use: pic; }`,
  "use-site override": `@define pic { type: image; content: "${PNG}"; } #a { use: pic; content: "${REMOTE}"; }`,
  repeat: image(`repeat: 3; content: "${REMOTE}";`),
};
for (const [name, css] of Object.entries(refused))
  test(`refuses an outside picture: ${name}`, () => {
    expect(() => checkScene(css)).toThrow("stored in the scene as data: URIs");
  });

test("embedded pictures and URLs shown as text are fine", () => {
  checkScene(image(`content: url("${PNG}"); &:hover { content: "${PNG}"; }`));
  checkScene(
    `:root { --i: url("${PNG}"); } ${image("content: var(--i, url('data:x'));")}`,
  );
  checkScene(`#t { type: text; content: "${REMOTE}"; }`);
  checkScene(image("width: 5px;"));
});
