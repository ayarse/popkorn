import { afterEach, expect, test } from "bun:test";
import { createExportLoop, runExportWorker } from "./export-common";
import { checkLottie, exportLottie } from "./lottie-export";
import { STALE_MESSAGE } from "./stale";

const g = globalThis as Record<string, unknown>;
const saved = {
  OffscreenCanvas: g.OffscreenCanvas,
  Path2D: g.Path2D,
  Worker: g.Worker,
};
afterEach(() => {
  Object.assign(g, saved);
});

/** A canvas that records the colour and box of every filled rect. */
function stubCanvas(): string[] {
  const fills: string[] = [];
  let box: number[] = [];
  const ctx: Record<string, unknown> = {
    rect: (...b: number[]) => {
      box = b;
    },
    fill: () => fills.push(`${ctx.fillStyle} ${box}`),
  };
  const recorder = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : () => {}),
  });
  g.OffscreenCanvas = class {
    getContext = () => recorder;
  };
  g.Path2D = class {
    rect() {}
  };
  return fills;
}

test("exported frames paint the scene's background", () => {
  const fills = stubCanvas();
  const { loop } = createExportLoop(
    ":root { width: 40px; height: 30px; background: #0a1030; }",
    "gif",
  );
  loop.seek(0);
  expect(fills).toContain("#0a1030 0,0,40,30");
});

test("a worker script that won't load asks for a reload", async () => {
  stubCanvas();
  g.Worker = class {
    onerror?: (e: unknown) => void;
    terminate() {}
    postMessage() {
      this.onerror?.({ type: "error" });
    }
  };
  const run = runExportWorker("lottie", "", {}, exportLottie);
  await expect(run).rejects.toThrow(STALE_MESSAGE);
});

test("Lottie export and its check answer in JSON bytes", async () => {
  const css =
    ":root { width: 40px; height: 30px; } #a { type: rect; width: 5px; height: 5px; fill: red; &:hover { fill: blue; } }";
  const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));
  expect(json(await exportLottie(css, { durationMs: 2000 })).w).toBe(40);
  expect(json(await checkLottie(css))).toEqual([
    "interactive states not exported: #a",
  ]);
});
