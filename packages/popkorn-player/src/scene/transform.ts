import type { Matrix3x3 } from "./matrix.js";
import {
  IDENTITY_MATRIX,
  multiplyMatrices,
  rotationMatrix,
  translationMatrix,
} from "./matrix.js";
import { samplePathAt } from "./path-parser.js";
import { getShapeBounds } from "./shape-bounds.js";
import type { SceneNode, TransformOriginValue } from "./types.js";

function resolveOriginValue(
  v: TransformOriginValue,
  offset: number,
  dimension: number,
): number {
  // Percentages are relative to the shape's bounding box; pixels are absolute in local space.
  return v.unit === "%" ? offset + (v.value / 100) * dimension : v.value;
}

export function resolveTransformOrigin(node: SceneNode): {
  x: number;
  y: number;
} {
  const origin = node.transform.transformOrigin;
  const bounds = getShapeBounds(node);
  return {
    x: resolveOriginValue(origin.x, bounds.x, bounds.width),
    y: resolveOriginValue(origin.y, bounds.y, bounds.height),
  };
}

// CSS order: offset (path point, rotate) outermost, then translate -> origin(rotate/scale/skew).
// NOTE: `translate:` shares the `transform:` channel, so it sits inside the offset; split it to fix.
export function computeLocalMatrix(node: SceneNode): Matrix3x3 {
  const t = node.transform;
  // rotate · scale · skew
  let a = t.scaleX;
  let b = 0;
  let c = 0;
  let d = t.scaleY;
  if (t.skewX !== 0 || t.skewY !== 0) {
    b = a * Math.tan((t.skewX * Math.PI) / 180);
    c = d * Math.tan((t.skewY * Math.PI) / 180);
  }
  if (t.rotate !== 0) {
    const angle = (t.rotate * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const a0 = a;
    const b0 = b;
    a = cos * a0 - sin * c;
    b = cos * b0 - sin * d;
    c = sin * a0 + cos * c;
    d = sin * b0 + cos * d;
  }
  let x = t.translateX;
  let y = t.translateY;
  // The origin moves nothing under a pure translation.
  if (a !== 1 || b !== 0 || c !== 0 || d !== 1) {
    const { x: ox, y: oy } = resolveTransformOrigin(node);
    x += ox - (a * ox + b * oy);
    y += oy - (c * ox + d * oy);
  }
  let matrix: Matrix3x3 = [a, b, x, c, d, y, 0, 0, 1];

  // With a path, offset-distance 0 still places the node at the path start, per CSS.
  if (node.offsetPath) {
    const s = samplePathAt(node.offsetPath, node.offsetDistance);
    let offset = translationMatrix(s.x, s.y);
    const rot = node.offsetRotate.auto
      ? s.angle + (node.offsetRotate.angle * Math.PI) / 180
      : (node.offsetRotate.angle * Math.PI) / 180;
    if (rot !== 0) offset = multiplyMatrices(offset, rotationMatrix(rot));
    matrix = multiplyMatrices(offset, matrix);
  }

  if (node.previewTransform) premultiplyAffine(node.previewTransform, matrix);
  return matrix;
}

// m = p × m in place for affine matrices (bottom rows 0 0 1); `m` is always this call's own fresh array.
function premultiplyAffine(p: Matrix3x3, m: Matrix3x3): void {
  const m0 = m[0];
  const m1 = m[1];
  const m2 = m[2];
  const m3 = m[3];
  const m4 = m[4];
  const m5 = m[5];
  m[0] = p[0] * m0 + p[1] * m3;
  m[1] = p[0] * m1 + p[1] * m4;
  m[2] = p[0] * m2 + p[1] * m5 + p[2];
  m[3] = p[3] * m0 + p[4] * m3;
  m[4] = p[3] * m1 + p[4] * m4;
  m[5] = p[3] * m2 + p[4] * m5 + p[5];
}

export function computeWorldMatrix(
  node: SceneNode,
  parentWorld: Matrix3x3 = IDENTITY_MATRIX,
): Matrix3x3 {
  return multiplyMatrices(parentWorld, computeLocalMatrix(node));
}

// World matrix folded from the root, for callers without the parent's world matrix (e.g. masks).
export function computeWorldMatrixFromRoot(node: SceneNode | null): Matrix3x3 {
  if (!node) return IDENTITY_MATRIX;
  const chain: SceneNode[] = [];
  for (let n: SceneNode | null = node; n; n = n.parent) chain.push(n);
  let m = IDENTITY_MATRIX;
  for (let i = chain.length - 1; i >= 0; i--)
    m = multiplyMatrices(m, computeLocalMatrix(chain[i]));
  return m;
}
