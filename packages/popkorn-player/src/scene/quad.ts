// Selection geometry for editors: exact local boxes and their transformed corners, no paint padding.

import { type Box, transformBox, union } from "./bounds.js";
import { invertMatrix, type Matrix3x3, transformPoint } from "./matrix.js";
import { flattenToSubpaths } from "./path-parser.js";
import { polystarCommands } from "./polystar.js";
import { getShapeBounds } from "./shape-bounds.js";
import { computeLocalMatrix, computeWorldMatrixFromRoot } from "./transform.js";
import type { SceneNode } from "./types.js";
import { someNode } from "./walk.js";

type Pt = { x: number; y: number };

/** Top-left, top-right, bottom-right, bottom-left of a local box after transform. */
export type Quad = [Pt, Pt, Pt, Pt];

/** First node with `id` in document preorder; ids repeat across class rules and same-named nested ids. */
export function findNodeById(root: SceneNode, id: string): SceneNode | null {
  let found: SceneNode | null = null;
  someNode(root, (n) => {
    if (n.id !== id) return false;
    found = n;
    return true;
  });
  return found;
}

/** Child-index path from the root ("@", "@0", "@0.2"); unique, but only valid for this built structure. */
export function nodeKey(node: SceneNode): string {
  const idx: number[] = [];
  for (let n = node; n.parent; n = n.parent)
    idx.push(n.parent.children.indexOf(n));
  return `@${idx.reverse().join(".")}`;
}

/** The single lookup for editor refs: a "@…" key, else an id (first match in document order). */
export function resolveNodeRef(root: SceneNode, ref: string): SceneNode | null {
  if (!ref.startsWith("@")) return findNodeById(root, ref);
  let n: SceneNode | undefined = root;
  if (ref.length > 1)
    for (const part of ref.slice(1).split(".")) {
      if (!/^\d+$/.test(part)) return null;
      n = n.children[Number(part)];
      if (!n) return null;
    }
  return n;
}

// Same gating as the render walk, applied to the node and every ancestor.
function isRendered(node: SceneNode): boolean {
  for (let n: SceneNode | null = node; n; n = n.parent)
    if (n.hidden || n.displayNone || n.isMaskSource) return false;
  return true;
}

function pointsBox(polys: Pt[][]): Box | null {
  let box: Box | null = null;
  for (const poly of polys)
    for (const p of poly)
      box = union(box, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
  return box;
}

// Geometry only: no stroke, filter bleed or antialias slop.
function ownBox(node: SceneNode): Box | null {
  const sd = node.shapeData;
  if (sd.type === "path") return pointsBox(flattenToSubpaths(sd.commands));
  if (sd.type === "star" || sd.type === "polygon")
    return pointsBox(flattenToSubpaths(polystarCommands(node)));
  const b = getShapeBounds(node);
  if (b.width === 0 && b.height === 0) return null;
  return { minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height };
}

/** A shape's own geometry box; a group's union of rendered descendants, in the node's local space. */
export function localBox(node: SceneNode): Box | null {
  if (node.shapeData.type !== "group") return ownBox(node);
  let box: Box | null = null;
  for (const child of node.children) {
    if (child.hidden || child.displayNone || child.isMaskSource) continue;
    const b = localBox(child);
    if (b) box = union(box, transformBox(b, computeLocalMatrix(child)));
  }
  return box;
}

/** Scene-space corners of the node's local box; null when not rendered or boxless. */
export function nodeQuad(node: SceneNode): Quad | null {
  if (!isRendered(node)) return null;
  const b = localBox(node);
  if (!b) return null;
  const m = computeWorldMatrixFromRoot(node);
  return [
    transformPoint(m, b.minX, b.minY),
    transformPoint(m, b.maxX, b.minY),
    transformPoint(m, b.maxX, b.maxY),
    transformPoint(m, b.minX, b.maxY),
  ];
}

/** Scene point → the node's parent space, where its own translate is expressed. */
// NOTE: with offset-path the translate sits inside the offset frame, so drags there are off by that rotation.
export function sceneToNodeParent(node: SceneNode, p: Pt): Pt {
  const m: Matrix3x3 = computeWorldMatrixFromRoot(node.parent);
  return transformPoint(invertMatrix(m), p.x, p.y);
}
