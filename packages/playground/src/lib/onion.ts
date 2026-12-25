// Onion skin: tinted ghosts of the poses around the playhead. View only; never written to the scene.

import type { SceneNode } from "@popkorn/player";
import { createExportLoop, makeCanvas } from "@/lib/export-common";

const COUNT = 3;
const STEP_MS = 100;
const NEAR_ALPHA = 0.5;
const FAR_ALPHA = 0.12;
const TINT = 0.8;
const PAST = "#ff5a5a";
const FUTURE = "#2fbf71";
/** Longest side of the ghost bitmap (px). */
const MAX_SIDE = 1200;

export interface Ghost {
  timeMs: number;
  past: boolean;
  alpha: number;
}

/** Ghosts around `timeMs`, farthest first so the nearest paints on top; none outside the scene. */
export function planGhosts(timeMs: number, durationMs: number): Ghost[] {
  const out: Ghost[] = [];
  for (let k = COUNT; k >= 1; k--) {
    const alpha =
      NEAR_ALPHA + ((FAR_ALPHA - NEAR_ALPHA) * (k - 1)) / (COUNT - 1);
    const before = timeMs - k * STEP_MS;
    const after = timeMs + k * STEP_MS;
    if (before >= 0) out.push({ timeMs: before, past: true, alpha });
    if (after <= durationMs) out.push({ timeMs: after, past: false, alpha });
  }
  return out;
}

const moves = (n: SceneNode): boolean =>
  n.animations.length > 0 ||
  n.bindings.length > 0 ||
  !!n.particles?.moves ||
  n.timeRemap !== null ||
  n.visibleFrom > 0 ||
  Number.isFinite(n.visibleUntil);

/** Hides what never moves, so a still backdrop neither ghosts nor covers the ghosts. */
export function hideStill(node: SceneNode, moving = false): void {
  if (node.isMaskSource) return;
  const m = moving || moves(node);
  if (!m && node.children.length === 0)
    node.displayNone = node.base.displayNone = true;
  for (const c of node.children) hideStill(c, m);
}

/** Draws the ghosts for a time into `out`; throws when the scene can't be built. */
export function createOnion(
  source: string,
  out: HTMLCanvasElement,
  durationMs: number,
): { draw(timeMs: number): void; settled: Promise<unknown> | undefined } {
  const { canvas, loop, renderer, width, height } = createExportLoop(
    source,
    "gif",
    { durationMs: 0, scale: 4, maxScale: (w, h) => MAX_SIDE / Math.max(w, h) },
  );
  // A ghost is the moving shapes only, never the stage behind them.
  loop.setBackgroundColor(null);
  const root = loop.getScene();
  if (root) hideStill(root);
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  const ghost = makeCanvas(width, height);
  const gctx = ghost.getContext("2d");
  if (!ctx || !gctx) throw new Error("no 2d context");
  loop.seek(0);
  return {
    settled: renderer.whenImagesSettled?.(),
    draw(timeMs) {
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, width, height);
      for (const g of planGhosts(timeMs, durationMs)) {
        loop.seek(g.timeMs);
        gctx.globalCompositeOperation = "copy";
        gctx.globalAlpha = 1;
        gctx.drawImage(canvas, 0, 0);
        gctx.globalCompositeOperation = "source-atop";
        gctx.globalAlpha = TINT;
        gctx.fillStyle = g.past ? PAST : FUTURE;
        gctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = g.alpha;
        ctx.drawImage(ghost, 0, 0);
      }
      // The current pose stays clear of its ghosts.
      loop.seek(timeMs);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "destination-out";
      ctx.drawImage(canvas, 0, 0);
    },
  };
}
