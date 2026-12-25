import {
  getStringValue,
  parse,
  someValue,
  type Value,
  type VariableDefinition,
} from "@popkorn/parser";
// The builder alone: the package entry also loads the web component, which the Worker must not.
import { buildSceneGraph } from "../../../popkorn-player/src/scene/builder";
import type { SceneNode } from "../../../popkorn-player/src/scene/types";
import { forEachNode } from "../../../popkorn-player/src/scene/walk";

const EMBEDDED = /^data:/i;

function attempt<T>(problem: string, step: () => T): T {
  try {
    return step();
  } catch (e) {
    throw new Error(`${problem}: ${e instanceof Error ? e.message : e}`);
  }
}

/** Throws an author-facing message unless the scene plays and carries its own pictures. */
export function checkScene(css: string): void {
  const ast = attempt("Scene has parse errors", () => parse(css));
  const fatal = ast.diagnostics.find((d) => d.severity === "error");
  if (fatal) throw new Error(`Scene has parse errors: ${fatal.message}`);
  const root = attempt("Scene can't be played", () =>
    buildSceneGraph(ast, () => {}),
  );
  forEachNode(root, (node) => checkImages(node, ast.variables));
}

/** Refuses any picture the node can show, at rest or in a state, that isn't a `data:` URI. */
function checkImages(node: SceneNode, variables: VariableDefinition[]): void {
  if (node.shapeData.type !== "image") return;
  const image = { ...node.shapeData };
  const probe = { ...node, shapeData: image, bindings: [...node.bindings] };
  const check = (src: string) => {
    if (src && !EMBEDDED.test(src))
      throw new Error(
        `#${node.id} loads its picture from "${src.slice(0, 80)}". Published scenes can only use pictures stored in the scene as data: URIs.`,
      );
  };

  check(image.src);
  for (const styles of [
    node.hoverStyles,
    node.activeStyles,
    ...node.stateStyles.map((s) => s.styles),
  ])
    for (const apply of styles?.discrete ?? []) {
      apply(probe);
      check(image.src);
    }

  // A var() picture resolves while playing, so check its definition and its fallback.
  const seen = new Set<string>();
  const checkValue = (value: Value): void => {
    someValue(value, (v) => {
      if (v.type !== "variable") check(getStringValue(v));
      else if (!seen.has(v.name)) {
        seen.add(v.name);
        for (const d of variables) if (d.name === v.name) checkValue(d.value);
      }
      return false;
    });
  };
  for (const b of probe.bindings)
    if (b.property === "content") checkValue(b.value);
}
