import {
  getPropHandler,
  type PathCommand,
  type SceneNode,
} from "@popkorn/player";
import { parseNumber } from "@/components/edit/values";
import {
  type Channel,
  setTransformChannels,
  transformChannels,
} from "@/lib/source-edits";
import type { Pose } from "@/lib/timeline-edits";

const round = (n: number) => Number(n.toFixed(3));

// Argument order per command, as SVG writes them.
const PATH_ARGS = "rx ry angle largeArc sweep x1 y1 x2 y2 x y".split(" ");
const pathText = (commands: PathCommand[]): string =>
  commands
    .map((c) => {
      const v = c as unknown as Record<string, number | boolean>;
      const args = PATH_ARGS.filter((k) => k in v).map((k) => round(+v[k]));
      return c.type + args.join(" ");
    })
    .join(" ");

/** `node`'s current animated values as source text, shaped like the static value. */
// NOTE: gradients, var() and units other than px/deg are not read; sampling the keyframes in source units is the upgrade.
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
    if (property === "d") {
      const shape = node.shapeData;
      return shape.type === "path" ? `'${pathText(shape.commands)}'` : null;
    }
    const p = parseNumber(staticValue);
    const n = getPropHandler(property)?.readLive?.(node);
    return p && n !== undefined && ["", "px", "deg"].includes(p.unit)
      ? `${round(n)}${p.unit}`
      : null;
  };
