// Edit-mode view transform (pan + zoom of the player wrapper, origin 0 0); never touches the scene.

export interface View {
  x: number;
  y: number;
  scale: number;
}

export const FIT_VIEW: View = { x: 0, y: 0, scale: 1 };
/** Zoom bounds as true zoom (client px per scene unit): 2% to 25,600%. */
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 256;

/** `scale` clamped so the true zoom (`scale · fit`, `fit` = zoom at scale 1) stays in bounds. */
export const clampScale = (scale: number, fit = 1): number =>
  Math.min(MAX_ZOOM / fit, Math.max(MIN_ZOOM / fit, scale));

/** Zoom by `factor` keeping the point (px, py), relative to the wrapper's untransformed origin, still. */
export function zoomAt(
  v: View,
  px: number,
  py: number,
  factor: number,
  fit = 1,
): View {
  const scale = clampScale(v.scale * factor, fit);
  const k = scale / v.scale;
  return { x: px - (px - v.x) * k, y: py - (py - v.y) * k, scale };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The view that centres `rect` (as drawn under `v`) in `viewport` with `pad` px around it; all relative to the wrapper's untransformed origin. */
export function zoomToRect(
  v: View,
  viewport: Rect,
  rect: Rect,
  pad: number,
  fit = 1,
): View {
  const w = Math.max(rect.width / v.scale, 1e-6);
  const h = Math.max(rect.height / v.scale, 1e-6);
  const scale = clampScale(
    Math.min(
      Math.max(viewport.width - 2 * pad, 1) / w,
      Math.max(viewport.height - 2 * pad, 1) / h,
    ),
    fit,
  );
  const cx = (rect.x + rect.width / 2 - v.x) / v.scale;
  const cy = (rect.y + rect.height / 2 - v.y) / v.scale;
  return {
    x: viewport.x + viewport.width / 2 - cx * scale,
    y: viewport.y + viewport.height / 2 - cy * scale,
    scale,
  };
}

export const viewTransform = (v: View) =>
  `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
