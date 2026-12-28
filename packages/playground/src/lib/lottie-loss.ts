// The converter's warning features, worded for someone exporting a scene.
const PLAIN: Record<string, string> = {
  "scene too large to check for Lottie":
    "Not checked: the scene is very large, so the export may be slow or run out of memory",
  "state machine with no timeline animation exported as its initial frame":
    "Animation driven by states (exports as a still image)",
  "interactive states not exported": "Hover, pressed and interactive states",
  "transitions not exported": "Smooth transitions between states",
  "input() bindings frozen at their initial value":
    "Reactions to the cursor or other input",
  "text not exported": "Text",
  "emoji exported as one-color shapes": "Emoji (drawn in one flat color)",
  "image not exported": "Images",
  "filter/box-shadow not exported": "Some shadows and filters",
  "dense particles exported with only some grains":
    "Dense particles (only 1,000 grains of each are kept)",
  "overlapping particles don't add up to a glow":
    "Glow where particles overlap",
  "particles made from an image not exported": "Particles made from an image",
  "particles with emit-from need a browser to export":
    "Particles made from another shape",
  "conic gradient not exported":
    "Conic gradients (that fill or stroke is left out)",
  "clip-path with several contours exported as their union":
    "Clip shapes with holes (the holes get filled in)",
  "animated z-index uses its first-frame order":
    "Layers that swap order (keep their starting order)",
  "text or image used as a mask not exported":
    "Text or images used as a mask (shown unmasked)",
  "nested mix-blend-mode keeps the outermost": "Blend modes inside blend modes",
  "nested mask keeps only its outermost matte":
    "Masks inside masks (only the outer one is kept)",
  "multi-layer mask outside Lottie's mask list keeps only its top layer":
    "Masks made of several layers (keep the top one)",
  "clip-path/mask/filter/blend inside a mask source ignored":
    "Clips, blurs and masks used inside a mask",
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
