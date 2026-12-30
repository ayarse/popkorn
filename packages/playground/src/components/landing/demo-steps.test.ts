import { expect, test } from "bun:test";
import { convertPopkorn, popkornExportWarnings } from "@popkorn/converters";
import { checkScene } from "@/lib/scene-check";
import {
  DEMO_PROMPT,
  diffLines,
  EYE_KEY,
  EYE_LINES,
  EYE_SWAPS,
  SOLAR_KEY,
  SOLAR_LINES,
  SOLAR_LOTTIE_SIZE,
  SOLAR_SOURCE_SIZE,
  SOLAR_STEPS,
  SUN_LOTTIE,
  SUN_SOURCE,
} from "./demo-steps";
import { MADE_LARGE } from "./made";

const DIR = `${import.meta.dir}/../../../../../examples/popkorn`;
const scene = async (key: string) => {
  const [file] = [...new Bun.Glob(`*-${key}.css`).scanSync(DIR)];
  return Bun.file(`${DIR}/${file}`).text();
};
const flat = (s: string) => s.replace(/\s+/g, " ");

test("every landing page edit still matches its scene", async () => {
  let css = await scene(SOLAR_KEY);
  for (const { swaps, edit } of SOLAR_STEPS) {
    for (const s of swaps) {
      expect(css.split(s.from)).toHaveLength(2);
      css = css.split(s.from).join(s.to);
    }
    expect(edit(await scene(SOLAR_KEY))).toBe(css);
  }
  const eye = await scene(EYE_KEY);
  const touched = eye
    .split("\n")
    .filter((l) => EYE_SWAPS.some((s) => l.includes(s.from)));
  expect(touched).toHaveLength(EYE_LINES);
});

test("the sizes and excerpts on the landing page are real", async () => {
  const css = await scene(SOLAR_KEY);
  const lottie = JSON.stringify(convertPopkorn(css, {}).lottie);
  expect(css.trimEnd().split("\n")).toHaveLength(SOLAR_LINES);
  expect(`${(css.length / 1000).toFixed(1)} KB`).toBe(SOLAR_SOURCE_SIZE);
  expect(`${(lottie.length / 1e6).toFixed(2)} MB`).toBe(SOLAR_LOTTIE_SIZE);
  expect(flat(css)).toContain(flat(SUN_SOURCE));
  expect(lottie).toContain(SUN_LOTTIE);
});

test("an added line shows as an addition only", () => {
  expect(
    diffLines({ rule: "#a", from: "x: 1;", to: "x: 1;\n  y: 2;" }),
  ).toEqual({ removed: [], added: ["y: 2;"] });
});

test("the bundled gallery scenes still build", async () => {
  const dir = `${import.meta.dir}/../../assets/gallery`;
  const files = [...new Bun.Glob("*.css").scanSync(dir)];
  expect(files).toHaveLength(6);
  for (const f of files)
    expect(checkScene(await Bun.file(`${dir}/${f}`).text())).toBeUndefined();
});

test("gallery prompts and credits come from the scene headers", async () => {
  const dir = `${import.meta.dir}/../../assets/gallery`;
  for (const [file, made] of [
    ["vinyl-player", MADE_LARGE[0]],
    ["microscope", MADE_LARGE[1]],
  ] as const) {
    const header = flat(await Bun.file(`${dir}/${file}.css`).text());
    expect(header).toContain(`Prompt: ${made.prompt}`);
    expect(header).toContain("(Opus 5.5)");
  }
});

test("the Claude app walkthrough plays the scene its prompt made", async () => {
  const css = await Bun.file(
    `${import.meta.dir}/../../assets/payment-check.css`,
  ).text();
  expect(css).toContain(`Prompt: ${DEMO_PROMPT} */`);
  expect(checkScene(css)).toBeUndefined();
  expect(popkornExportWarnings(css, { timed: false })).toEqual([]);
});
