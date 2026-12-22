// Layer operations shared by the inspector header and the canvas shortcuts.

import type { PopkornPlayer } from "@popkorn/player";
import { toast } from "sonner";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import { ancestorKeys, type Selection } from "@/components/edit/scene-keys";
import {
  deleteRule,
  duplicateRule,
  fail,
  groupRule,
  groupRules,
  type ReorderDirection,
  renameRule,
  reorderRule,
  type SourceEditResult,
  ungroupRule,
} from "@/lib/source-edits";

export type LayerAction =
  | { kind: "delete" }
  | { kind: "reorder"; direction: ReorderDirection }
  | { kind: "group" }
  | { kind: "ungroup" }
  | { kind: "rename"; id: string };

export interface LayerContext {
  source: string;
  player: PopkornPlayer | null;
  onEdit: OnEdit;
  onSelect: (selection: Selection | null) => void;
  onSelectMany?: (list: Selection[]) => void;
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
  let freed: Selection[] = [];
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
    case "ungroup": {
      const u = ungroupRule(ctx.source, base);
      r = u;
      if (u.ok)
        freed = (u.children ?? []).map((c) => ({
          selector: c,
          id: c.slice(1),
          key: null,
        }));
      break;
    }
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
  if (changed && freed.length > 1 && ctx.onSelectMany) ctx.onSelectMany(freed);
  else if (changed) ctx.onSelect(freed[0] ?? next);
  return changed;
}

export type SetAction = "delete" | "group" | "duplicate";

/** Apply a layer action to every selected rule as one edit; refused rules are skipped and named in one toast. */
export function runSetAction(
  ctx: LayerContext & { onSelectMany: (list: Selection[]) => void },
  sels: Selection[],
  kind: SetAction,
): boolean {
  const keys = new Set(sels.map((s) => s.key).filter((k) => k !== null));
  // A node inside another selected node goes with it.
  const top = sels.filter(
    (s) =>
      !s.key ||
      !ancestorKeys(s.key)
        .slice(0, -1)
        .some((k) => keys.has(k)),
  );
  const bases = [
    ...new Set(top.map((s) => s.selector.replace(/:state\(.*$/, ""))),
  ].filter((b) => b !== "root");
  let r: SourceEditResult;
  let next: Selection[] = [];
  const skipped = new Map<string, string>();
  if (kind === "group") {
    const g = groupRules(ctx.source, bases);
    r = g;
    if (g.ok && g.wrapper)
      next = [{ selector: g.wrapper, id: g.wrapper.slice(1), key: null }];
  } else {
    let src = ctx.source;
    let left = bases;
    // Deleting can unblock another (a reference between two selected rules), so retry until nothing changes.
    for (let progress = true; progress && left.length; ) {
      progress = false;
      const failed: string[] = [];
      for (const b of left) {
        const d =
          kind === "delete" ? deleteRule(src, b) : duplicateRule(src, b);
        if (!d.ok) {
          skipped.set(b, d.error);
          failed.push(b);
          continue;
        }
        skipped.delete(b);
        src = d.source;
        progress = true;
        const id =
          kind === "duplicate" &&
          (d as { ids?: Map<string, string> }).ids?.get(b.slice(1));
        if (id) next.push({ selector: `#${id}`, id, key: null });
      }
      left = kind === "delete" ? failed : [];
    }
    r =
      skipped.size === bases.length
        ? fail([...skipped].map(([b, e]) => `${b}: ${e}`).join("; "))
        : { ok: true, source: src };
  }
  const changed = commitEdit(r, {
    current: ctx.source,
    what:
      kind === "group"
        ? "the selection into a group"
        : `${bases.length} layers`,
    player: ctx.player,
    onEdit: ctx.onEdit,
  });
  if (!changed) return false;
  if (skipped.size)
    toast.warning(`Skipped ${[...skipped.keys()].join(", ")}`, {
      description: [...skipped].map(([b, e]) => `${b}: ${e}`).join("; "),
    });
  ctx.onSelectMany(next);
  return true;
}
