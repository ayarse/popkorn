// Keyword tables for the inspector's dropdowns, mirroring what the player's scene builder accepts.

/** Allowed keywords plus the value the player uses when the property is unset. */
export interface EnumSpec {
  options: readonly string[];
  fallback: string;
}

// Mirrors of popkorn-player scene/types.ts (enums.test.ts asserts they match).
export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-lighter",
] as const;
export const STROKE_LINE_CAPS = ["butt", "round", "square"] as const;
export const STROKE_LINE_JOINS = ["miter", "round", "bevel"] as const;
export const FILL_RULES = ["nonzero", "evenodd"] as const;
export const TEXT_ANCHORS = ["start", "middle", "end"] as const;
export const TEXT_TRANSFORMS = [
  "none",
  "uppercase",
  "lowercase",
  "capitalize",
] as const;
export const FONT_STYLES = ["normal", "italic"] as const;
export const ANIMATION_DIRECTIONS = [
  "normal",
  "reverse",
  "alternate",
  "alternate-reverse",
] as const;
export const ANIMATION_FILL_MODES = [
  "none",
  "forwards",
  "backwards",
  "both",
] as const;
export const EASING_KEYWORDS = [
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
] as const;

/** Per-property dropdown spec; `fallback` is the builder's default (docs/reference.md). */
export const ENUMS: Record<string, EnumSpec> = {
  "mix-blend-mode": { options: BLEND_MODES, fallback: "normal" },
  "stroke-linecap": { options: STROKE_LINE_CAPS, fallback: "butt" },
  "stroke-linejoin": { options: STROKE_LINE_JOINS, fallback: "miter" },
  "fill-rule": { options: FILL_RULES, fallback: "nonzero" },
  // Only `stroke` changes the order; any other keyword reads as normal.
  "paint-order": { options: ["normal", "stroke"], fallback: "normal" },
  "text-anchor": { options: TEXT_ANCHORS, fallback: "start" },
  "text-align": {
    options: ["left", "center", "right", "start", "end"],
    fallback: "start",
  },
  "font-weight": {
    options: [
      "normal",
      "bold",
      "100",
      "200",
      "300",
      "400",
      "500",
      "600",
      "700",
      "800",
      "900",
    ],
    fallback: "normal",
  },
  "font-style": { options: FONT_STYLES, fallback: "normal" },
  "text-transform": { options: TEXT_TRANSFORMS, fallback: "none" },
  // `none` hides; any other keyword is visible.
  display: { options: ["block", "none"], fallback: "block" },
  overflow: { options: ["hidden", "visible"], fallback: "hidden" },
  "animation-direction": { options: ANIMATION_DIRECTIONS, fallback: "normal" },
  "animation-fill-mode": {
    options: ANIMATION_FILL_MODES,
    fallback: "forwards",
  },
  "animation-iteration-count": { options: ["1", "infinite"], fallback: "1" },
  // Presets only; any other length list stays editable as text.
  "stroke-dasharray": {
    options: ["8px 4px", "4px 4px", "2px 4px", "16px 8px"],
    fallback: "solid",
  },
};

/** Geometry fields per shape type, from docs/reference.md. */
export const GEOMETRY: Record<string, string[]> = {
  rect: ["x", "y", "width", "height", "rx"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  image: ["x", "y", "width", "height"],
  text: ["x", "y"],
  star: ["cx", "cy", "outer-radius", "inner-radius", "sides", "rotation"],
  polygon: ["cx", "cy", "outer-radius", "sides", "rotation"],
  stage: ["width", "height"],
};

export const TEXT_PROPS = [
  "content",
  "font-family",
  "font-size",
  "line-height",
  "font-weight",
  "font-style",
  "text-transform",
  "text-anchor",
  "text-align",
];
export const APPEARANCE_PROPS = [
  "opacity",
  "mix-blend-mode",
  "display",
  "z-index",
];
export const STROKE_PROPS = [
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "paint-order",
];
export const EFFECT_PROPS = ["filter", "box-shadow"];
// The timing function is edited per animation (EasingField); its longhand also stays in the catch-all.
export const ANIMATION_PROPS = [
  "animation-direction",
  "animation-fill-mode",
  "animation-iteration-count",
];
export const STAGE_PROPS = ["overflow", "duration"];

/** Every property a section renders for this element; the rest go to the catch-all. */
export function claimedProps(kind: {
  type: string;
  isText: boolean;
  isStage: boolean;
}): Set<string> {
  if (kind.isStage)
    return new Set([
      "type",
      ...GEOMETRY.stage,
      "fill",
      ...STAGE_PROPS,
      ...ANIMATION_PROPS,
    ]);
  return new Set([
    "type",
    ...(GEOMETRY[kind.type] ?? []),
    "d",
    "transform",
    "transform-origin",
    "fill",
    "fill-rule",
    ...APPEARANCE_PROPS,
    ...STROKE_PROPS,
    ...EFFECT_PROPS,
    ...ANIMATION_PROPS,
    ...(kind.isText ? TEXT_PROPS : []),
  ]);
}

/** Unclaimed declarations, once per property (the winning value), in source order of last appearance. */
export function otherDecls(
  decls: { property: string; value: string }[],
  claimed: Set<string>,
): { property: string; value: string }[] {
  const last = new Map<string, string>();
  for (const d of decls)
    if (!claimed.has(d.property)) {
      last.delete(d.property);
      last.set(d.property, d.value);
    }
  return [...last].map(([property, value]) => ({ property, value }));
}
