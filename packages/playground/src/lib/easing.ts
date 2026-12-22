import { parse } from "@popkorn/parser";
import { buildSceneGraph, type TimingFunction } from "@popkorn/player";

/** Cubic-bezier control points `[x1, y1, x2, y2]`. */
export type BezierPoints = [number, number, number, number];

export type ParsedEasing =
  | { kind: "bezier"; points: BezierPoints }
  | { kind: "keyword"; keyword: string; points: BezierPoints | null }
  | { kind: "raw" };

// NOTE: mirrors the player's private NAMED_BEZIER; import it once @popkorn/player exports it.
export const KEYWORD_POINTS: Record<string, BezierPoints> = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

const STEP_KEYWORDS = new Set(["step-start", "step-end"]);

// Same number grammar as `isEasing` in timeline-edits: plain decimals, no exponent.
const NUM = "(-?\\d*\\.?\\d+)";
const BEZIER_RE = new RegExp(
  `^cubic-bezier\\(\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}\\s*\\)$`,
);
const STEPS_RE =
  /^steps\(\s*(\d+)\s*(?:,\s*(jump-start|jump-end|jump-none|jump-both|start|end)\s*)?\)$/;

/** Classify a source timing function; anything not one cubic bezier or keyword is `raw`. */
export function parseEasing(value: string): ParsedEasing {
  const t = value.trim();
  if (t in KEYWORD_POINTS)
    return { kind: "keyword", keyword: t, points: KEYWORD_POINTS[t] };
  if (STEP_KEYWORDS.has(t))
    return { kind: "keyword", keyword: t, points: null };
  const m = BEZIER_RE.exec(t);
  if (!m) return { kind: "raw" };
  const p = m.slice(1, 5).map(Number) as BezierPoints;
  if (p[0] < 0 || p[0] > 1 || p[2] < 0 || p[2] > 1) return { kind: "raw" };
  return { kind: "bezier", points: p };
}

/** The value's bezier points, or null when it is not one cubic bezier. */
export function easingPoints(value: string): BezierPoints | null {
  const p = parseEasing(value);
  return p.kind === "raw" ? null : p.points;
}

/** Number as written in CSS: at most 3 decimals, never `-0` or an exponent. */
export function fmtEasingNumber(n: number): string {
  return String(Number(n.toFixed(3)) + 0);
}

export function formatBezier(p: BezierPoints): string {
  return `cubic-bezier(${p.map(fmtEasingNumber).join(", ")})`;
}

/** Player timing function for plotting non-bezier values; null when unparsed. */
export function toTimingFunction(value: string): TimingFunction | null {
  const t = value.trim();
  const parsed = parseEasing(t);
  if (parsed.kind === "keyword") return t as TimingFunction;
  if (parsed.kind === "bezier") {
    const [x1, y1, x2, y2] = parsed.points;
    return { type: "cubic-bezier", x1, y1, x2, y2 };
  }
  if (/^linear\([^;{}]+\)$/.test(t)) return linearPoints(t);
  const s = STEPS_RE.exec(t);
  if (!s) return null;
  const pos =
    s[2] === "start" ? "jump-start" : s[2] === "end" ? "jump-end" : s[2];
  return {
    type: "steps",
    count: Math.max(1, Number(s[1])),
    position: (pos ?? "jump-end") as Extract<
      TimingFunction,
      { type: "steps" }
    >["position"],
  };
}

/** `linear()` as the player reads it (missing inputs filled in). */
function linearPoints(value: string): TimingFunction | null {
  try {
    const scene = parse(
      `#e { animation: k 1s; animation-timing-function: ${value}; } @keyframes k { 100% { opacity: 0; } }`,
    );
    const tf = buildSceneGraph(scene).children[0].animations[0].timingFunction;
    return typeof tf === "object" && tf.type === "linear" ? tf : null;
  } catch {
    return null;
  }
}

/** `fn` as `linear()` through the given inputs. */
const sampled = (fn: (t: number) => number, inputs: number[]): string =>
  formatTimingFunction({
    type: "linear",
    points: inputs.map((input) => ({ input, output: fn(input) })),
  });

/** `count` even steps from `a` up to, not including, `b`. */
const steps = (a: number, b: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => a + ((b - a) * i) / count);

// Penner's bounce: parabolas landing at these inputs.
const LANDINGS = [1 / 2.75, 2 / 2.75, 2.5 / 2.75];
function bounceOut(t: number): number {
  const i = LANDINGS.filter((l) => t >= l).length;
  const [top, height] = [
    [0, 0],
    [1.5 / 2.75, 0.75],
    [2.25 / 2.75, 0.9375],
    [2.625 / 2.75, 0.984375],
  ][i];
  return 7.5625 * (t - top) ** 2 + height;
}
const elasticOut = (t: number): number =>
  t <= 0 || t >= 1
    ? t
    : 2 ** (-10 * t) * Math.sin(((t * 10 - 0.75) * 2 * Math.PI) / 3) + 1;

const BOUNCE_INPUTS = [
  ...steps(0, LANDINGS[0], 6),
  ...steps(LANDINGS[0], LANDINGS[1], 6),
  ...steps(LANDINGS[1], LANDINGS[2], 4),
  ...steps(LANDINGS[2], 1, 2),
  1,
];
const ELASTIC_INPUTS = [...steps(0, 0.6, 24), ...steps(0.6, 1, 6), 1];

export interface EasingPreset {
  label: string;
  value: string;
}

/** Editor presets; keywords emit as keywords, named curves as their cubic-bezier. */
export const EASING_PRESETS: EasingPreset[] = [
  { label: "Linear", value: "linear" },
  { label: "Ease", value: "ease" },
  { label: "Ease in", value: "ease-in" },
  { label: "Ease out", value: "ease-out" },
  { label: "Ease in-out", value: "ease-in-out" },
  { label: "Expo out", value: "cubic-bezier(0.16, 1, 0.3, 1)" },
  { label: "Back in", value: "cubic-bezier(0.36, 0, 0.66, -0.56)" },
  { label: "Back out", value: "cubic-bezier(0.34, 1.56, 0.64, 1)" },
  { label: "Back in-out", value: "cubic-bezier(0.68, -0.6, 0.32, 1.6)" },
  { label: "Bounce out", value: sampled(bounceOut, BOUNCE_INPUTS) },
  { label: "Elastic out", value: sampled(elasticOut, ELASTIC_INPUTS) },
  { label: "Hold", value: "step-end" },
  { label: "Jump", value: "step-start" },
];

/** The preset matching `value`: keywords by name, curves by rounded points. */
export function matchPreset(value: string): EasingPreset | undefined {
  const t = value.trim();
  const exact = EASING_PRESETS.find((p) => p.value === t);
  if (exact) return exact;
  const parsed = parseEasing(t);
  if (parsed.kind !== "bezier") return undefined;
  const key = formatBezier(parsed.points);
  return EASING_PRESETS.find((p) => p.value === key);
}

/** A parsed player timing function back to CSS text. */
export function formatTimingFunction(tf: TimingFunction): string {
  if (typeof tf === "string") return tf;
  if (tf.type === "cubic-bezier")
    return formatBezier([tf.x1, tf.y1, tf.x2, tf.y2]);
  if (tf.type === "steps") return `steps(${tf.count}, ${tf.position})`;
  const pts = tf.points.map(
    (p) => `${fmtEasingNumber(p.output)} ${fmtEasingNumber(p.input * 100)}%`,
  );
  return `linear(${pts.join(", ")})`;
}
