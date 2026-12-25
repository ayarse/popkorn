import { expect, test } from "bun:test";
import { parseSceneMeta } from "./scene-meta";

test("parseSceneMeta reads Key: Value lines from the first comment block", () => {
  expect(
    parseSceneMeta(`/* Author: LottieFiles
   Author URL: https://lottiefiles.com/ */
/* Converted Lottie — "Free Magic eye Animation" */
#a { fill: red; }`),
  ).toEqual({
    Author: "LottieFiles",
    "Author URL": "https://lottiefiles.com/",
  });
});

test("parseSceneMeta ignores prose colons and later comments", () => {
  expect(
    parseSceneMeta(`/* Hierarchy — the lesson: groups compose.
   Two machines run concurrently: */
/* Author: nope */
#a { fill: red; }`),
  ).toEqual({});
});

test("parseSceneMeta trims values and stays quick on long runs of spaces", () => {
  expect(
    parseSceneMeta("/* Author: Ann  \r\n * Author URL: x.dev  */"),
  ).toEqual({ Author: "Ann", "Author URL": "x.dev" });
  const started = performance.now();
  parseSceneMeta(`/* A: x${" ".repeat(90_000)}x */`);
  expect(performance.now() - started).toBeLessThan(500);
});
