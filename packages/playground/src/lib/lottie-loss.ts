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
  "conic gradient not exported": "Conic gradients",
  "repeating gradient exported unrepeated":
    "Repeating gradients (drawn once instead)",
  "gradient changing stop count or type keeps its first form":
    "Gradients that change type or number of colours (keep their first look)",
  "clip-path with several contours exported as their union":
    "Clip shapes with holes or overlaps (filled in)",
  "animated z-index uses its first-frame order":
    "Layers that swap order (keep their starting order)",
  "nested mix-blend-mode keeps the outermost": "Blend modes inside blend modes",
  "nested mask keeps only its outermost matte": "Masks inside masks",
  "multi-layer mask outside Lottie's mask list keeps only its top layer":
    "Masks made of several layers (keep the top one)",
  "clip-path/mask/filter/blend inside a mask source ignored":
    "Effects inside a mask",
  "clip-path/mask under a blur exported with a sharp edge":
    "Soft edges on blurred, clipped shapes",
  "elliptical rect corners exported with the smaller radius":
    "Oval rounded corners (become circular)",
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
