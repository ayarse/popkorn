// The converter's warning features, worded for someone exporting a scene.
const PLAIN: Record<string, string> = {
  "state machine with no timeline animation exported as its initial frame":
    "Interactive states (only the first look is kept)",
  "interactive states not exported": "Hover, pressed and interactive states",
  "transitions not exported": "Smooth transitions between states",
  "input() bindings frozen at their initial value":
    "Motion that reacts to the cursor or other input (stays at its starting position)",
  "text not exported": "Text",
  "image not exported": "Images",
  "filter/box-shadow not exported": "Some shadows and filters",
  "conic gradient not exported":
    "Conic gradients (that fill or stroke is left out)",
  "clip-path with several contours exported as their union":
    "Clip shapes with holes or overlaps (filled in)",
  "animated z-index uses its first-frame order":
    "Layers that swap order (keep their starting order)",
  "text or image used as a mask not exported":
    "Text or images used as a mask (shown unmasked)",
  "nested mix-blend-mode keeps the outermost": "Blend modes inside blend modes",
  "nested mask keeps only its outermost matte": "Masks inside masks",
  "multi-layer mask outside Lottie's mask list keeps only its top layer":
    "Masks made of several layers (keep the top one)",
  "clip-path/mask/filter/blend inside a mask source ignored":
    "Effects inside a mask",
  "clip-path/mask under a blur exported with a sharp edge":
    "Soft edges on blurred, clipped shapes (edges turn sharp)",
  "clip-path/mask under a drop-shadow also clips the shadow":
    "Shadows on clipped shapes (the shadow is clipped too)",
};

export interface LottieLoss {
  text: string;
  /** The affected elements, as the converter lists them. */
  nodes: string;
}

/** Turns converter warnings ("feature: #a, #b +2 more") into plain wording. */
export function lottieLosses(warnings: string[]): LottieLoss[] {
  return warnings.map((w) => {
    const at = w.indexOf(": #");
    const feature = at < 0 ? w : w.slice(0, at);
    return {
      text: PLAIN[feature] ?? feature,
      nodes: at < 0 ? "" : w.slice(at + 2),
    };
  });
}
