import {
  computeLocalMatrix,
  type PopkornPlayer,
  type SceneNode,
} from "@popkorn/player";
import {
  Circle,
  Hand,
  MousePointer2,
  PenTool,
  RotateCw,
  Square,
  Type,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import {
  boxOutline,
  dragBox,
  type PenPoint,
  penD,
  penRule,
  shapeRule,
  textRule,
} from "@/components/edit/create";
import { type LayerAction, runLayerAction } from "@/components/edit/layer-ops";
import {
  type Affine,
  affineFrom3,
  apply,
  applyLinear,
  compose,
  frameOf,
  fromMatrix,
  type Handle,
  invert,
  type Measure,
  measureQuad,
  resizeDrag,
  rotateDrag,
} from "@/components/edit/manipulate";
import {
  ancestorKeys,
  countBySelector,
  nodeAtKey,
  ruleSelector,
  type Selection,
} from "@/components/edit/scene-keys";
import {
  FIT_VIEW,
  type View,
  viewTransform,
  zoomAt,
} from "@/components/edit/view";
import { type DockTool, isTyping, ToolDock } from "@/components/ui/tool-dock";
import {
  addRule,
  describeMovability,
  describeRule,
  type Handling,
  moveElement,
  type Pt,
  resizeElement,
  rotateElement,
  rotationPivot,
  type SourceEditResult,
  uniqueId,
  wrapInGroup,
} from "@/lib/source-edits";

type Tool = "select" | "hand" | "rect" | "ellipse" | "pen" | "text";

// NOTE: no Line tool: the player hit-tests the fill region only, so a straight path could never be clicked again.
const TOOLS: DockTool[] = [
  { id: "select", label: "Select", icon: MousePointer2, shortcut: "V" },
  { id: "hand", label: "Hand", icon: Hand, shortcut: "H" },
  {
    id: "shapes",
    label: "Shapes",
    icon: Square,
    tools: [
      { id: "rect", label: "Rectangle", icon: Square, shortcut: "R" },
      { id: "ellipse", label: "Ellipse", icon: Circle, shortcut: "O" },
    ],
  },
  { id: "pen", label: "Pen", icon: PenTool, shortcut: "P" },
  { id: "text", label: "Text", icon: Type, shortcut: "T" },
];

const CREATES = new Set<Tool>(["rect", "ellipse", "pen", "text"]);

/** Client ↔ scene affines, probed through the root ("@" maps into scene space). */
function sceneMap(
  p: PopkornPlayer | null,
  area: HTMLElement | null,
): { toScene: Affine; toClient: Affine } | null {
  if (!p || !area) return null;
  const r = area.getBoundingClientRect();
  const probes: [Pt, Pt, Pt] = [
    { x: r.left, y: r.top },
    { x: r.left + 100, y: r.top },
    { x: r.left, y: r.top + 100 },
  ];
  const out = probes.map((c) => p.pointToNodeParent("@", c.x, c.y));
  if (out.some((c) => !c)) return null;
  const toScene = affineFrom3(probes, out as [Pt, Pt, Pt]);
  const toClient = toScene && invert(toScene);
  return toScene && toClient ? { toScene, toClient } : null;
}

interface Pen {
  /** Anchors in scene space. */
  points: PenPoint[];
  /** The press placing the last anchor; dragging it pulls out a handle. */
  drag: { id: number; x0: number; y0: number } | null;
  last: { t: number; x: number; y: number } | null;
  /** Pointer position (client) for the rubber band. */
  hover: Pt | null;
}

/** Pointer travel (client px) below which a press is a click, not a drag. */
const DRAG_SLOP = 3;

const SIDES = ["top", "middle", "bottom"];
const ENDS = ["left", "centre", "right"];
const HANDLES: (Handle & { label: string; cursor: string })[] = (
  [
    [-1, -1, "nwse"],
    [0, -1, "ns"],
    [1, -1, "nesw"],
    [1, 0, "ew"],
    [1, 1, "nwse"],
    [0, 1, "ns"],
    [-1, 1, "nesw"],
    [-1, 0, "ew"],
  ] as const
).map(([hx, hy, c]) => ({
  hx,
  hy,
  cursor: `${c}-resize`,
  label:
    hx && hy
      ? `Resize from the ${SIDES[hy + 1]}-${ENDS[hx + 1]} corner`
      : `Resize from the ${hx ? ENDS[hx + 1] : SIDES[hy + 1]} edge`,
}));

type DragKind = "move" | "resize" | "rotate";

interface Drag {
  kind: DragKind;
  id: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  shift: boolean;
  started: boolean;
  handle?: Handle;
}

const parentKey = (key: string) => {
  const keys = ancestorKeys(key);
  return keys[keys.length - 2] ?? key;
};

const writable = (h: Handling | undefined) =>
  !!h && (h.how === "geometry" || h.how === "transform" || h.how === "wrapper");

/** Inside a convex quad (either winding). */
function inQuad(q: Pt[], p: Pt): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (c === 0) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return sign !== 0;
}

/** Edit-mode canvas: tools, pan/zoom, selection overlay and transform handles; unmounting resets the view. */
export function EditLayer({
  player,
  areaRef,
  wrapperRef,
  selection,
  onSelect,
  source,
  sceneRoot,
  onEdit,
}: {
  player: PopkornPlayer | null;
  /** The canvas area: receives pointer input, holds the overlay. */
  areaRef: RefObject<HTMLDivElement | null>;
  /** The player's wrapper, which the view transform moves. */
  wrapperRef: RefObject<HTMLDivElement | null>;
  selection: Selection | null;
  onSelect: (selection: Selection | null) => void;
  source: string;
  sceneRoot: SceneNode | null;
  /** Applies a canvas edit; without it the handles are hidden. */
  onEdit?: OnEdit;
}) {
  const [tool, setTool] = useState<Tool>("select");
  const [dragging, setDragging] = useState<DragKind | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const selPoly = useRef<SVGPolygonElement>(null);
  const hoverPoly = useRef<SVGPolygonElement>(null);
  const ghostPoly = useRef<SVGPolygonElement>(null);
  const penPathRef = useRef<SVGPathElement>(null);
  const penStartRef = useRef<SVGCircleElement>(null);
  const handlesRef = useRef<HTMLFieldSetElement>(null);
  const handleEls = useRef<(HTMLButtonElement | null)[]>([]);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const view = useRef<View>(FIT_VIEW);
  const raf = useRef(0);
  const resizeTimer = useRef(0);

  const selKey = selection
    ? (selection.key ?? player?.getNodeKey(selection.id) ?? null)
    : null;
  const node =
    sceneRoot && selKey
      ? (nodeAtKey(sceneRoot, selKey) as SceneNode | null)
      : null;
  const type = node?.shapeData.type ?? "group";
  const base = selection?.selector.replace(/:state\(.*$/, "") ?? "";
  const movability = useMemo(
    () => (onEdit && base ? describeMovability(source, base, type) : null),
    [onEdit, source, base, type],
  );
  const sharedCount = useMemo(() => {
    if (!sceneRoot || !base) return 0;
    const count = countBySelector(sceneRoot, base);
    const info = describeRule(source, base);
    return count > 1 || info?.isSymbol || info?.hasRepeat ? count : 0;
  }, [sceneRoot, source, base]);

  // Latest values for the native listeners and the frame loop.
  const live = useRef({
    player,
    selKey,
    hoverKey: null as string | null,
    tool,
    space: false,
    onSelect,
    source,
    base,
    type,
    sceneRoot,
    movability,
    onEdit,
    drag: null as Drag | null,
    create: null as {
      kind: "rect" | "ellipse";
      id: number;
      x0: number;
      y0: number;
      x: number;
      y: number;
      shift: boolean;
    } | null,
    pen: null as Pen | null,
    selection,
    pending: null as Pt[] | null,
    nudge: { at: 0, run: 0 },
  });
  Object.assign(live.current, {
    player,
    selKey,
    tool,
    onSelect,
    source,
    base,
    type,
    sceneRoot,
    movability,
    onEdit,
    selection,
  });

  const measure = useCallback((): (Measure & { node: SceneNode }) | null => {
    const { player: p, selKey: key, sceneRoot: root } = live.current;
    const n = root && key ? (nodeAtKey(root, key) as SceneNode | null) : null;
    const quad = n && key && p?.getNodeQuad(key);
    if (!n || !key || !quad || !p) return null;
    const par = quad.map((c) => p.pointToNodeParent(key, c.x, c.y));
    if (par.some((c) => !c)) return null;
    const m = measureQuad(quad, par as Pt[], fromMatrix(computeLocalMatrix(n)));
    return m && { ...m, node: n };
  }, []);

  /** The ghost outline (client px) and the edit a drag would write on release. */
  const gesture = useCallback(
    (d: Drag): { ghost: Pt[]; edit: () => SourceEditResult } | null => {
      const l = live.current;
      const p = l.player;
      const key = l.selKey;
      if (!p || !key) return null;
      const { source: src, base: sel, type: ty } = l;
      if (d.kind === "move") {
        const quad = p.getNodeQuad(key);
        if (!quad) return null;
        const h = l.movability?.move;
        const target = h?.how === "wrapper" ? parentKey(key) : key;
        return {
          ghost: quad.map((c) => ({
            x: c.x + d.x - d.x0,
            y: c.y + d.y - d.y0,
          })),
          edit: () => {
            const tn = l.sceneRoot && nodeAtKey(l.sceneRoot, target);
            if (
              h?.how === "wrapper" &&
              (!tn || ruleSelector(tn) !== h.selector)
            )
              return {
                ok: false,
                error: `${h.selector} is not the parent here`,
              };
            const a = p.pointToNodeParent(target, d.x0, d.y0);
            const b = p.pointToNodeParent(target, d.x, d.y);
            if (!a || !b)
              return { ok: false, error: "element is not on screen" };
            return moveElement(src, sel, ty, b.x - a.x, b.y - a.y);
          },
        };
      }
      const m = measure();
      if (!m) return null;
      const frame = frameOf(m.node, m.box);
      if (d.kind === "resize" && d.handle) {
        const r = resizeDrag(
          m,
          d.handle,
          { x: d.x - d.x0, y: d.y - d.y0 },
          d.shift || ty === "circle",
        );
        return {
          ghost: r.ghost,
          edit: () => resizeElement(src, sel, ty, frame, r),
        };
      }
      const a = p.pointToNodeParent(key, d.x0, d.y0);
      const b = p.pointToNodeParent(key, d.x, d.y);
      const pivot = rotationPivot(src, sel, ty, frame);
      const r = a && b && rotateDrag(m, pivot, a, b, frame.rotate, d.shift);
      if (!r) return null;
      return {
        ghost: r.ghost,
        edit: () => rotateElement(src, sel, ty, frame, r.target),
      };
    },
    [measure],
  );

  /** The pen preview: the path so far, a rubber band to the pointer, and the closing target. */
  const drawPen = useCallback(
    (r: DOMRect) => {
      const l = live.current;
      const pen = l.pen;
      const m = pen?.points.length ? sceneMap(l.player, areaRef.current) : null;
      const path = penPathRef.current;
      const dot = penStartRef.current;
      if (!pen || !m || !path || !dot) {
        path?.setAttribute("d", "");
        dot?.setAttribute("r", "0");
        return;
      }
      const toC = (p: Pt) => apply(m.toClient, p);
      const pts = pen.points.map((p) => ({
        ...toC(p),
        out: p.out && toC(p.out),
      }));
      const f = (p: Pt) => `${p.x - r.left} ${p.y - r.top}`;
      const band = !pen.drag && pen.hover ? ` L${f(pen.hover)}` : "";
      path.setAttribute("d", penD(pts, false, f) + band);
      dot.setAttribute("cx", String(pts[0].x - r.left));
      dot.setAttribute("cy", String(pts[0].y - r.top));
      dot.setAttribute("r", pts.length > 2 ? "5" : "3");
    },
    [areaRef],
  );

  // Writes the outlines and positions the handles from the current frame; no React state per frame.
  const draw = useCallback(() => {
    const svg = svgRef.current;
    const l = live.current;
    const { player: p, selKey: sk, hoverKey: hk } = l;
    if (!svg) return;
    // All layout reads happen before the first write, so no write forces a reflow mid-frame.
    const r = svg.getBoundingClientRect();
    const selQ = sk ? p?.getNodeQuad(sk) : null;
    const hovQ = hk && hk !== sk ? p?.getNodeQuad(hk) : null;
    const cr = l.create;
    const ghost = l.drag?.started
      ? gesture(l.drag)?.ghost
      : cr && Math.hypot(cr.x - cr.x0, cr.y - cr.y0) > DRAG_SLOP
        ? boxOutline(
            dragBox({ x: cr.x0, y: cr.y0 }, cr, cr.shift),
            cr.kind === "ellipse",
          )
        : l.pending;
    const fmt = (q: Pt[] | null | undefined) =>
      q ? q.map((c) => `${c.x - r.left},${c.y - r.top}`).join(" ") : "";
    const sel = fmt(selQ);
    // Unchanged frames (paused, no pan/zoom) skip the DOM writes.
    const set = (el: SVGPolygonElement | null, v: string) => {
      if (el && el.getAttribute("points") !== v) el.setAttribute("points", v);
    };
    drawPen(r);
    set(selPoly.current, sel);
    set(hoverPoly.current, fmt(hovQ));
    set(ghostPoly.current, fmt(ghost));

    const box = handlesRef.current;
    if (!box) return;
    const quad = !l.drag?.started && !l.pending ? selQ : null;
    const display = quad ? "" : "none";
    if (box.style.display !== display) box.style.display = display;
    if (!quad || box.dataset.at === sel) return;
    box.dataset.at = sel;
    const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const spots = [
      quad[0],
      mid(quad[0], quad[1]),
      quad[1],
      mid(quad[1], quad[2]),
      quad[2],
      mid(quad[2], quad[3]),
      quad[3],
      mid(quad[3], quad[0]),
    ];
    // Rotate handle: off the top edge, along the outward normal.
    const c = mid(quad[0], quad[2]);
    const top = spots[1];
    const len = Math.hypot(top.x - c.x, top.y - c.y);
    const n =
      len > 1e-6
        ? { x: (top.x - c.x) / len, y: (top.y - c.y) / len }
        : { x: 0, y: -1 };
    spots.push({ x: top.x + n.x * 24, y: top.y + n.y * 24 });
    spots.forEach((s, i) => {
      const el = handleEls.current[i];
      if (!el) return;
      el.style.left = `${s.x - r.left}px`;
      el.style.top = `${s.y - r.top}px`;
    });
  }, [gesture, drawPen]);

  // Runs while something is selected, hovered or dragged; one last draw clears the outlines.
  const kick = useCallback(() => {
    if (raf.current) return;
    const tick = () => {
      draw();
      const l = live.current;
      raf.current =
        l.selKey || l.hoverKey || l.drag || l.pending || l.create || l.pen
          ? requestAnimationFrame(tick)
          : 0;
    };
    raf.current = requestAnimationFrame(tick);
  }, [draw]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: restart the loop when the selection changes
  useEffect(() => kick(), [selKey, kick]);

  /** Apply a canvas edit; the ghost stays up until the rebuilt scene is ready. */
  const write = useCallback(
    (
      r: SourceEditResult,
      what: string,
      ghost: Pt[] | null,
      coalesceKey?: string,
    ) => {
      const l = live.current;
      if (!l.onEdit) return false;
      const changed = commitEdit(r, {
        current: l.source,
        what,
        player: l.player,
        onEdit: l.onEdit,
        coalesceKey,
      });
      if (!changed || !ghost || !l.player) return changed;
      l.pending = ghost;
      const clear = () => {
        if (l.pending !== ghost) return;
        l.pending = null;
        kick();
      };
      l.player.addEventListener("popkorn:ready", clear, { once: true });
      setTimeout(clear, 2000);
      kick();
      return true;
    },
    [kick],
  );

  /** Append a new element, select it and return to the Select tool. */
  const place = useCallback(
    (
      text: string,
      id: string,
      ghost: Pt[] | null,
      focus?: Selection["focus"],
    ) => {
      const l = live.current;
      if (!write(addRule(l.source, text), "the scene", ghost)) return;
      l.onSelect({
        selector: `#${id}`,
        id,
        key: null,
        ...(focus && { focus }),
      });
      setTool("select");
    },
    [write],
  );

  const finishPen = useCallback(
    (closed: boolean) => {
      const l = live.current;
      const pts = l.pen?.points ?? [];
      l.pen = null;
      kick();
      if (pts.length < 2) return;
      const id = uniqueId(l.source, "path");
      place(penRule(id, pts, closed), id, null);
    },
    [kick, place],
  );

  const applyView = useCallback(
    (next: View) => {
      const zoomed = next.scale !== view.current.scale;
      view.current = next;
      const w = wrapperRef.current;
      if (w) {
        w.style.transformOrigin = "0 0";
        // CSS-scaled during the gesture; the bitmap re-renders at the new scale once zoom settles.
        w.style.transform = viewTransform(next);
      }
      if (zoomed) {
        clearTimeout(resizeTimer.current);
        resizeTimer.current = window.setTimeout(
          () => live.current.player?.resize(),
          200,
        );
      }
      if (readoutRef.current)
        readoutRef.current.textContent = `${Math.round(next.scale * 100)}%`;
      kick();
    },
    [wrapperRef, kick],
  );

  // Cursor follows the tool (and Space-to-pan).
  const syncCursor = useCallback(
    (dragging = false) => {
      const area = areaRef.current;
      if (!area) return;
      const l = live.current;
      area.style.cursor = dragging
        ? "grabbing"
        : l.tool === "hand" || l.space
          ? "grab"
          : CREATES.has(l.tool)
            ? "crosshair"
            : "";
    },
    [areaRef],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on tool change
  useEffect(() => {
    syncCursor();
    // Switching tools drops an unfinished pen path.
    if (tool !== "pen" && live.current.pen) {
      live.current.pen = null;
      kick();
    }
  }, [tool, syncCursor]);

  /** Start a handle drag; pointer moves arrive at the area, which captures them. */
  const beginHandle = (
    e: ReactPointerEvent,
    kind: DragKind,
    handle?: Handle,
  ) => {
    const area = areaRef.current;
    if (
      e.button !== 0 ||
      !area ||
      e.currentTarget.getAttribute("aria-disabled") === "true"
    )
      return;
    e.preventDefault();
    area.setPointerCapture(e.pointerId);
    live.current.drag = {
      kind,
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      shift: e.shiftKey,
      started: false,
      handle,
    };
  };

  useEffect(() => {
    const area = areaRef.current;
    const wrapper = wrapperRef.current;
    if (!area || !wrapper) return;

    const onSurface = (e: Event) => {
      const t = e.composedPath()[0];
      const root = live.current.player?.shadowRoot;
      return (
        !!root &&
        (t instanceof HTMLCanvasElement || t instanceof SVGElement) &&
        t.getRootNode() === root &&
        !t.closest(".pc-controls")
      );
    };
    const onEmpty = (e: Event) => {
      const t = e.composedPath()[0];
      return (
        t === area ||
        t === wrapper ||
        t === live.current.player ||
        t === svgRef.current
      );
    };
    const hitAt = (e: PointerEvent) =>
      onSurface(e)
        ? (live.current.player?.hitTestAt(e.clientX, e.clientY) ?? null)
        : null;
    const setHover = (key: string | null) => {
      if (live.current.hoverKey === key) return;
      live.current.hoverKey = key;
      kick();
    };
    const endDrag = () => {
      const l = live.current;
      if (l.drag && area.hasPointerCapture(l.drag.id))
        area.releasePointerCapture(l.drag.id);
      l.drag = null;
      setDragging(null);
      syncCursor();
      kick();
    };

    let pan: {
      id: number;
      x: number;
      y: number;
      vx: number;
      vy: number;
    } | null = null;
    let down: { x: number; y: number } | null = null;

    const onDown = (e: PointerEvent) => {
      if (!onSurface(e) && !onEmpty(e)) return;
      const l = live.current;
      if (
        e.button === 1 ||
        (e.button === 0 && (l.tool === "hand" || l.space))
      ) {
        e.preventDefault();
        area.setPointerCapture(e.pointerId);
        const v = view.current;
        pan = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: v.x, vy: v.y };
        setHover(null);
        syncCursor(true);
        return;
      }
      if (e.button !== 0) return;
      if (CREATES.has(l.tool)) {
        if (l.onEdit) createDown(e);
        return;
      }
      down = { x: e.clientX, y: e.clientY };
      // A press inside the selected box may become a move; under the slop it stays a click.
      const quad = l.selKey ? l.player?.getNodeQuad(l.selKey) : null;
      if (
        l.tool === "select" &&
        l.onEdit &&
        writable(l.movability?.move) &&
        quad &&
        inQuad(quad, down)
      )
        l.drag = {
          kind: "move",
          id: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          x: e.clientX,
          y: e.clientY,
          shift: e.shiftKey,
          started: false,
        };
    };
    const onMove = (e: PointerEvent) => {
      if (pan && e.pointerId === pan.id) {
        applyView({
          ...view.current,
          x: pan.vx + e.clientX - pan.x,
          y: pan.vy + e.clientY - pan.y,
        });
        return;
      }
      const l = live.current;
      const c = l.create;
      if (c && e.pointerId === c.id) {
        Object.assign(c, { x: e.clientX, y: e.clientY, shift: e.shiftKey });
        return;
      }
      if (l.pen) {
        const pd = l.pen.drag;
        l.pen.hover = { x: e.clientX, y: e.clientY };
        const m = pd && sceneMap(l.player, area);
        if (
          pd &&
          m &&
          e.pointerId === pd.id &&
          Math.hypot(e.clientX - pd.x0, e.clientY - pd.y0) > DRAG_SLOP
        )
          l.pen.points[l.pen.points.length - 1].out = apply(m.toScene, {
            x: e.clientX,
            y: e.clientY,
          });
        return;
      }
      const d = l.drag;
      if (d && e.pointerId === d.id) {
        Object.assign(d, { x: e.clientX, y: e.clientY, shift: e.shiftKey });
        if (!d.started && Math.hypot(d.x - d.x0, d.y - d.y0) > DRAG_SLOP) {
          d.started = true;
          if (!area.hasPointerCapture(d.id)) area.setPointerCapture(d.id);
          setHover(null);
          setDragging(d.kind);
          kick();
        }
        return;
      }
      if (l.tool === "select" && !l.space) setHover(hitAt(e)?.key ?? null);
    };
    const onUp = (e: PointerEvent) => {
      if (pan && e.pointerId === pan.id) {
        pan = null;
        syncCursor();
        return;
      }
      const l = live.current;
      if (l.create?.id === e.pointerId || l.pen?.drag?.id === e.pointerId) {
        createUp(e);
        return;
      }
      const d = l.drag;
      if (d && e.pointerId === d.id) {
        if (d.started) {
          Object.assign(d, { x: e.clientX, y: e.clientY, shift: e.shiftKey });
          const g = gesture(d);
          endDrag();
          down = null;
          if (g)
            write(
              g.edit(),
              d.kind === "move"
                ? "position"
                : d.kind === "resize"
                  ? "size"
                  : "rotation",
              g.ghost,
            );
          return;
        }
        endDrag();
        if (d.kind !== "move") return;
      }
      const start = down;
      down = null;
      if (
        !start ||
        e.button !== 0 ||
        l.tool !== "select" ||
        l.space ||
        Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_SLOP
      )
        return;
      const hit = hitAt(e);
      l.onSelect(hit && { selector: hit.selector, id: hit.id, key: hit.key });
    };
    const onCancel = (e: PointerEvent) => {
      const l = live.current;
      if (l.drag?.id === e.pointerId) endDrag();
      if (l.create?.id === e.pointerId) l.create = null;
      if (l.pen?.drag?.id === e.pointerId) l.pen.drag = null;
      kick();
    };

    /** Rectangle/Ellipse start a drag box; Text places on click; Pen adds an anchor. */
    const createDown = (e: PointerEvent) => {
      const l = live.current;
      e.preventDefault();
      if (l.tool === "rect" || l.tool === "ellipse") {
        area.setPointerCapture(e.pointerId);
        l.create = {
          kind: l.tool,
          id: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          x: e.clientX,
          y: e.clientY,
          shift: e.shiftKey,
        };
        kick();
        return;
      }
      const m = sceneMap(l.player, area);
      if (!m) return;
      const at = apply(m.toScene, { x: e.clientX, y: e.clientY });
      if (l.tool === "text") {
        const id = uniqueId(l.source, "text");
        place(textRule(id, at), id, null, "content");
        return;
      }
      l.pen ??= { points: [], drag: null, last: null, hover: null };
      const pen = l.pen;
      const now = performance.now();
      const prev = pen.last;
      pen.last = { t: now, x: e.clientX, y: e.clientY };
      // The second press of a double-click finishes an open path.
      if (
        prev &&
        now - prev.t < 400 &&
        Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 6
      ) {
        finishPen(false);
        return;
      }
      const first = pen.points[0] && apply(m.toClient, pen.points[0]);
      if (first && Math.hypot(e.clientX - first.x, e.clientY - first.y) < 8) {
        if (pen.points.length > 2) finishPen(true);
        return;
      }
      pen.points.push(at);
      pen.drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY };
      area.setPointerCapture(e.pointerId);
      kick();
    };

    const createUp = (e: PointerEvent) => {
      const l = live.current;
      if (area.hasPointerCapture(e.pointerId))
        area.releasePointerCapture(e.pointerId);
      if (l.pen) {
        l.pen.drag = null;
        kick();
        return;
      }
      const c = l.create;
      l.create = null;
      kick();
      const m = c && sceneMap(l.player, area);
      if (!c || !m) return;
      const moved = Math.hypot(e.clientX - c.x0, e.clientY - c.y0) > DRAG_SLOP;
      const box = dragBox(
        apply(m.toScene, { x: c.x0, y: c.y0 }),
        moved ? apply(m.toScene, { x: e.clientX, y: e.clientY }) : null,
        e.shiftKey,
      );
      if (box.width < 1 || box.height < 1) return;
      const id = uniqueId(l.source, c.kind);
      place(
        shapeRule(c.kind, id, box),
        id,
        boxOutline(box, c.kind === "ellipse").map((p) => apply(m.toClient, p)),
      );
    };
    const onLeave = () => setHover(null);
    const onWheel = (e: WheelEvent) => {
      if (!onSurface(e) && !onEmpty(e)) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1;
      const v = view.current;
      if (e.ctrlKey || e.metaKey) {
        // Trackpad pinch arrives as a ctrl+wheel.
        const dy = Math.max(-50, Math.min(50, e.deltaY * unit));
        const r = wrapper.getBoundingClientRect();
        applyView(
          zoomAt(
            v,
            e.clientX - (r.left - v.x),
            e.clientY - (r.top - v.y),
            Math.exp(-dy * 0.01),
          ),
        );
      } else {
        applyView({
          ...v,
          x: v.x - e.deltaX * unit,
          y: v.y - e.deltaY * unit,
        });
      }
    };
    /** Arrow keys: 1 scene unit (Shift 10), written in the parent space of whatever the move writes. */
    const nudge = (dx: number, dy: number) => {
      const l = live.current;
      const p = l.player;
      const h = l.movability?.move;
      if (!p || !l.selKey || !l.onEdit || !writable(h)) return;
      const target = h?.how === "wrapper" ? parentKey(l.selKey) : l.selKey;
      const r = area.getBoundingClientRect();
      const probes: [Pt, Pt, Pt] = [
        { x: r.left, y: r.top },
        { x: r.left + 100, y: r.top },
        { x: r.left, y: r.top + 100 },
      ];
      const map = (k: string) => {
        const out = probes.map((c) => p.pointToNodeParent(k, c.x, c.y));
        return out.every((c) => c)
          ? affineFrom3(probes, out as [Pt, Pt, Pt])
          : null;
      };
      const toScene = map("@");
      const toTarget = map(target);
      const fromScene = toScene && invert(toScene);
      if (!fromScene || !toTarget) return;
      const delta = applyLinear(compose(toTarget, fromScene), { x: dx, y: dy });
      const now = performance.now();
      if (now - l.nudge.at > 1000) l.nudge.run++;
      l.nudge.at = now;
      write(
        moveElement(l.source, l.base, l.type, delta.x, delta.y),
        "position",
        null,
        `nudge:${l.base}:${l.nudge.run}`,
      );
    };
    const ARROWS: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const pen = live.current.pen;
      if (pen && (e.key === "Enter" || e.key === "Escape") && !isTyping(e)) {
        e.preventDefault();
        if (e.key === "Enter") finishPen(false);
        else {
          live.current.pen = null;
          kick();
        }
        return;
      }
      const cr = live.current.create;
      if (e.key === "Escape" && cr) {
        e.preventDefault();
        if (area.hasPointerCapture(cr.id)) area.releasePointerCapture(cr.id);
        live.current.create = null;
        kick();
        return;
      }
      if (e.key === "Escape" && live.current.drag) {
        e.preventDefault();
        endDrag();
        return;
      }
      if (isTyping(e) || e.defaultPrevented) return;
      if (e.key === "Escape") {
        live.current.onSelect(null);
        return;
      }
      const focus = document.activeElement;
      const l = live.current;
      const mod = e.metaKey || e.ctrlKey;
      let action: LayerAction | null = null;
      if (
        !mod &&
        !e.altKey &&
        (e.key === "Delete" || e.key === "Backspace") &&
        (!focus || focus === document.body || area.contains(focus))
      )
        action = { kind: "delete" };
      else if (mod && !e.altKey && !e.shiftKey && e.code === "BracketRight")
        action = { kind: "reorder", direction: "forward" };
      else if (mod && !e.altKey && !e.shiftKey && e.code === "BracketLeft")
        action = { kind: "reorder", direction: "backward" };
      else if (mod && !e.altKey && !e.shiftKey && e.code === "KeyG")
        action = { kind: "group" };
      if (action && l.selection && l.onEdit && !l.pen) {
        // Also stops the browser's own Cmd+[ (back) and Cmd+G (find next).
        e.preventDefault();
        if (l.selection.selector !== "root")
          runLayerAction(
            {
              source: l.source,
              player: l.player,
              onEdit: l.onEdit,
              onSelect: l.onSelect,
            },
            l.selection,
            action,
          );
        return;
      }
      const arrow = ARROWS[e.key];
      if (
        arrow &&
        live.current.selKey &&
        live.current.onEdit &&
        writable(live.current.movability?.move) &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        (!focus ||
          focus === document.body ||
          handlesRef.current?.contains(focus))
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        nudge(arrow[0] * step, arrow[1] * step);
        return;
      }
      if (
        e.code === "Space" &&
        (!focus || focus === document.body) &&
        area.matches(":hover")
      ) {
        e.preventDefault();
        if (!live.current.space) {
          live.current.space = true;
          setHover(null);
          syncCursor();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") releaseSpace();
    };
    const releaseSpace = () => {
      if (!live.current.space) return;
      live.current.space = false;
      syncCursor();
    };

    area.addEventListener("pointerdown", onDown);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onCancel);
    area.addEventListener("pointerleave", onLeave);
    area.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseSpace);
    return () => {
      area.removeEventListener("pointerdown", onDown);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onCancel);
      area.removeEventListener("pointerleave", onLeave);
      area.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseSpace);
    };
  }, [
    areaRef,
    wrapperRef,
    applyView,
    kick,
    syncCursor,
    gesture,
    write,
    place,
    finishPen,
  ]);

  // Leaving edit mode resets the view.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const area = areaRef.current;
    const l = live.current;
    return () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      clearTimeout(resizeTimer.current);
      if (wrapper) wrapper.style.transform = "";
      if (area) area.style.cursor = "";
      // Shrink a zoomed backing store back to the unscaled size.
      l.player?.resize();
    };
  }, [wrapperRef, areaRef]);

  const showHandles = tool === "select" && !!movability && !!selKey;
  const scaleOff =
    movability && !writable(movability.scale)
      ? reasonOf(movability.scale)
      : null;
  const rotateOff =
    movability && !writable(movability.rotate)
      ? reasonOf(movability.rotate)
      : null;
  const notice = noticeFor(base, movability?.move, dragging, sharedCount);

  return (
    <>
      <svg
        ref={svgRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 size-full overflow-visible"
      >
        <polygon
          ref={hoverPoly}
          className="fill-none stroke-sky-400/70"
          strokeWidth={1}
        />
        <polygon
          ref={selPoly}
          className="fill-sky-400/5 stroke-sky-400"
          strokeWidth={1.5}
        />
        <polygon
          ref={ghostPoly}
          className="fill-sky-400/10 stroke-sky-300"
          strokeWidth={1.5}
          strokeDasharray="4 3"
        />
        <path
          ref={penPathRef}
          className="fill-none stroke-sky-300"
          strokeWidth={1.5}
        />
        <circle
          ref={penStartRef}
          className="fill-background stroke-sky-300"
          strokeWidth={1.5}
        />
      </svg>
      {showHandles && (
        <fieldset
          ref={handlesRef}
          aria-label={`Transform ${base}`}
          className="pointer-events-none absolute inset-0 z-20 m-0 min-w-0 border-0 p-0"
        >
          {HANDLES.map((h, i) => (
            <button
              key={h.label}
              ref={(el) => {
                handleEls.current[i] = el;
              }}
              type="button"
              aria-label={h.label}
              aria-disabled={scaleOff ? true : undefined}
              title={
                scaleOff
                  ? `Can't resize: ${scaleOff}`
                  : "Drag to resize (Shift keeps the aspect ratio)"
              }
              onPointerDown={(e) => beginHandle(e, "resize", h)}
              style={{ cursor: scaleOff ? "not-allowed" : h.cursor }}
              className="pointer-events-auto absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-sky-400 bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:border-muted-foreground/60 aria-disabled:bg-muted"
            />
          ))}
          <button
            ref={(el) => {
              handleEls.current[HANDLES.length] = el;
            }}
            type="button"
            aria-label="Rotate"
            aria-disabled={rotateOff ? true : undefined}
            title={
              rotateOff
                ? `Can't rotate: ${rotateOff}`
                : "Drag to rotate (Shift snaps to 15°)"
            }
            onPointerDown={(e) => beginHandle(e, "rotate")}
            style={{ cursor: rotateOff ? "not-allowed" : "grab" }}
            className="pointer-events-auto absolute flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-sky-400 bg-background text-sky-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:border-muted-foreground/60 aria-disabled:text-muted-foreground"
          >
            <RotateCw className="size-2.5" />
          </button>
        </fieldset>
      )}
      <div className="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2">
        <ToolDock
          tools={TOOLS}
          value={tool}
          onValueChange={(id) => setTool(id as Tool)}
          edge="top"
          ariaLabel="Edit tools"
        />
        <button
          type="button"
          onClick={() => applyView(FIT_VIEW)}
          aria-label="Reset zoom to fit"
          title="Reset zoom to fit"
          className="h-8 rounded-lg border border-border bg-popover/95 px-2 font-mono text-[11px] text-muted-foreground shadow-md backdrop-blur-md transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span ref={readoutRef}>100%</span>
        </button>
      </div>
      {notice && (
        <div
          role="status"
          className="absolute top-14 left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-md border border-amber-500/30 bg-popover/95 px-2.5 py-1.5 text-[11px] text-amber-500 shadow-md backdrop-blur-md"
        >
          <span className="truncate">{notice}</span>
          {!dragging &&
            movability?.move.how === "wrap" &&
            !movability.move.refusal && (
              <button
                type="button"
                onClick={() =>
                  write(wrapInGroup(source, base), "structure", null)
                }
                className="shrink-0 rounded border border-amber-500/40 px-1.5 py-0.5 text-foreground hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Wrap in group
              </button>
            )}
        </div>
      )}
    </>
  );
}

const reasonOf = (h: Handling) =>
  h.how === "disabled" || h.how === "wrap" ? h.reason : "";

/** The status line over the canvas: shared-rule wording while dragging, else why a move writes elsewhere or not at all. */
function noticeFor(
  base: string,
  move: Handling | undefined,
  dragging: DragKind | null,
  sharedCount: number,
): string | null {
  if (dragging && sharedCount > 0)
    return `Editing ${base}, used by ${sharedCount} element${sharedCount === 1 ? "" : "s"}`;
  if (!move || dragging) return null;
  if (move.how === "wrapper")
    return `Moving ${base} moves its wrapper ${move.selector}: ${base}'s transform is animated`;
  if (move.how === "wrap")
    return move.refusal
      ? `Can't move ${base}: ${move.reason}, and it can't be wrapped: ${move.refusal}`
      : `Can't move ${base}: ${move.reason}.`;
  if (move.how === "disabled") return `Can't move ${base}: ${move.reason}`;
  return null;
}
