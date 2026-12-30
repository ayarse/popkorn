// In-canvas path point editor: anchors and bezier handles over a `type: path` node, written back to its `d`.

import type { PopkornPlayer, SceneNode } from "@popkorn/player";
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import { snapAngle } from "@/components/edit/create";
import { livePose } from "@/components/edit/live-values";
import {
  type Affine,
  affineFrom3,
  apply,
  applyLinear,
  compose,
  invert,
} from "@/components/edit/manipulate";
import {
  type Anchor,
  deletePoint,
  insertPoint,
  moveAnchor,
  moveHandle,
  nearestSegment,
  type PathModel,
  parseD,
  serializeD,
  toggleSmooth,
} from "@/components/edit/path-points";
import type { Selection } from "@/components/edit/scene-keys";
import { lastValue, nextGesture } from "@/components/edit/values";
import { isTyping } from "@/components/ui/tool-dock";
import type { Pt } from "@/lib/source-edits";
import { getDeclarations, setDeclarations } from "@/lib/source-edits";
import { declarationsAt, findAnimationFor } from "@/lib/timeline-edits";

export interface CanvasEditorProps {
  player: PopkornPlayer;
  source: string;
  selection: Selection;
  area: HTMLElement;
  /** Playhead time (ms) edits are keyed at; null when they are static. */
  keyTime?: number | null;
  /** The built node being edited. */
  node?: SceneNode | null;
  onEdit: OnEdit;
  onExit: () => void;
}

type Parsed =
  | { model: PathModel; quote: string }
  | { error: string; model?: undefined };

function readD(decls: { property: string; value: string }[] | null): Parsed {
  const v = lastValue(decls ?? [], "d")?.trim();
  const q = v?.[0];
  if (!v || (q !== "'" && q !== '"') || v[v.length - 1] !== q)
    return { error: "This path's d isn't a plain quoted string." };
  const m = parseD(v.slice(1, -1));
  if (m === "arc")
    return { error: "Can't edit arcs: this path uses A commands." };
  if (!m) return { error: "This path has no points." };
  return { model: m, quote: q };
}

type Drag = {
  id: number;
  s: number;
  i: number;
  which: "anchor" | "in" | "out";
  from: Pt;
  start: Pt;
  model0: PathModel;
};

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Half the anchor/handle hit box, in screen px. */
const HIT = 7;

export function PathEditor({
  player,
  source,
  selection,
  area,
  keyTime = null,
  node = null,
  onEdit,
  onExit,
}: CanvasEditorProps): JSX.Element {
  const { selector } = selection;
  const ref = selection.key ?? selection.id;
  // Keyed, the points start from the shape at the playhead, which earlier keyed edits made.
  const parsed = useMemo(
    () =>
      readD(
        keyTime === null
          ? getDeclarations(source, selector)
          : declarationsAt(
              source,
              selector,
              keyTime,
              node ? livePose(node) : undefined,
            ),
      ),
    [source, selector, keyTime, node],
  );
  const animated = useMemo(
    () => !!findAnimationFor(source, selector, "d"),
    [source, selector],
  );
  const flat = useMemo(
    () =>
      parsed.model?.flatMap((sub, s) => sub.points.map((_, i) => [s, i])) ?? [],
    [parsed],
  );
  const [sel, setSel] = useState<number | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<SVGGElement>(null);
  const outlineRef = useRef<SVGPathElement>(null);
  const hitRef = useRef<SVGPathElement>(null);
  const anchorEls = useRef<(HTMLButtonElement | null)[]>([]);
  const handleEls = useRef<(HTMLSpanElement | null)[]>([]);
  const lineEls = useRef<(SVGLineElement | null)[]>([]);

  const live = useRef({
    model: parsed.model ?? null,
    quote: "quote" in parsed ? parsed.quote : "'",
    flat,
    sel,
    source,
    onEdit,
    onExit,
    drag: null as Drag | null,
    toLocal: null as Affine | null,
    view: null as Affine | null,
    dirty: true,
    space: false,
    nudge: { at: 0, key: "" },
  });
  const l = live.current;
  l.flat = flat;
  l.sel = sel;
  l.source = source;
  l.onEdit = onEdit;
  l.onExit = onExit;

  // A new source (commit, undo, outside edit) replaces the model and drops a drag under way.
  useEffect(() => {
    const c = live.current;
    c.model = parsed.model ?? null;
    if ("quote" in parsed) c.quote = parsed.quote;
    c.drag = null;
    c.dirty = true;
    if (outlineRef.current && hitRef.current) {
      const d = parsed.model ? serializeD(parsed.model) : "";
      outlineRef.current.setAttribute("d", d);
      hitRef.current.setAttribute("d", d);
    }
  }, [parsed]);

  useEffect(() => {
    if (sel !== null && sel >= flat.length) setSel(null);
  }, [sel, flat.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-lay out when the selected anchor changes
  useEffect(() => {
    live.current.dirty = true;
  }, [sel]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const c = live.current;
    const commit = (model: PathModel, key = nextGesture()) =>
      commitEdit(
        setDeclarations(c.source, selector, {
          d: `${c.quote}${serializeD(model)}${c.quote}`,
        }),
        {
          current: c.source,
          what: "the path",
          player,
          onEdit: c.onEdit,
          coalesceKey: key,
          wrote: ["d"],
        },
      );

    const layout = (view: Affine) => {
      const m = c.model;
      if (!m) return;
      const pos = (p: Pt) => apply(view, p);
      c.flat.forEach(([s, i], k) => {
        const el = anchorEls.current[k];
        const p = m[s]?.points[i];
        if (!el || !p) return;
        const q = pos(p);
        el.style.transform = `translate(${q.x - HIT}px, ${q.y - HIT}px)`;
      });
      const at = c.sel !== null ? c.flat[c.sel] : undefined;
      const anchor: Anchor | undefined = at && m[at[0]]?.points[at[1]];
      (["in", "out"] as const).forEach((which, k) => {
        const h = anchor?.[which];
        const el = handleEls.current[k];
        const line = lineEls.current[k];
        if (!el || !line) return;
        el.style.display = h ? "" : "none";
        line.style.display = h ? "" : "none";
        if (!h || !anchor) return;
        const a = pos(anchor);
        const b = pos(h);
        el.style.transform = `translate(${b.x - HIT}px, ${b.y - HIT}px)`;
        line.setAttribute("x1", `${a.x}`);
        line.setAttribute("y1", `${a.y}`);
        line.setAttribute("x2", `${b.x}`);
        line.setAttribute("y2", `${b.y}`);
      });
    };

    // Client ↔ local probed each frame: follows zoom, pan, the node's (animated) transform and its ancestors.
    let raf = 0;
    const sync = () => {
      raf = requestAnimationFrame(sync);
      const r = root.getBoundingClientRect();
      const probes: [Pt, Pt, Pt] = [
        { x: r.left, y: r.top },
        { x: r.left + 100, y: r.top },
        { x: r.left, y: r.top + 100 },
      ];
      const out = probes.map((p) => player.pointToNodeLocal(ref, p.x, p.y));
      const toLocal = out.every((p) => p)
        ? affineFrom3(probes, out as [Pt, Pt, Pt])
        : null;
      const toClient = toLocal && invert(toLocal);
      root.style.visibility = toClient ? "" : "hidden";
      if (!toLocal || !toClient) return;
      c.toLocal = toLocal;
      const view = compose([1, 0, 0, 1, -r.left, -r.top], toClient);
      if (!c.dirty && c.view?.every((v, k) => Math.abs(v - view[k]) < 1e-6))
        return;
      c.view = view;
      c.dirty = false;
      groupRef.current?.setAttribute(
        "transform",
        `matrix(${view[0]} ${view[2]} ${view[1]} ${view[3]} ${view[4]} ${view[5]})`,
      );
      layout(view);
    };
    raf = requestAnimationFrame(sync);

    const target = (e: Event) =>
      (e.target as Element).closest<HTMLElement | SVGElement>("[data-kind]");

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || c.space || !c.model || !c.toLocal) return;
      const t = target(e);
      if (!t) return;
      e.stopPropagation();
      e.preventDefault();
      const kind = t.dataset.kind;
      const local = apply(c.toLocal, { x: e.clientX, y: e.clientY });
      if (kind === "segment") {
        const n = nearestSegment(c.model, local);
        if (!n) return;
        const r = insertPoint(c.model, n.s, n.seg, n.t);
        c.model = r.model;
        const before = c.model
          .slice(0, n.s)
          .reduce((k, sub) => k + sub.points.length, 0);
        commit(r.model);
        setSel(before + r.index);
        return;
      }
      const k =
        kind === "anchor" ? Number(t.dataset.index) : (c.sel ?? Number.NaN);
      const at = c.flat[k];
      if (!at) return;
      const [s, i] = at;
      const p = c.model[s].points[i];
      const which = kind === "anchor" ? "anchor" : (kind as "in" | "out");
      const start = which === "anchor" ? p : p[which];
      if (!start) return;
      if (kind === "anchor") {
        setSel(k);
        (t as HTMLElement).focus();
      }
      t.setPointerCapture(e.pointerId);
      c.drag = {
        id: e.pointerId,
        s,
        i,
        which,
        from: { x: e.clientX, y: e.clientY },
        start: { x: start.x, y: start.y },
        model0: c.model,
      };
    };

    const onMove = (e: PointerEvent) => {
      const d = c.drag;
      if (!d || e.pointerId !== d.id || !c.toLocal) return;
      e.stopPropagation();
      const delta = applyLinear(c.toLocal, {
        x: e.clientX - d.from.x,
        y: e.clientY - d.from.y,
      });
      let to = { x: d.start.x + delta.x, y: d.start.y + delta.y };
      const anchor = d.model0[d.s].points[d.i];
      if (e.shiftKey)
        to = snapAngle(d.which === "anchor" ? d.start : anchor, to);
      c.model =
        d.which === "anchor"
          ? moveAnchor(d.model0, d.s, d.i, to)
          : moveHandle(d.model0, d.s, d.i, d.which, to, e.altKey);
      const path = serializeD(c.model);
      outlineRef.current?.setAttribute("d", path);
      hitRef.current?.setAttribute("d", path);
      c.dirty = true;
    };

    const onUp = (e: PointerEvent) => {
      const d = c.drag;
      if (!d || e.pointerId !== d.id) return;
      e.stopPropagation();
      c.drag = null;
      if (c.model && serializeD(c.model) !== serializeD(d.model0))
        commit(c.model);
    };

    const onCancel = (e: PointerEvent) => {
      const d = c.drag;
      if (!d || e.pointerId !== d.id) return;
      c.drag = null;
      c.model = d.model0;
      const path = serializeD(d.model0);
      outlineRef.current?.setAttribute("d", path);
      hitRef.current?.setAttribute("d", path);
      c.dirty = true;
    };

    const onDouble = (e: MouseEvent) => {
      const t = target(e);
      if (t?.dataset.kind !== "anchor" || !c.model) return;
      e.stopPropagation();
      const at = c.flat[Number(t.dataset.index)];
      if (at) commit(toggleSmooth(c.model, at[0], at[1]));
    };

    // A primary press on the canvas outside the editor's own targets ends editing.
    const onAreaDown = (e: PointerEvent) => {
      if (e.button !== 0 || c.space) return;
      const t = e.composedPath()[0];
      // Empty canvas only: the area, the stage wrapper around the player, or the player's own surface.
      const empty =
        t === area ||
        (t instanceof Node && t.getRootNode() === player.shadowRoot) ||
        (t instanceof Element && t.contains(player));
      if (empty) c.onExit();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space") c.space = e.type === "keydown" && !isTyping(e);
      if (e.type !== "keydown" || isTyping(e) || e.defaultPrevented) return;
      const stop = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const focus = document.activeElement;
      const free = !focus || focus === document.body;
      const inArea = free || area.contains(focus);
      if (
        (e.key === "Escape" && inArea) ||
        (e.key === "Enter" && (free || root.contains(focus)))
      ) {
        stop();
        c.onExit();
        return;
      }
      const mod = e.metaKey || e.ctrlKey || e.altKey;
      const at = c.sel !== null ? c.flat[c.sel] : undefined;
      // Only with a point selected; otherwise the key goes on (the canvas layer won't delete while an editor is open).
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !mod &&
        inArea &&
        c.model &&
        at &&
        c.sel !== null
      ) {
        stop();
        const next = deletePoint(c.model, at[0], at[1]);
        if (!next) {
          toast.error("A path needs at least two points");
          return;
        }
        c.model = next;
        setSel(at[1] > 0 ? c.sel - 1 : c.sel);
        commit(next);
        return;
      }
      const arrow = ARROWS[e.key];
      if (arrow && !mod && at && c.model && focus && root.contains(focus)) {
        stop();
        const step = e.shiftKey ? 10 : 1;
        const p = c.model[at[0]].points[at[1]];
        const now = performance.now();
        if (now - c.nudge.at > 1000) c.nudge.key = nextGesture();
        c.nudge.at = now;
        c.model = moveAnchor(c.model, at[0], at[1], {
          x: p.x + arrow[0] * step,
          y: p.y + arrow[1] * step,
        });
        c.dirty = true;
        commit(c.model, c.nudge.key);
      }
    };

    root.addEventListener("pointerdown", onDown);
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerup", onUp);
    root.addEventListener("pointercancel", onCancel);
    root.addEventListener("dblclick", onDouble);
    area.addEventListener("pointerdown", onAreaDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerup", onUp);
      root.removeEventListener("pointercancel", onCancel);
      root.removeEventListener("dblclick", onDouble);
      area.removeEventListener("pointerdown", onAreaDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
    };
  }, [player, area, ref, selector]);

  const notice = parsed.model ? (
    animated &&
    keyTime === null && (
      <div className="pointer-events-none absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-lg border border-border bg-popover/95 px-2 py-1 text-[11px] text-muted-foreground shadow-md backdrop-blur-md">
        d is animated: editing the static shape
      </div>
    )
  ) : (
    <div className="pointer-events-auto absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-popover/95 py-1 pr-1 pl-2 text-[11px] text-muted-foreground shadow-md backdrop-blur-md">
      {parsed.error}
      <button
        type="button"
        onClick={onExit}
        className="rounded-md px-2 py-0.5 text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Exit
      </button>
    </div>
  );

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
      >
        <g ref={groupRef}>
          <path
            ref={outlineRef}
            className="fill-none stroke-sky-400"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
          <path
            ref={hitRef}
            data-kind="segment"
            className="cursor-copy fill-none stroke-transparent"
            strokeWidth={10}
            vectorEffect="non-scaling-stroke"
            style={{ pointerEvents: parsed.model ? "stroke" : "none" }}
          />
        </g>
        {[0, 1].map((k) => (
          <line
            key={k}
            ref={(el) => {
              lineEls.current[k] = el;
            }}
            className="stroke-sky-400"
            strokeWidth={1}
            style={{ display: "none" }}
          />
        ))}
      </svg>
      {(["in", "out"] as const).map((which, k) => (
        <span
          key={which}
          ref={(el) => {
            handleEls.current[k] = el;
          }}
          data-kind={which}
          style={{ display: "none" }}
          className="pointer-events-auto absolute top-0 left-0 flex size-3.5 cursor-move items-center justify-center"
        >
          <span className="size-2 rounded-full border border-sky-400 bg-background" />
        </span>
      ))}
      {flat.map(([s, i], k) => (
        <button
          key={`${s}.${i}`}
          ref={(el) => {
            anchorEls.current[k] = el;
          }}
          type="button"
          data-kind="anchor"
          data-index={k}
          aria-label={`Point ${k + 1} of ${flat.length}`}
          aria-pressed={sel === k}
          title="Drag to move, double-click for corner/smooth, Delete removes"
          onFocus={() => setSel(k)}
          className="group pointer-events-auto absolute top-0 left-0 flex size-3.5 cursor-move items-center justify-center focus-visible:outline-none"
        >
          <span className="pointer-events-none size-2 rounded-[2px] border border-sky-400 bg-background group-focus-visible:ring-2 group-focus-visible:ring-ring group-aria-pressed:bg-sky-400" />
        </button>
      ))}
      {notice}
    </div>
  );
}
