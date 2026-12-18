import { getPropHandler, type SceneNode } from "@popkorn/player";
import { parseNumber } from "@/components/edit/values";
import {
  type Channel,
  setTransformChannels,
  transformChannels,
} from "@/lib/source-edits";
import type { Pose } from "@/lib/timeline-edits";

const round = (n: number) => Number(n.toFixed(3));

/** `node`'s current animated values as source text, shaped like the static value. */
// NOTE: gradients, paths, var() and units other than px/deg are not read; sampling the keyframes in source units is the upgrade.
export const livePose =
  (node: SceneNode): Pose =>
  (property, staticValue) => {
    if (property === "transform") {
      const s = transformChannels(staticValue);
      if (!s) return null;
      const t = node.transform;
      const now: Record<Channel, number> = {
        tx: t.translateX,
        ty: t.translateY,
        rotate: t.rotate,
        sx: t.scaleX,
        sy: t.scaleY,
      };
      const set: Partial<Record<Channel, number>> = {};
      for (const ch of Object.keys(now) as Channel[])
        if (Math.abs(now[ch] - s[ch]) > 1e-4) set[ch] = round(now[ch]);
      return setTransformChannels(staticValue, set);
    }
    if (property === "fill" || property === "stroke") {
      const gradient =
        property === "fill" ? node.fillGradient : node.strokeGradient;
      const color = property === "fill" ? node.fill : node.stroke;
      return !gradient && color && !/var\(|gradient/.test(staticValue)
        ? color
        : null;
    }
    const p = parseNumber(staticValue);
    const n = getPropHandler(property)?.readLive?.(node);
    return p && n !== undefined && ["", "px", "deg"].includes(p.unit)
      ? `${round(n)}${p.unit}`
      : null;
  };
