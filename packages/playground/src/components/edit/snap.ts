// Drag snapping: aligns a moving box's edges/centre to other boxes' edges/centres in client pixels.

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A guide line: axis "x" is vertical at x = at spanning y from..to; "y" is horizontal at y = at spanning x. */
export interface SnapGuide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

// NOTE: equal-spacing and resize snapping are not done; add them here when move snapping proves out.

const COINCIDE = 0.01;

/** Axis-aligned client-space boxes of the given quads (4 points each). */
export function snapTargets(quads: { x: number; y: number }[][]): Box[] {
  const out: Box[] = [];
  for (const q of quads) {
    if (q.length === 0) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let ok = true;
    for (const p of q) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        ok = false;
        break;
      }
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (ok) out.push({ minX, minY, maxX, maxY });
  }
  return out;
}

// Per-axis scan state, module-level so the per-frame scan allocates nothing.
let best = Infinity;
let bestEdge = false;
let shift = 0;

function consider(
  target: number,
  moving: number,
  edge: boolean,
  tolerance: number,
): void {
  const dist = Math.abs(target - moving);
  if (dist > tolerance) return;
  if (dist < best || (dist === best && edge && !bestEdge)) {
    best = dist;
    bestEdge = edge;
    shift = target - moving;
  }
}

/** Correction moving [lo, hi] onto the nearest target line on one axis within tolerance; 0 when none. */
function snapAxis(
  lo: number,
  hi: number,
  targets: Box[],
  isX: boolean,
  tolerance: number,
): number {
  const mid = (lo + hi) / 2;
  best = Infinity;
  bestEdge = false;
  shift = 0;
  for (const t of targets) {
    const tlo = isX ? t.minX : t.minY;
    const thi = isX ? t.maxX : t.maxY;
    const tmid = (tlo + thi) / 2;
    consider(tlo, lo, true, tolerance);
    consider(thi, lo, true, tolerance);
    consider(tlo, hi, true, tolerance);
    consider(thi, hi, true, tolerance);
    consider(tmid, mid, false, tolerance);
    consider(tmid, lo, false, tolerance);
    consider(tmid, hi, false, tolerance);
    consider(tlo, mid, false, tolerance);
    consider(thi, mid, false, tolerance);
  }
  return shift;
}

function near(v: number, lo: number, mid: number, hi: number): boolean {
  return (
    Math.abs(v - lo) <= COINCIDE ||
    Math.abs(v - mid) <= COINCIDE ||
    Math.abs(v - hi) <= COINCIDE
  );
}

/** Adjusts a move of `box` by (dx, dy) so its edges/centre land on target edges/centres within `tolerance` px. */
export function snapMove(
  box: Box,
  dx: number,
  dy: number,
  targets: Box[],
  tolerance = 5,
): { dx: number; dy: number; guides: SnapGuide[] } {
  const guides: SnapGuide[] = [];
  if (targets.length === 0) return { dx, dy, guides };
  const sx = snapAxis(box.minX + dx, box.maxX + dx, targets, true, tolerance);
  const sy = snapAxis(box.minY + dy, box.maxY + dy, targets, false, tolerance);
  const ndx = dx + sx;
  const ndy = dy + sy;
  const x0 = box.minX + ndx;
  const x1 = box.maxX + ndx;
  const y0 = box.minY + ndy;
  const y1 = box.maxY + ndy;
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  for (const t of targets) {
    const fromY = Math.min(y0, t.minY);
    const toY = Math.max(y1, t.maxY);
    const fromX = Math.min(x0, t.minX);
    const toX = Math.max(x1, t.maxX);
    const tmx = (t.minX + t.maxX) / 2;
    const tmy = (t.minY + t.maxY) / 2;
    if (near(t.minX, x0, xm, x1))
      guides.push({ axis: "x", at: t.minX, from: fromY, to: toY });
    if (near(tmx, x0, xm, x1))
      guides.push({ axis: "x", at: tmx, from: fromY, to: toY });
    if (near(t.maxX, x0, xm, x1))
      guides.push({ axis: "x", at: t.maxX, from: fromY, to: toY });
    if (near(t.minY, y0, ym, y1))
      guides.push({ axis: "y", at: t.minY, from: fromX, to: toX });
    if (near(tmy, y0, ym, y1))
      guides.push({ axis: "y", at: tmy, from: fromX, to: toX });
    if (near(t.maxY, y0, ym, y1))
      guides.push({ axis: "y", at: t.maxY, from: fromX, to: toX });
  }
  return { dx: ndx, dy: ndy, guides };
}
