import type { TimingFunction } from "@popkorn/player";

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
