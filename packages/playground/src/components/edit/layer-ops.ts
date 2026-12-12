// Layer operations shared by the inspector header and the canvas shortcuts.

import type { PopkornPlayer } from "@popkorn/player";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import type { Selection } from "@/components/edit/scene-keys";
import {
  deleteRule,
  groupRule,
  type ReorderDirection,
  renameRule,
  reorderRule,
  type SourceEditResult,
} from "@/lib/source-edits";

export type LayerAction =
  | { kind: "delete" }
  | { kind: "reorder"; direction: ReorderDirection }
  | { kind: "group" }
  | { kind: "rename"; id: string };

export interface LayerContext {
  source: string;
  player: PopkornPlayer | null;
  onEdit: OnEdit;
  onSelect: (selection: Selection | null) => void;
}

/** Apply a layer action to the selected rule and move the selection with it; true when the source changed. */
export function runLayerAction(
  ctx: LayerContext,
  sel: Selection,
  action: LayerAction,
): boolean {
  const base = sel.selector.replace(/:state\(.*$/, "");
  let r: SourceEditResult;
  let next: Selection | null = { ...sel, key: null };
  switch (action.kind) {
    case "delete":
      r = deleteRule(ctx.source, base);
      next = null;
      break;
    case "reorder":
      r = reorderRule(ctx.source, base, action.direction);
      break;
    case "group":
      r = groupRule(ctx.source, base);
      break;
    case "rename": {
      const id = action.id.trim().replace(/^#/, "");
      r = renameRule(ctx.source, base, id);
      next = {
        selector: `#${id}${sel.selector.slice(base.length)}`,
        id,
        key: null,
      };
      break;
    }
  }
  const changed = commitEdit(r, {
    current: ctx.source,
    what: action.kind === "reorder" ? "the order" : base,
    player: ctx.player,
    onEdit: ctx.onEdit,
  });
  if (changed) ctx.onSelect(next);
  return changed;
}
