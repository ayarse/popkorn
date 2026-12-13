// Gradient paint values as the inspector edits them: parse, edit and format, keeping source text.

import {
  formatColor,
  parseColor,
  type Rgba,
  withAlpha,
} from "@/components/edit/color";
import { parseNumber } from "@/components/edit/values";

export type GradientKind = "linear" | "radial" | "conic";
export const GRADIENT_KINDS: GradientKind[] = ["linear", "radial", "conic"];

/** One stop as written: a colour (literal or `var()`) and an optional position token. */
export interface Stop {
  color: string;
  pos: string | null;
}

export interface Gradient {
  kind: GradientKind;
  /** The tokens before the first stop (angle, `from`, `at`, `circle`, `in <space>`). */
  prelude: string[];
  stops: Stop[];
  /** The source text, kept while nothing was edited. */
  raw?: string;
}

/** A numeric prelude token the editor exposes, by index into `prelude`. */
export interface GradientParam {
  label: string;
  name: string;
  index: number;
}

const ANGLE_UNITS = ["deg", "rad", "grad", "turn"];
const fmt = (n: number) => String(Number(n.toFixed(2)));
const clampPct = (n: number) => Math.min(100, Math.max(0, n));

export function toDeg(n: number, unit: string): number {
  if (unit === "rad") return (n * 180) / Math.PI;
  if (unit === "grad") return n * 0.9;
  if (unit === "turn") return n * 360;
  return n;
}
/** `deg` in `unit`; finer rounding for the coarse units so a 1° step still changes the text. */
function fromDeg(deg: number, unit: string): string {
  const u = unit || "deg";
  const n =
    u === "rad"
      ? (deg * Math.PI) / 180
      : u === "grad"
        ? deg / 0.9
        : u === "turn"
          ? deg / 360
          : deg;
  return `${u === "deg" ? fmt(n) : String(Number(n.toFixed(5)))}${u}`;
}

const angleOf = (t: string | undefined) => {
  const p = t === undefined ? null : parseNumber(t);
  return p && ANGLE_UNITS.includes(p.unit) ? p : null;
};
const isNum = (t: string | undefined) =>
  t !== undefined && parseNumber(t) !== null;

/** A stop colour the player reads; it drops `var()` stops inside a gradient, so those fall back to text. */
export const isStopColor = (t: string) => parseColor(t) !== null;

/** Splits at depth-0 occurrences of `sep` (`,` or whitespace); null on unbalanced parens. */
function splitTop(s: string, sep: RegExp): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) return null;
    if (depth === 0 && sep.test(ch)) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (depth !== 0) return null;
  out.push(cur);
  return out;
}
const words = (s: string) => (splitTop(s, /\s/) ?? []).filter((w) => w !== "");

/**
 * Mirrors the player's `parseGradient` prelude walk; null when a token would be ignored by it
 * (`to right`, `ellipse`, `closest-side`), so the editor never shows a value the canvas doesn't use.
 */
export function scanPrelude(
  kind: GradientKind,
  t: string[],
): { angle: number | null; params: GradientParam[] } | null {
  let i = 0;
  let angle: number | null = null;
  const params: GradientParam[] = [];
  const point = (label: string, name: string, at: number) =>
    params.push(
      { label: `${label}X`, name: `${name} x`, index: at },
      { label: `${label}Y`, name: `${name} y`, index: at + 1 },
    );
  const interp = () => {
    if (t[i] !== "in" || t[i + 1] === undefined || isNum(t[i + 1])) return;
    const space = t[i + 1];
    i += 2;
    if (space !== "oklab" && t[i + 1] === "hue") i += 2;
  };
  interp();
  if (kind === "linear" && i === 0 && angleOf(t[0])) {
    angle = 0;
    i = 1;
  }
  interp();
  for (;;) {
    const kw = t[i];
    if (kind === "conic") {
      if (kw === "from" && isNum(t[i + 1])) {
        angle = i + 1;
        i += 2;
      } else if (kw === "at" && isNum(t[i + 1]) && isNum(t[i + 2])) {
        point("", "centre", i + 1);
        i += 3;
      } else break;
      continue;
    }
    if (kw === "circle" && isNum(t[i + 1])) {
      if (kind === "radial")
        params.push({ label: "R", name: "radius", index: i + 1 });
      i += 2;
    } else if (
      (kw === "at" || kw === "to" || kw === "from") &&
      isNum(t[i + 1]) &&
      isNum(t[i + 2])
    ) {
      if (kind === "radial" && kw === "at") point("", "centre", i + 1);
      if (kind === "radial" && kw === "from") point("F", "focal", i + 1);
      if (kind === "linear" && kw === "from") point("A", "start", i + 1);
      if (kind === "linear" && kw === "to") point("B", "end", i + 1);
      i += 3;
    } else break;
  }
  return i === t.length ? { angle, params } : null;
}

/** A stop position as a percentage; conic also takes angles. Null when the player ignores it. */
function stopPct(kind: GradientKind, pos: string): number | null {
  const p = parseNumber(pos);
  if (!p) return null;
  if (p.unit === "%") return p.n;
  if (kind === "conic" && ANGLE_UNITS.includes(p.unit))
    return toDeg(p.n, p.unit) / 3.6;
  return null;
}

const FN = /^(linear|radial|conic)-gradient\(([\s\S]*)\)$/i;

/**
 * The editable model of a gradient value, or null for anything the editor can't round-trip
 * (`repeating-*`, `calc()`, colour hints, two positions per stop, layered or unknown syntax).
 */
export function parseGradient(value: string): Gradient | null {
  const v = value.trim();
  const m = FN.exec(v);
  if (!m || /calc\(|gradient\([\s\S]*gradient\(/i.test(v)) return null;
  const args = splitTop(m[2], /,/)?.map((a) => a.trim());
  if (!args || args.some((a) => a === "")) return null;
  const kind = m[1].toLowerCase() as GradientKind;
  const first = words(args[0]);
  const prelude = isStopColor(first[0]) ? [] : first;
  if (prelude.length) args.shift();
  if (!scanPrelude(kind, prelude)) return null;
  const stops: Stop[] = [];
  for (const a of args) {
    const w = words(a);
    if (w.length > 2 || !isStopColor(w[0])) return null;
    if (w[1] !== undefined && stopPct(kind, w[1]) === null) return null;
    stops.push({ color: w[0], pos: w[1] ?? null });
  }
  return stops.length >= 2 ? { kind, prelude, stops, raw: v } : null;
}

export function formatGradient(g: Gradient): string {
  if (g.raw !== undefined) return g.raw;
  const parts = g.stops.map((s) => (s.pos ? `${s.color} ${s.pos}` : s.color));
  if (g.prelude.length) parts.unshift(g.prelude.join(" "));
  return `${g.kind}-gradient(${parts.join(", ")})`;
}

const edited = (g: Gradient, patch: Partial<Gradient>): Gradient => ({
  kind: g.kind,
  prelude: g.prelude,
  stops: g.stops,
  ...patch,
});

/** Each stop's position in percent; an omitted one sits at k/(n-1) by index, as the player places it. */
export function stopPositions(g: Gradient): number[] {
  const n = g.stops.length;
  return g.stops.map((s, k) =>
    s.pos !== null ? (stopPct(g.kind, s.pos) ?? 0) : (k / (n - 1)) * 100,
  );
}

/** Every omitted position written out, so a change in stop count or order keeps the others in place. */
function explicit(g: Gradient): Stop[] {
  const pcts = stopPositions(g);
  return g.stops.map((s, k) => ({
    ...s,
    pos: s.pos ?? `${fmt(pcts[k])}%`,
  }));
}

/** `pct` in the unit the stop already uses (conic angles stay angles). */
function posText(kind: GradientKind, prev: string | null, pct: number) {
  const unit = prev === null ? "" : (parseNumber(prev)?.unit ?? "");
  return kind === "conic" && ANGLE_UNITS.includes(unit)
    ? fromDeg(pct * 3.6, unit)
    : `${fmt(pct)}%`;
}

export const setStopColor = (g: Gradient, i: number, color: string) =>
  edited(g, {
    stops: g.stops.map((s, k) => (k === i ? { ...s, color } : s)),
  });

/** Moves stop `i` without re-sorting (a drag in progress keeps the list order). */
export const setStopPos = (g: Gradient, i: number, pct: number) =>
  edited(g, {
    stops: g.stops.map((s, k) =>
      k === i ? { ...s, pos: posText(g.kind, s.pos, clampPct(pct)) } : s,
    ),
  });

/** Stops in position order; `index` follows the stop that was at `i`. Unchanged when already sorted. */
export function sortStops(
  g: Gradient,
  i: number,
): { g: Gradient; index: number } {
  const pcts = stopPositions(g);
  const order = pcts.map((_, k) => k).sort((a, b) => pcts[a] - pcts[b]);
  if (order.every((k, j) => k === j)) return { g, index: i };
  const stops = explicit(g);
  return {
    g: edited(g, { stops: order.map((k) => stops[k]) }),
    index: order.indexOf(i),
  };
}

const lerp = (a: Rgba, b: Rgba, t: number): Rgba => ({
  r: Math.round(a.r + (b.r - a.r) * t),
  g: Math.round(a.g + (b.g - a.g) * t),
  b: Math.round(a.b + (b.b - a.b) * t),
  a: Math.round((a.a + (b.a - a.a) * t) * 100) / 100,
});

/** A stop at `pct` coloured as the gradient is there. */
export function addStop(
  g: Gradient,
  pct: number,
): { g: Gradient; index: number } {
  const p = clampPct(pct);
  const sorted = sortStops(g, 0).g;
  const stops = explicit(sorted);
  const pcts = stopPositions(sorted);
  const index = pcts.filter((x) => x <= p).length;
  const [l, r] = [Math.max(0, index - 1), Math.min(stops.length - 1, index)];
  const a = parseColor(stops[l].color) as Rgba;
  const b = parseColor(stops[r].color) as Rgba;
  const span = pcts[r] - pcts[l];
  const t = span > 0 ? (p - pcts[l]) / span : 0;
  const color = formatColor(lerp(a, b, t), stops[l].color);
  stops.splice(index, 0, { color, pos: `${fmt(p)}%` });
  return { g: edited(g, { stops }), index };
}

/** Null when it would leave fewer than two stops. */
export function removeStop(g: Gradient, i: number): Gradient | null {
  if (g.stops.length <= 2) return null;
  const stops = explicit(g);
  stops.splice(i, 1);
  return edited(g, { stops });
}

/** Mirrors the stops end to end. */
export function flipStops(g: Gradient): Gradient {
  const pcts = stopPositions(g);
  return edited(g, {
    stops: g.stops
      .map((s, k) => ({
        ...s,
        pos: s.pos === null ? null : posText(g.kind, s.pos, 100 - pcts[k]),
      }))
      .reverse(),
  });
}

/** The linear angle or conic `from`, in degrees (player defaults: linear 180, conic 0). */
export function gradientAngle(g: Gradient): number {
  const idx = scanPrelude(g.kind, g.prelude)?.angle ?? null;
  const p = idx === null ? null : parseNumber(g.prelude[idx]);
  if (p) return toDeg(p.n, p.unit);
  return g.kind === "linear" ? 180 : 0;
}

/** Writes the angle in the unit already used; a missing one goes where the player reads it. */
export function setGradientAngle(g: Gradient, deg: number): Gradient {
  const idx = scanPrelude(g.kind, g.prelude)?.angle ?? null;
  const prelude = [...g.prelude];
  if (idx !== null)
    prelude[idx] = fromDeg(deg, parseNumber(prelude[idx])?.unit ?? "deg");
  else if (g.kind === "linear") prelude.unshift(fromDeg(deg, "deg"));
  else if (g.kind === "conic") {
    const at = interpRange(prelude);
    prelude.splice(at ? at[1] : 0, 0, "from", fromDeg(deg, "deg"));
  }
  return edited(g, { prelude });
}

export const gradientParams = (g: Gradient) =>
  scanPrelude(g.kind, g.prelude)?.params ?? [];

export const setPreludeToken = (g: Gradient, index: number, text: string) =>
  edited(g, { prelude: g.prelude.map((t, k) => (k === index ? text : t)) });

/** `[start, end)` of the leading `in <space> [<method> hue]` run, if any. */
function interpRange(t: string[]): [number, number] | null {
  const k = t.indexOf("in");
  if (k < 0 || t[k + 1] === undefined) return null;
  return [k, t[k + 3] === "hue" ? k + 4 : k + 2];
}

/** Another kind with the same stops; the old kind's geometry is dropped, interpolation kept. */
export function switchKind(g: Gradient, kind: GradientKind): Gradient {
  if (kind === g.kind) return g;
  const r = interpRange(g.prelude);
  const interp = r ? g.prelude.slice(r[0], r[1]) : [];
  const pcts = stopPositions(g);
  return {
    kind,
    prelude: kind === "linear" ? ["90deg", ...interp] : interp,
    stops: g.stops.map((s, k) => ({
      ...s,
      pos:
        s.pos === null || kind === "conic" || parseNumber(s.pos)?.unit === "%"
          ? s.pos
          : `${fmt(pcts[k])}%`,
    })),
  };
}

/** A two-stop gradient from a solid colour: the colour fading out, as Figma starts one. */
export function fromSolid(color: string, kind: GradientKind): Gradient {
  const c = parseColor(color) ? color : "#000000";
  return switchKind(
    {
      kind: "linear",
      prelude: ["90deg"],
      stops: [
        { color: c, pos: "0%" },
        { color: withAlpha(c, 0) ?? c, pos: "100%" },
      ],
    },
    kind,
  );
}

const KIND_LABEL: Record<GradientKind, string> = {
  linear: "Linear",
  radial: "Radial",
  conic: "Conic",
};
export const kindLabel = (k: GradientKind) => KIND_LABEL[k];
export const gradientSummary = (g: Gradient) =>
  `${KIND_LABEL[g.kind]} · ${g.stops.length} stops`;

function stopsCss(g: Gradient) {
  const pcts = stopPositions(g);
  return g.stops.map((s, k) => `${s.color} ${fmt(pcts[k])}%`).join(", ");
}

/**
 * A browser-drawable preview (the source may use player-only syntax like unitless `at x y`).
 * NOTE: explicit linear `from`/`to` and radial geometry preview as the bbox defaults.
 */
export function previewCss(g: Gradient): string {
  const stops = stopsCss(g);
  if (g.kind === "linear")
    return `linear-gradient(${fmt(gradientAngle(g))}deg, ${stops})`;
  if (g.kind === "conic")
    return `conic-gradient(from ${fmt(gradientAngle(g))}deg, ${stops})`;
  return `radial-gradient(${stops})`;
}

/** The stops left to right, for the editor bar. */
export const barCss = (g: Gradient) => `linear-gradient(90deg, ${stopsCss(g)})`;
