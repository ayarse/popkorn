import { afterEach, expect, test } from "bun:test";
import { createExportLoop } from "./export-common";

const g = globalThis as Record<string, unknown>;
const saved = {
  OffscreenCanvas: g.OffscreenCanvas,
  Path2D: g.Path2D,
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
