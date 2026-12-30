import { expect, test } from "bun:test";
import { checkLottie } from "./lottie-export";

test("a scene driven by time gets no frozen-binding warning, a pointer-driven one does", async () => {
  const check = async (input: string) =>
    new TextDecoder().decode(
      await checkLottie(
        `#a { type: rect; width: 9px; height: 9px; fill: #f00; opacity: calc(input(${input}) / 9); }`,
      ),
    );
  expect(await check("time")).toBe("[]");
  expect(await check("cursor.x")).toContain("input() bindings frozen");
});
