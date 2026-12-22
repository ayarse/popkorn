import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { lottieLosses } from "./lottie-loss";

test("splits the feature from its elements", () => {
  expect(lottieLosses(["text not exported: #a, #b +2 more"])).toEqual([
    { text: "Text", nodes: "#a, #b +2 more" },
  ]);
  expect(lottieLosses(["something new: #a"])).toEqual([
    { text: "something new", nodes: "#a" },
  ]);
});

test("every converter warning has plain wording", () => {
  const src = readFileSync(
    new URL(
      "../../../popkorn-converters/src/popkorn2lottie.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const features = [
    ...src.matchAll(/(?:this\.skip|this\.warnings\.push)\(\s*"([^"]+)"/g),
  ].map((m) => m[1]);
  features.push(
    ...[...src.matchAll(/\[(?:blurs|shadows), "([^"]+)"\]/g)].map((m) => m[1]),
    "text not exported",
    "image not exported",
  );
  expect(features.length).toBeGreaterThan(12);
  for (const f of features) {
    expect(lottieLosses([`${f}: #a`])[0].text).not.toBe(f);
  }
});
