// Edit-mode view transform (pan + zoom of the player wrapper, origin 0 0); never touches the scene.

export interface View {
  x: number;
  y: number;
  scale: number;
}

export const FIT_VIEW: View = { x: 0, y: 0, scale: 1 };
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 16;

/** Zoom by `factor` keeping the point (px, py), relative to the wrapper's untransformed origin, still. */
export function zoomAt(v: View, px: number, py: number, factor: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
  const k = scale / v.scale;
  return { x: px - (px - v.x) * k, y: py - (py - v.y) * k, scale };
}

export const viewTransform = (v: View) =>
  `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
