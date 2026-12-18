// New-element geometry for the creation tools: drag boxes, pen paths and the rule text they write.

import type { Box, Pt } from "@/lib/source-edits";

/** Visible on light and dark stages; new shapes would otherwise paint nothing (fill defaults to none). */
export const NEW_PAINT = "#60a5fa";
/** Side of the shape a plain click creates. */
export const CLICK_SIZE = 100;

const r2 = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
};
const px = (n: number) => `${r2(n)}px`;

/** The box a drag from `a` to `b` spans (Shift: a square on the larger side; `fromCentre`: `a` is its centre); a click (`b` null) centres a default box on `a`. */
export function dragBox(
  a: Pt,
  b: Pt | null,
  square: boolean,
  fromCentre = false,
): Box {
  if (!b)
    return {
      x: a.x - CLICK_SIZE / 2,
      y: a.y - CLICK_SIZE / 2,
      width: CLICK_SIZE,
      height: CLICK_SIZE,
    };
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * s;
    dy = Math.sign(dy || 1) * s;
  }
  if (fromCentre)
    return {
      x: a.x - Math.abs(dx),
      y: a.y - Math.abs(dy),
      width: 2 * Math.abs(dx),
      height: 2 * Math.abs(dy),
    };
  return {
    x: Math.min(a.x, a.x + dx),
    y: Math.min(a.y, a.y + dy),
    width: Math.abs(dx),
    height: Math.abs(dy),
  };
}

/** Rule text in house style (2-space indent); `addRule` re-indents it to the file. */
export function ruleText(id: string, decls: [string, string][]): string {
  return `#${id} {\n${decls.map(([p, v]) => `  ${p}: ${v};`).join("\n")}\n}`;
}

export function shapeRule(
  type: "rect" | "ellipse",
  id: string,
  b: Box,
): string {
  const geo: [string, string][] =
    type === "rect"
      ? [
          ["x", px(b.x)],
          ["y", px(b.y)],
          ["width", px(b.width)],
          ["height", px(b.height)],
        ]
      : [
          ["cx", px(b.x + b.width / 2)],
          ["cy", px(b.y + b.height / 2)],
          ["rx", px(b.width / 2)],
          ["ry", px(b.height / 2)],
        ];
  return ruleText(id, [["type", type], ...geo, ["fill", NEW_PAINT]]);
}

export const NEW_TEXT = "Text";

export function textRule(id: string, at: Pt): string {
  return ruleText(id, [
    ["type", "text"],
    ["content", `"${NEW_TEXT}"`],
    ["x", px(at.x)],
    ["y", px(at.y)],
    ["font-size", "32px"],
    ["fill", NEW_PAINT],
  ]);
}

/** A pen anchor; `out` is the dragged handle, `in` its mirror unless set apart (Alt). */
export interface PenPoint extends Pt {
  out?: Pt;
  in?: Pt;
}

const mirror = (p: PenPoint): Pt | undefined =>
  p.in ?? (p.out && { x: 2 * p.x - p.out.x, y: 2 * p.y - p.out.y });

/** `to` turned about `from` onto the nearest `step`° direction, distance kept (Shift). */
export function snapAngle(from: Pt, to: Pt, step = 15): Pt {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const r = (step * Math.PI) / 180;
  const a = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / r) * r;
  return { x: from.x + len * Math.cos(a), y: from.y + len * Math.sin(a) };
}

/** A closed path needs an area: three anchors, or two with a curve between them. */
export const canClose = (points: PenPoint[]): boolean =>
  points.length > 2 || (points.length === 2 && points.some((p) => p.out));

/** SVG `d` through the anchors: `L` between corner points, `C` where either end has a handle. */
export function penD(
  points: PenPoint[],
  closed: boolean,
  f: (p: Pt) => string = (p) => `${r2(p.x)} ${r2(p.y)}`,
): string {
  if (!points.length) return "";
  const seg = (a: PenPoint, b: PenPoint) => {
    const c1 = a.out;
    const c2 = mirror(b);
    return c1 || c2 ? ` C${f(c1 ?? a)} ${f(c2 ?? b)} ${f(b)}` : ` L${f(b)}`;
  };
  let d = `M${f(points[0])}`;
  for (let i = 1; i < points.length; i++) d += seg(points[i - 1], points[i]);
  if (closed && canClose(points))
    d += `${seg(points[points.length - 1], points[0])} Z`;
  return d;
}

/** A pen path rule: `d` centred on the anchors' bounds, placed by a static translate. */
export function penRule(
  id: string,
  points: PenPoint[],
  closed: boolean,
): string {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const c = {
    x: r2((Math.min(...xs) + Math.max(...xs)) / 2),
    y: r2((Math.min(...ys) + Math.max(...ys)) / 2),
  };
  const shift = (p: Pt): Pt => ({ x: p.x - c.x, y: p.y - c.y });
  const local = points.map((p) => ({
    ...shift(p),
    out: p.out && shift(p.out),
    in: p.in && shift(p.in),
  }));
  const paint: [string, string][] = closed
    ? [["fill", NEW_PAINT]]
    : [
        ["stroke", NEW_PAINT],
        ["stroke-width", "2px"],
      ];
  return ruleText(id, [
    ["type", "path"],
    ["d", `'${penD(local, closed)}'`],
    ["transform", `translate(${px(c.x)}, ${px(c.y)})`],
    ...paint,
  ]);
}

/** Outline points of a box (or the ellipse in it), for a ghost polygon. */
export function boxOutline(b: Box, ellipse: boolean): Pt[] {
  if (!ellipse)
    return [
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y },
      { x: b.x + b.width, y: b.y + b.height },
      { x: b.x, y: b.y + b.height },
    ];
  return Array.from({ length: 48 }, (_, i) => {
    const t = (i / 48) * 2 * Math.PI;
    return {
      x: b.x + (b.width / 2) * (1 + Math.cos(t)),
      y: b.y + (b.height / 2) * (1 + Math.sin(t)),
    };
  });
}
