import {
  computeLocalMatrix,
  type PopkornPlayer,
  parse,
  type SceneNode,
} from "@popkorn/player";
import {
  Circle,
  Hand,
  Minus,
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
import { toast } from "sonner";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import {
  boxOutline,
  canClose,
  dragBox,
  type PenPoint,
  penD,
  penRule,
  shapeRule,
  snapAngle,
  textRule,
} from "@/components/edit/create";
import {
  type LayerAction,
  runLayerAction,
  runSetAction,
} from "@/components/edit/layer-ops";
import { livePose } from "@/components/edit/live-values";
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
  resizeCursor,
  resizeDrag,
  rotateDrag,
  toDOMMatrix,
} from "@/components/edit/manipulate";
import { PathEditor } from "@/components/edit/path-editor";
import {
  ancestorKeys,
  countNodes,
  nodeAtKey,
  ruleSelector,
  type Selection,
  selectionAt,
} from "@/components/edit/scene-keys";
import {
  boxQuad,
  childKeys,
  clickScope,
  clickTarget,
  deeperTarget,
  marqueeSelection,
  moveDelta,
  quadsTouch,
  rectQuad,
  toggleIn,
  topmost,
  unionBox,
} from "@/components/edit/select-logic";
import {
  type Box as SnapBox,
  type SnapGuide,
  snapTargets,
} from "@/components/edit/snap";
import { TextEditor } from "@/components/edit/text-editor";
import {
  FIT_VIEW,
  type View,
  viewTransform,
  zoomAt,
  zoomToRect,
} from "@/components/edit/view";
import { type DockTool, isTyping, ToolDock } from "@/components/ui/tool-dock";
import {
  addRule,
  describeMovability,
  describeRule,
  duplicateRule,
  type Frame,
  type Handling,
  type Movability,
  moveElement,
  moveElements,
  type Pt,
  resizeElement,
  rotateElement,
  rotationPivot,
  ruleResolver,
  type SourceEditResult,
  uniqueId,
} from "@/lib/source-edits";

type Tool = "select" | "hand" | "rect" | "ellipse" | "line" | "pen" | "text";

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
      { id: "line", label: "Line", icon: Minus, shortcut: "L" },
    ],
  },
  { id: "pen", label: "Pen", icon: PenTool, shortcut: "P" },
  { id: "text", label: "Text", icon: Type, shortcut: "T" },
];

const CREATES = new Set<Tool>(["rect", "ellipse", "line", "pen", "text"]);

/** Client px around an outline that still picks it, so strokes and thin lines can be selected. */
const HIT_TOLERANCE = 4;

/** The in-canvas editors (path points, text content); null compiles double-click editing out. */
const EDITORS: {
  path: typeof PathEditor;
  text: typeof TextEditor;
} | null = { path: PathEditor, text: TextEditor };

/** A node open in an in-canvas editor. */
interface Editing {
  kind: "path" | "text";
  key: string;
}

/** The editor a node type opens on double-click, if any. */
const editorFor = (type: string | undefined): Editing["kind"] | null =>
  type === "path" ? "path" : type === "text" ? "text" : null;

/** Client ↔ scene affines, probed through the root ("@" maps into scene space). */
function sceneMap(
  p: PopkornPlayer | null,
  area: Element | null,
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
  /** Shift held: segments and handles snap to 15° steps. */
  shift: boolean;
}

/** Pointer travel (client px) below which a press is a click, not a drag. */
const DRAG_SLOP = 3;
/** Client px a handle's hit area reaches outside the box edge. */
const REACH = 8;
/** Client px of each corner's rotate zone, beyond the resize reach. */
const ROTATE_ZONE = 18;
/** Boxes narrower than this (client px) keep their handles outside. */
const SMALL_BOX = 16;
/** Client px within which a move snaps to sibling and stage edges. */
const SNAP_TOLERANCE = 5;
/** Padding (client px) around the selection for zoom to selection. */
const ZOOM_PAD = 40;
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;

const SIDES = ["top", "middle", "bottom"];
const ENDS = ["left", "centre", "right"];
const HANDLES: (Handle & { label: string })[] = (
  [
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
  ] as const
).map(([hx, hy]) => ({
  hx,
  hy,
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
  /** Alt held now: resize from the centre. */
  alt: boolean;
  /** Cmd/Ctrl held now: snapping suspended. */
  mod: boolean;
  /** Alt was held at the press: the move drags a copy. */
  copy: boolean;
  /** The dragged box and its snap targets (client), collected once when a move starts. */
  snap: { box: SnapBox; targets: SnapBox[] } | null;
  started: boolean;
  handle?: Handle;
}

const dragAt = (
  e: { pointerId: number; clientX: number; clientY: number },
  kind: DragKind,
  mods: {
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
  },
  handle?: Handle,
): Drag => ({
  kind,
  id: e.pointerId,
  x0: e.clientX,
  y0: e.clientY,
  x: e.clientX,
  y: e.clientY,
  shift: mods.shiftKey,
  alt: mods.altKey,
  mod: mods.metaKey || mods.ctrlKey,
  copy: kind === "move" && mods.altKey,
  snap: null,
  started: false,
  handle,
});

// NOTE: only moves snap; resize snapping would run the dragged handle through snapMove in the same way.

/** A node a move writes: its rule, shape type, node key and how the move lands. */
interface Mover {
  base: string;
  type: string;
  key: string;
  move: Handling;
}

/** A preview transform on one node (parent space). */
type Preview = { key: string; m: Affine };

/** A primary-button drag that starts on empty canvas (or with Cmd/Ctrl) and selects what it touches. */
interface Marquee {
  id: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
  started: boolean;
  /** Cmd/Ctrl at the press: candidates are the deepest shapes. */
  deep: boolean;
  shift: boolean;
  /** The selection at drag start, for Shift toggling. */
  base: Selection[];
  /** Candidate nodes and their quads, collected once when the marquee starts. */
  cands: { key: string; quad: Pt[] }[];
  hits: string[];
  /** What the overlay outlines: the hits, or with Shift the start set toggled by them. */
  shown: string[];
}

/** A Line drag's end point (client); Shift turns it to 45° steps. */
const lineEnd = (c: {
  x0: number;
  y0: number;
  x: number;
  y: number;
  shift: boolean;
}): Pt =>
  c.shift ? snapAngle({ x: c.x0, y: c.y0 }, c, 45) : { x: c.x, y: c.y };

const parentKey = (key: string) => {
  const keys = ancestorKeys(key);
  return keys[keys.length - 2] ?? key;
};

const multiOf = (l: { selected: Selection[] }) => l.selected.length > 1;

/** The selected node's animated values, when the edit will be keyed at the playhead. */
const poseOf = (l: {
  keyed: boolean;
  sceneRoot: SceneNode | null | undefined;
  selKey: string | null;
}) => {
  const n =
    l.keyed && l.sceneRoot && l.selKey && nodeAtKey(l.sceneRoot, l.selKey);
  return n ? livePose(n as SceneNode) : undefined;
};

const writable = (h: Handling | undefined) =>
  !!h &&
  (h.how === "geometry" ||
    h.how === "transform" ||
    h.how === "wrapper" ||
    (h.how === "wrap" && !h.refusal));

/** Refuses every gesture while a non-default state is picked. */
// NOTE: writing gestures into the state block is possible, but its transform would then block Default's moves.
function locked(m: Movability | null, state: string | null): Movability | null {
  if (!m || !state) return m;
  const h = {
    how: "disabled",
    reason: `State is ${state}; set it to Default to move it, or edit this state's values in the inspector`,
  } as const;
  return { move: h, scale: h, rotate: h };
}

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
  selected,
  onSelect,
  onSelectMany,
  source,
  sceneRoot,
  onEdit,
  autoKey = false,
  lockedState = null,
}: {
  player: PopkornPlayer | null;
  /** The canvas area: receives pointer input, holds the overlay. */
  areaRef: RefObject<HTMLDivElement | null>;
  /** The player's wrapper, which the view transform moves. */
  wrapperRef: RefObject<HTMLDivElement | null>;
  /** The primary (last clicked) node of `selected`. */
  selection: Selection | null;
  /** The whole selection, primary last. */
  selected: Selection[];
  onSelect: (selection: Selection | null) => void;
  onSelectMany: (selected: Selection[]) => void;
  source: string;
  sceneRoot: SceneNode | null;
  /** Applies a canvas edit; without it the handles are hidden. */
  onEdit?: OnEdit;
  /** Edits of a single selection become keyframes at the playhead. */
  autoKey?: boolean;
  /** The picked non-default state: moves, resizes and rotates are refused while it shows. */
  lockedState?: string | null;
}) {
  const [tool, setTool] = useState<Tool>("select");
  const [dragging, setDragging] = useState<DragKind | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const selPoly = useRef<SVGPolygonElement>(null);
  const hoverPoly = useRef<SVGPolygonElement>(null);
  const stagePoly = useRef<SVGPolygonElement>(null);
  const outlinePath = useRef<SVGPathElement>(null);
  const marqueePoly = useRef<SVGPolygonElement>(null);
  const ghostPoly = useRef<SVGPolygonElement>(null);
  const penPathRef = useRef<SVGPathElement>(null);
  const penStartRef = useRef<SVGCircleElement>(null);
  const guidePath = useRef<SVGPathElement>(null);
  const handlesRef = useRef<HTMLFieldSetElement>(null);
  const handleEls = useRef<(HTMLButtonElement | null)[]>([]);
  const zoneEls = useRef<(HTMLDivElement | null)[]>([]);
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
  // A repeat copy or symbol part writes the rule that draws it.
  const resolve = useMemo(() => ruleResolver(source), [source]);
  const label = selection?.selector.replace(/:state\(.*$/, "") ?? "";
  const base = resolve(label);
  // NOTE: auto-key keys a node's own rule only (app.tsx passes the label), so a repeat copy or symbol part edits statically.
  const keyed = autoKey && selected.length === 1 && base === label;
  // The stage in scene units; the player's default when :root sets no size.
  const stage = useMemo(() => {
    try {
      const c = parse(source).canvas;
      return { w: c?.width ?? 400, h: c?.height ?? 300 };
    } catch {
      return null;
    }
  }, [source]);
  const movability = useMemo(
    () =>
      onEdit && base
        ? locked(describeMovability(source, base, type, keyed), lockedState)
        : null,
    [onEdit, source, base, type, keyed, lockedState],
  );
  const multi = selected.length > 1;
  const selKeys = selected
    .map((s) => s.key ?? player?.getNodeKey(s.id) ?? null)
    .filter((k): k is string => k !== null);
  const selSig = selKeys.join(" ");
  const multiSig = multi ? selected.map((s) => s.selector).join(" ") : "";
  // One mover for a single selection; for a set, each topmost node with its own movability.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the selection signatures
  const movers = useMemo((): Mover[] => {
    if (!onEdit) return [];
    if (!multi)
      return selKey && movability
        ? [{ base, type, key: selKey, move: movability.move }]
        : [];
    if (!sceneRoot) return [];
    return topmost(selKeys).flatMap((k) => {
      const n = nodeAtKey(sceneRoot, k) as SceneNode | null;
      const s = selected.find((x) => (x.key ?? player?.getNodeKey(x.id)) === k);
      if (!n || !s) return [];
      const b = resolve(s.selector.replace(/:state\(.*$/, ""));
      const t = n.shapeData.type ?? "group";
      const mv = locked(describeMovability(source, b, t), lockedState);
      return mv ? [{ base: b, type: t, key: k, move: mv.move }] : [];
    });
  }, [
    onEdit,
    multi,
    selKey,
    movability,
    base,
    type,
    sceneRoot,
    selSig,
    multiSig,
    source,
    lockedState,
  ]);
  // The drag notice's wording, and whether the outline takes the symbol colour.
  const shared = useMemo(() => {
    if (!sceneRoot || !base) return { notice: null, symbol: false };
    const count = countNodes(
      sceneRoot,
      (n) => resolve(ruleSelector(n)) === base,
    );
    const info = describeRule(source, base);
    const s = count === 1 ? "" : "s";
    return {
      notice: info?.hasRepeat
        ? `Editing ${count} ${count === 1 ? "copy" : "copies"} of ${base}`
        : count > 1 || info?.isSymbol
          ? `Editing ${base}, used by ${count} element${s}`
          : null,
      symbol: !!info?.isSymbol,
    };
  }, [sceneRoot, source, base, resolve]);
  const symbolTint = shared.symbol || !!selection?.symbol;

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
    keyed,
    stage,
    onEdit,
    drag: null as Drag | null,
    create: null as {
      kind: "rect" | "ellipse" | "line";
      id: number;
      x0: number;
      y0: number;
      x: number;
      y: number;
      shift: boolean;
      alt: boolean;
    } | null,
    pen: null as Pen | null,
    selection,
    selected,
    selKeys,
    movers,
    onSelectMany,
    marquee: null as Marquee | null,
    pending: null as Pt[] | null,
    /** A write has not been rebuilt yet, so the nodes still show the old source. */
    stale: null as object | null,
    nudge: { at: 0, run: 0 },
    /** The preview transforms this layer has set on the player (parent space). */
    preview: null as Preview[] | null,
    /** An arrow-key run not yet written: per moved rule, the node it previews on and the summed delta; `skipped` can't move. */
    nudging: null as {
      sig: string;
      items: {
        base: string;
        type: string;
        key: string;
        dx: number;
        dy: number;
      }[];
      skipped: string[];
    } | null,
    /** Arrow keys held down now. */
    arrows: new Set<string>(),
    editing: null as Editing | null,
    /** A just-created element that opens in its editor once it has a key. */
    editNext: null as { kind: Editing["kind"]; id: string } | null,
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
    keyed,
    stage,
    onEdit,
    selection,
    selected,
    selKeys,
    movers,
    onSelectMany,
    editing,
  });

  /** Show `pv` as the player's preview transforms; skips unchanged frames. */
  const setPreview = useCallback((pv: Preview[] | null) => {
    const l = live.current;
    const p = l.player;
    const was = l.preview;
    const next = pv?.length ? pv : null;
    if (
      !p ||
      was === next ||
      (was &&
        next &&
        was.length === next.length &&
        was.every(
          (w, i) =>
            w.key === next[i].key && w.m.every((v, j) => v === next[i].m[j]),
        ))
    )
      return;
    for (const w of was ?? [])
      if (!next?.some((n) => n.key === w.key))
        p.setPreviewTransform(w.key, null);
    for (const n of next ?? []) p.setPreviewTransform(n.key, toDOMMatrix(n.m));
    l.preview = next;
  }, []);

  const measure = useCallback(():
    | (Measure & { node: SceneNode; frame: Frame })
    | null => {
    const { player: p, selKey: key, sceneRoot: root } = live.current;
    const n = root && key ? (nodeAtKey(root, key) as SceneNode | null) : null;
    if (!n || !key || !p) return null;
    // Measured without the drag preview, so a gesture's base stays the committed pose.
    const pv = n.previewTransform;
    n.previewTransform = null;
    try {
      const quad = p.getNodeQuad(key);
      if (!quad) return null;
      const par = quad.map((c) => p.pointToNodeParent(key, c.x, c.y));
      // Three probes off the box, so a flat box (a straight line) still maps.
      const probes: [Pt, Pt, Pt] = [
        quad[0],
        { x: quad[0].x + 100, y: quad[0].y },
        { x: quad[0].x, y: quad[0].y + 100 },
      ];
      const pp = probes.map((c) => p.pointToNodeParent(key, c.x, c.y));
      if (par.some((c) => !c) || pp.some((c) => !c)) return null;
      const toClient = affineFrom3(pp as [Pt, Pt, Pt], probes);
      if (!toClient) return null;
      const m = measureQuad(
        quad,
        par as Pt[],
        fromMatrix(computeLocalMatrix(n)),
        toClient,
      );
      return m && { ...m, node: n, frame: frameOf(n, m.box) };
    } finally {
      n.previewTransform = pv;
    }
  }, []);

  /** What a drag shows (previews on the nodes the edit writes, or a ghost outline in client px for a copy), snap guides, and the edit it writes on release (`select`: the copies to select; `skipped`: nodes that couldn't move). */
  const gesture = useCallback(
    (
      d: Drag,
    ): {
      ghost: Pt[] | null;
      preview: Preview[] | null;
      guides?: SnapGuide[];
      edit: () => SourceEditResult & { select?: string[]; skipped?: string[] };
    } | null => {
      const l = live.current;
      const p = l.player;
      const key = l.selKey;
      if (!p || !key) return null;
      const { source: src, base: sel, type: ty } = l;
      if (d.kind === "move") {
        const ms = l.movers.filter((m) => writable(m.move));
        const refused = l.movers
          .filter((m) => !writable(m.move))
          .map((m) => m.base);
        if (!ms.length) return null;
        const targets = ms.map((m) =>
          m.move.how === "wrapper" ? parentKey(m.key) : m.key,
        );
        const { dx, dy, guides } = moveDelta(d, SNAP_TOLERANCE);
        // The copies don't exist until the edit lands, so they get a ghost and the originals stay put.
        const quads = d.copy ? ms.map((m) => p.getNodeQuad(m.key)) : null;
        const box =
          quads && !quads.some((q) => !q) && unionBox(quads as Pt[][]);
        const ghostQ = quads?.length === 1 ? quads[0] : box && boxQuad(box);
        const previews: Preview[] = [];
        if (!d.copy)
          for (const t of targets) {
            const a0 = p.pointToNodeParent(t, d.x0, d.y0);
            const b0 = p.pointToNodeParent(t, d.x0 + dx, d.y0 + dy);
            if (!a0 || !b0) return null;
            previews.push({
              key: t,
              m: [1, 0, 0, 1, b0.x - a0.x, b0.y - a0.y],
            });
          }
        if (d.copy && !ghostQ) return null;
        return {
          ghost: ghostQ
            ? ghostQ.map((c) => ({ x: c.x + dx, y: c.y + dy }))
            : null,
          preview: d.copy ? null : previews,
          guides,
          edit: () => {
            const skipped = [...refused];
            const items: {
              selector: string;
              type: string;
              dx: number;
              dy: number;
            }[] = [];
            let s0 = src;
            const select: string[] = [];
            let firstError: SourceEditResult | null = null;
            for (const [i, m] of ms.entries()) {
              const h = m.move;
              const target = targets[i];
              const tn = l.sceneRoot && nodeAtKey(l.sceneRoot, target);
              let r: SourceEditResult | null = null;
              const a = p.pointToNodeParent(target, d.x0, d.y0);
              const b = p.pointToNodeParent(target, d.x0 + dx, d.y0 + dy);
              if (
                h.how === "wrapper" &&
                (!tn || ruleSelector(tn) !== h.selector)
              )
                r = {
                  ok: false,
                  error: `${h.selector} is not the parent here`,
                };
              else if (!a || !b)
                r = { ok: false, error: "element is not on screen" };
              else if (!d.copy)
                items.push({
                  selector: m.base,
                  type: m.type,
                  dx: b.x - a.x,
                  dy: b.y - a.y,
                });
              else {
                // The copy sits beside the original, so it shares the parent space the delta is in.
                const dup = duplicateRule(
                  s0,
                  h.how === "wrapper" ? h.selector : m.base,
                );
                const id = dup.ok && dup.ids?.get(m.base.slice(1));
                if (!dup.ok || !id)
                  r = dup.ok
                    ? { ok: false, error: `${m.base} can't be copied` }
                    : dup;
                else {
                  s0 = dup.source;
                  select.push(id);
                  items.push({
                    selector: `#${id}`,
                    type: m.type,
                    dx: b.x - a.x,
                    dy: b.y - a.y,
                  });
                }
              }
              if (r) {
                firstError ??= r;
                skipped.push(m.base);
              }
            }
            // A single node keeps the single-node edit and its error wording.
            if (!multiOf(l)) {
              if (firstError) return firstError;
              const it = items[0];
              const moved = moveElement(
                s0,
                it.selector,
                it.type,
                it.dx,
                it.dy,
                d.copy ? undefined : poseOf(l),
              );
              return moved.ok && d.copy ? { ...moved, select } : moved;
            }
            if (!items.length)
              return (
                firstError ?? { ok: false, error: "nothing here can be moved" }
              );
            const moved = moveElements(s0, items);
            if (!moved.ok) return moved;
            for (const k of moved.skipped ?? []) skipped.push(k.selector);
            return { ...moved, select: d.copy ? select : undefined, skipped };
          },
        };
      }
      const m = measure();
      if (!m) return null;
      const frame = m.frame;
      if (d.kind === "resize" && d.handle) {
        const r = resizeDrag(
          m,
          d.handle,
          { x: d.x - d.x0, y: d.y - d.y0 },
          d.shift || ty === "circle",
          d.alt,
        );
        // NOTE: a geometry resize (width, rx, ...) previews as a scale, so the stroke scales until the edit lands.
        return {
          ghost: null,
          preview: [{ key, m: r.preview }],
          edit: () => resizeElement(src, sel, ty, frame, r, poseOf(l)),
        };
      }
      const a = p.pointToNodeParent(key, d.x0, d.y0);
      const b = p.pointToNodeParent(key, d.x, d.y);
      const pivot = rotationPivot(src, sel, ty, frame);
      // Through a wrapper the angle is the wrapper's (0 for one the edit makes); the preview stays on the element.
      const how = l.movability?.rotate.how;
      const wn =
        how === "wrapper" && l.sceneRoot
          ? (nodeAtKey(l.sceneRoot, parentKey(key)) as SceneNode | null)
          : null;
      const wrap = wn ? frameOf(wn, m.box) : undefined;
      const from = wrap ? wrap.rotate : how === "wrap" ? 0 : frame.rotate;
      const r = a && b && rotateDrag(m, pivot, a, b, from, d.shift);
      if (!r || (how === "wrapper" && !wrap)) return null;
      return {
        ghost: null,
        preview: [{ key, m: r.preview }],
        edit: () =>
          rotateElement(src, sel, ty, frame, r.target, poseOf(l), wrap),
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
        in: p.in && toC(p.in),
      }));
      const f = (p: Pt) => `${p.x - r.left} ${p.y - r.top}`;
      const last = pen.points[pen.points.length - 1];
      const hover =
        pen.hover && pen.shift
          ? toC(snapAngle(last, apply(m.toScene, pen.hover)))
          : pen.hover;
      const band = !pen.drag && hover ? ` L${f(hover)}` : "";
      path.setAttribute("d", penD(pts, false, f) + band);
      dot.setAttribute("cx", String(pts[0].x - r.left));
      dot.setAttribute("cy", String(pts[0].y - r.top));
      dot.setAttribute("r", canClose(pen.points) ? "5" : "3");
    },
    [areaRef],
  );

  // Writes the outlines and positions the handles from the current frame; no React state per frame.
  const draw = useCallback(() => {
    const svg = svgRef.current;
    const l = live.current;
    const { player: p, selKey: sk, hoverKey: hk } = l;
    if (!svg) return;
    const g = l.drag?.started ? gesture(l.drag) : null;
    // The preview goes first so the selection box below reads the moved pose.
    if (l.drag?.started) setPreview(g?.preview ?? null);
    // All layout reads happen before the first write, so no write forces a reflow mid-frame.
    const r = svg.getBoundingClientRect();
    const mq = l.marquee?.started ? l.marquee : null;
    // A set (or a marquee's live hits) draws each node's outline and one box around them all.
    const many = mq ? mq.shown : l.selected.length > 1 ? l.selKeys : null;
    const outlines =
      (many?.map((k) => p?.getNodeQuad(k)).filter((q) => !!q) as
        | Pt[][]
        | undefined) ?? [];
    const union = many && !mq ? unionBox(outlines) : null;
    const selQ = many
      ? union && boxQuad(union)
      : sk
        ? p?.getNodeQuad(sk)
        : null;
    const hovQ = hk && hk !== sk ? p?.getNodeQuad(hk) : null;
    const cr = l.create;
    const ghost = l.drag?.started
      ? g?.ghost
      : cr && Math.hypot(cr.x - cr.x0, cr.y - cr.y0) > DRAG_SLOP
        ? cr.kind === "line"
          ? [{ x: cr.x0, y: cr.y0 }, lineEnd(cr)]
          : boxOutline(
              dragBox({ x: cr.x0, y: cr.y0 }, cr, cr.shift, cr.alt),
              cr.kind === "ellipse",
            )
        : l.pending;
    const guides = (g?.guides ?? [])
      .map((s) =>
        s.axis === "x"
          ? `M${s.at - r.left} ${s.from - r.top}V${s.to - r.top}`
          : `M${s.from - r.left} ${s.at - r.top}H${s.to - r.left}`,
      )
      .join("");
    const fmt = (q: Pt[] | null | undefined) =>
      q ? q.map((c) => `${c.x - r.left},${c.y - r.top}`).join(" ") : "";
    const sel = fmt(selQ);
    // Unchanged frames (paused, no pan/zoom) skip the DOM writes.
    const set = (el: SVGPolygonElement | null, v: string) => {
      if (el && el.getAttribute("points") !== v) el.setAttribute("points", v);
    };
    drawPen(r);
    set(selPoly.current, sel);
    set(
      marqueePoly.current,
      fmt(mq && rectQuad({ x: mq.x0, y: mq.y0 }, { x: mq.x, y: mq.y })),
    );
    const op = outlinePath.current;
    const od = outlines.map((q) => `M${fmt(q)}Z`).join("");
    if (op && op.getAttribute("d") !== od) op.setAttribute("d", od);
    set(hoverPoly.current, fmt(hovQ));
    const sm = l.stage && sceneMap(p, svg);
    set(
      stagePoly.current,
      fmt(
        sm &&
          l.stage &&
          [
            { x: 0, y: 0 },
            { x: l.stage.w, y: 0 },
            { x: l.stage.w, y: l.stage.h },
            { x: 0, y: l.stage.h },
          ].map((c) => apply(sm.toClient, c)),
      ),
    );
    set(ghostPoly.current, fmt(ghost));
    const gp = guidePath.current;
    if (gp && gp.getAttribute("d") !== guides) gp.setAttribute("d", guides);

    const box = handlesRef.current;
    if (!box) return;
    const quad =
      (!l.drag?.started || g?.preview) && !l.pending && !l.editing && !many
        ? selQ
        : null;
    const display = quad ? "" : "none";
    if (box.style.display !== display) box.style.display = display;
    if (!quad || box.dataset.at === sel) return;
    box.dataset.at = sel;
    // Handles are laid out in the box's own frame: u along the top edge, v down the left edge (client px).
    const [q0, q1, , q3] = quad;
    const w = Math.hypot(q1.x - q0.x, q1.y - q0.y);
    const h = Math.hypot(q3.x - q0.x, q3.y - q0.y);
    let u = w > 1e-6 ? { x: (q1.x - q0.x) / w, y: (q1.y - q0.y) / w } : null;
    let v = h > 1e-6 ? { x: (q3.x - q0.x) / h, y: (q3.y - q0.y) / h } : null;
    if (!u && !v) {
      u = { x: 1, y: 0 };
      v = { x: 0, y: 1 };
    } else if (!v) v = { x: -u!.y, y: u!.x };
    else if (!u) u = { x: v.y, y: -v.x };
    const U = u!;
    const V = v!;
    const short = Math.min(w, h);
    const small = short < SMALL_BOX;
    const inside = small ? 0 : Math.min(REACH, short / 4);
    const out = small ? 6 : 0;
    // Hit span along one axis: an edge reaches REACH out and `inside` in; the middle strip runs between the corners.
    const span = (c: number, len: number): [number, number] =>
      c === 0
        ? [inside, Math.max(inside, len - inside)]
        : c > 0
          ? [len - inside, len + REACH]
          : [-REACH, inside];
    const dotAt = (c: number, len: number) =>
      c === 0 ? len / 2 : c > 0 ? len + out : -out;
    const mat = `matrix(${U.x},${U.y},${V.x},${V.y},${q0.x - r.left},${q0.y - r.top})`;
    const place = (el: HTMLElement, [x0, x1]: number[], [y0, y1]: number[]) => {
      el.style.transform = `${mat} translate(${x0}px,${y0}px)`;
      el.style.width = `${x1 - x0}px`;
      el.style.height = `${y1 - y0}px`;
    };
    HANDLES.forEach((hd, i) => {
      const el = handleEls.current[i];
      if (!el) return;
      // An edge handle that only resizes a flat axis would cover a line's body and do nothing.
      const flat = (hd.hx === 0 && h < 1e-3) || (hd.hy === 0 && w < 1e-3);
      el.style.display = flat ? "none" : "";
      const sx = span(hd.hx, w);
      const sy = span(hd.hy, h);
      place(el, sx, sy);
      const dot = el.firstElementChild as HTMLElement | null;
      if (dot) {
        dot.style.left = `${dotAt(hd.hx, w) - sx[0]}px`;
        dot.style.top = `${dotAt(hd.hy, h) - sy[0]}px`;
      }
      if (el.getAttribute("aria-disabled") !== "true")
        el.style.cursor = resizeCursor(
          hd.hx * U.x + hd.hy * V.x,
          hd.hx * U.y + hd.hy * V.y,
        );
    });
    CORNERS.forEach(([cx, cy], i) => {
      const el = zoneEls.current[i];
      const zone = (c: number, len: number) =>
        c > 0 ? [len, len + REACH + ROTATE_ZONE] : [-REACH - ROTATE_ZONE, 0];
      if (el) place(el, zone(cx, w), zone(cy, h));
    });
    // Rotate knob: off the top edge, along the outward normal.
    const knob = handleEls.current[HANDLES.length];
    if (knob) {
      const top = { x: q0.x + (U.x * w) / 2, y: q0.y + (U.y * w) / 2 };
      knob.style.left = `${top.x - V.x * 24 - r.left}px`;
      knob.style.top = `${top.y - V.y * 24 - r.top}px`;
    }
  }, [gesture, drawPen, setPreview]);

  // Runs while something is selected, hovered or dragged; one last draw clears the outlines.
  const kick = useCallback(() => {
    if (raf.current) return;
    const tick = () => {
      draw();
      const l = live.current;
      raf.current =
        l.selKey ||
        l.selKeys.length ||
        l.hoverKey ||
        l.drag ||
        l.marquee ||
        l.pending ||
        l.create ||
        l.pen
          ? requestAnimationFrame(tick)
          : 0;
    };
    raf.current = requestAnimationFrame(tick);
  }, [draw]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: restart the loop when the selection changes
  useEffect(() => kick(), [selKey, selSig, kick]);

  // A rebuild drops every preview; an unwritten arrow run shows again on the new scene.
  useEffect(() => {
    if (!player) return;
    const onReady = () => {
      const l = live.current;
      l.preview = null;
      const n = l.nudging;
      if (n)
        setPreview(
          n.items.map((i) => ({ key: i.key, m: [1, 0, 0, 1, i.dx, i.dy] })),
        );
    };
    player.addEventListener("popkorn:ready", onReady);
    return () => player.removeEventListener("popkorn:ready", onReady);
  }, [player, setPreview]);

  /** Apply a canvas edit (later edits in the same event see its source); the ghost stays up until the rebuilt scene is ready. */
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
      if (changed && r.ok) l.source = r.source;
      if (changed && l.player) {
        const tok = {};
        l.stale = tok;
        const fresh = () => {
          if (l.stale === tok) l.stale = null;
        };
        l.player.addEventListener("popkorn:ready", fresh, { once: true });
        setTimeout(fresh, 2000);
      }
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

  /** A committed preview stays until the rebuild drops it; nothing written clears it now, no rebuild within 2s clears it then. */
  const settlePreview = useCallback(
    (wrote: boolean) => {
      const l = live.current;
      const pv = l.preview;
      if (!wrote) return setPreview(null);
      setTimeout(() => {
        if (l.preview === pv) setPreview(null);
      }, 2000);
    },
    [setPreview],
  );

  /** Write the pending arrow-key run as one edit. */
  const flushNudge = useCallback(() => {
    const l = live.current;
    const n = l.nudging;
    if (!n) return;
    l.nudging = null;
    const [one] = n.items;
    const r: ReturnType<typeof moveElements> =
      n.items.length === 1 && !n.skipped.length
        ? moveElement(l.source, one.base, one.type, one.dx, one.dy, poseOf(l))
        : moveElements(
            l.source,
            n.items.map((i) => ({ ...i, selector: i.base })),
          );
    const wrote = write(r, "position", null, `nudge:${n.sig}:${l.nudge.run}`);
    settlePreview(wrote);
    const extra = r.ok ? r.skipped : undefined;
    const skipped = [...n.skipped, ...(extra ?? []).map((x) => x.selector)];
    if (wrote && skipped.length) toastSkipped(skipped);
  }, [write, settlePreview]);

  // An arrow run belongs to the elements it started on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: flush when the selection changes
  useEffect(() => flushNudge(), [selSig, flushNudge]);

  // The editor closes when its node is deselected or gone, or for a tool that has nothing to do with it.
  useEffect(() => {
    if (!editing) return;
    const n = sceneRoot && nodeAtKey(sceneRoot, editing.key);
    const related =
      tool === "select" ||
      tool === "hand" ||
      tool === (editing.kind === "path" ? "pen" : "text");
    if (
      selKey !== editing.key ||
      multi ||
      !related ||
      editorFor(n?.shapeData?.type) !== editing.kind
    )
      setEditing(null);
  }, [editing, selKey, multi, tool, sceneRoot]);

  // A text just placed opens in the text editor once the rebuilt scene gives it a key.
  useEffect(() => {
    const next = live.current.editNext;
    if (!next || !selKey || selection?.id !== next.id) return;
    live.current.editNext = null;
    setEditing({ kind: next.kind, key: selKey });
  }, [selKey, selection]);

  /** Append a new element, select it and return to the Select tool. */
  const place = useCallback(
    (
      text: string,
      id: string,
      ghost: Pt[] | null,
      focus?: Selection["focus"],
    ) => {
      const l = live.current;
      if (!write(addRule(l.source, text), "the scene", ghost)) return false;
      l.onSelect({
        selector: `#${id}`,
        id,
        key: null,
        ...(focus && { focus }),
      });
      setTool("select");
      return true;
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

  /** True zoom (client px per scene unit) at view scale 1, so the readout and bounds are in real percent. */
  const fitZoom = useCallback(() => {
    const m = sceneMap(live.current.player, areaRef.current);
    const z =
      m && Math.hypot(m.toClient[0], m.toClient[2]) / view.current.scale;
    return z && Number.isFinite(z) ? z : 1;
  }, [areaRef]);

  const applyView = useCallback(
    (next: View) => {
      const zoomed = next.scale !== view.current.scale;
      const fit = fitZoom();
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
        readoutRef.current.textContent = `${Math.round(next.scale * fit * 100)}%`;
      kick();
    },
    [wrapperRef, kick, fitZoom],
  );

  // The readout tracks the scene's real size, which is known once the player is ready.
  useEffect(() => {
    if (!player) return;
    const sync = () => applyView(view.current);
    sync();
    player.addEventListener("popkorn:ready", sync);
    return () => player.removeEventListener("popkorn:ready", sync);
  }, [player, applyView]);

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
    flushNudge();
    // Switching tools drops an unfinished pen path.
    if (tool !== "pen" && live.current.pen) {
      live.current.pen = null;
      kick();
    }
  }, [tool, syncCursor, flushNudge]);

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
      live.current.space ||
      e.currentTarget.getAttribute("aria-disabled") === "true"
    )
      return;
    e.preventDefault();
    area.setPointerCapture(e.pointerId);
    live.current.drag = dragAt(e, kind, e, handle);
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
    // Handle and editor hit areas cover the outline, so pan and zoom must still start there.
    const onHandles = (e: Event) => {
      const t = e.composedPath()[0];
      return (
        t instanceof Node &&
        (!!handlesRef.current?.contains(t) || !!editorRef.current?.contains(t))
      );
    };
    const onEditor = (e: Event) => {
      const t = e.composedPath()[0];
      return t instanceof Node && !!editorRef.current?.contains(t);
    };
    const hitAt = (e: { clientX: number; clientY: number } & Event) =>
      onSurface(e)
        ? (live.current.player?.hitTestAt(e.clientX, e.clientY, {
            tolerance: HIT_TOLERANCE,
          }) ?? null)
        : null;
    /** Open the in-canvas editor for a hit path or text node; false when it has none. */
    const openEditor = (
      hit: { selector: string; id: string; key: string } | null,
      only?: Editing["kind"],
    ) => {
      const l = live.current;
      if (!hit || !l.onEdit || !EDITORS || !l.sceneRoot) return false;
      const kind = editorFor(
        (nodeAtKey(l.sceneRoot, hit.key) as SceneNode | null)?.shapeData.type,
      );
      if (!kind || (only && kind !== only)) return false;
      l.onSelect({ selector: hit.selector, id: hit.id, key: hit.key });
      setEditing({ kind, key: hit.key });
      return true;
    };
    const setHover = (key: string | null) => {
      if (live.current.hoverKey === key) return;
      live.current.hoverKey = key;
      kick();
    };
    // Last hover point, for the Alt copy cursor.
    let pointer: Pt | null = null;
    let copyCursor = false;
    /** A copy cursor while Alt is held over a draggable selection. */
    const altCursor = (alt: boolean) => {
      const l = live.current;
      const at = pointer;
      const on =
        alt &&
        !!at &&
        !l.drag &&
        l.tool === "select" &&
        !l.space &&
        !!l.onEdit &&
        l.movers.some((m) => {
          const q = writable(m.move) && l.player?.getNodeQuad(m.key);
          return !!q && inQuad(q, at);
        });
      if (on === copyCursor) return;
      copyCursor = on;
      if (on) area.style.cursor = "copy";
      else syncCursor();
    };
    const endDrag = () => {
      const l = live.current;
      if (l.drag && area.hasPointerCapture(l.drag.id))
        area.releasePointerCapture(l.drag.id);
      l.drag = null;
      copyCursor = false;
      setDragging(null);
      syncCursor();
      kick();
    };
    /** Snap boxes for a move: the moved nodes' union box against their siblings and the stage, collected once per drag. */
    const snapFor = (): Drag["snap"] => {
      const l = live.current;
      const p = l.player;
      const ms = l.movers.filter((m) => writable(m.move));
      const moving = ms.map((m) => p?.getNodeQuad(m.key));
      const root = l.sceneRoot;
      if (!p || !ms.length || moving.some((q) => !q) || !root) return null;
      const targets = new Set(
        ms.map((m) => (m.move.how === "wrapper" ? parentKey(m.key) : m.key)),
      );
      const quads: Pt[][] = [];
      for (const pk of new Set([...targets].map(parentKey)))
        nodeAtKey(root, pk)?.children.forEach((_, i) => {
          const k = pk === "@" ? `@${i}` : `${pk}.${i}`;
          const q = !targets.has(k) && p.getNodeQuad(k);
          if (q) quads.push(q);
        });
      const m = sceneMap(p, area);
      if (m) {
        let canvas: { width?: number; height?: number } | undefined;
        try {
          canvas = parse(l.source).canvas;
        } catch {}
        // The player's default stage when :root sets no size.
        const w = canvas?.width ?? 400;
        const h = canvas?.height ?? 300;
        quads.push(
          [
            { x: 0, y: 0 },
            { x: w, y: 0 },
            { x: w, y: h },
            { x: 0, y: h },
          ].map((c) => apply(m.toClient, c)),
        );
      }
      const box = unionBox(moving as Pt[][]);
      return box ? { box, targets: snapTargets(quads) } : null;
    };
    /** Pull the last pen anchor's handle to (x, y); Alt splits it from the incoming one, Shift snaps 15°. */
    const penHandle = (x: number, y: number, alt: boolean) => {
      const pen = live.current.pen;
      const pd = pen?.drag;
      const m = pd && sceneMap(live.current.player, area);
      if (!pen || !pd || !m || Math.hypot(x - pd.x0, y - pd.y0) <= DRAG_SLOP)
        return;
      const pt = pen.points[pen.points.length - 1];
      if (alt && !pt.in)
        pt.in = pt.out
          ? { x: 2 * pt.x - pt.out.x, y: 2 * pt.y - pt.out.y }
          : { x: pt.x, y: pt.y };
      const to = apply(m.toScene, { x, y });
      pt.out = pen.shift ? snapAngle(pt, to) : to;
    };
    /** Modifier changes apply mid-gesture, even without pointer movement. */
    const syncMods = (e: KeyboardEvent) => {
      const l = live.current;
      if (l.drag)
        Object.assign(l.drag, {
          shift: e.shiftKey,
          alt: e.altKey,
          mod: e.metaKey || e.ctrlKey,
        });
      if (l.create)
        Object.assign(l.create, { shift: e.shiftKey, alt: e.altKey });
      if (l.marquee) {
        l.marquee.shift = e.shiftKey;
        marqueeShown(l.marquee);
      }
      if (l.pen) {
        l.pen.shift = e.shiftKey;
        if (l.pen.hover) penHandle(l.pen.hover.x, l.pen.hover.y, e.altKey);
      }
      altCursor(e.altKey);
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
      const onHandle = onHandles(e);
      if (!onSurface(e) && !onEmpty(e) && !onHandle) return;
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
      if (e.button !== 0 || onHandle) return;
      if (CREATES.has(l.tool)) {
        if (l.onEdit) createDown(e);
        return;
      }
      down = { x: e.clientX, y: e.clientY };
      const mod = e.metaKey || e.ctrlKey;
      const hit = hitAt(e);
      const target = hit && clickTarget(hit.key, l.selKey, mod, l.selKeys);
      // A press inside the selected box (the set's union box, or on a selected line, whose box is flat) may become a move; under the slop it stays a click.
      const quads = l.selKeys.map((k) => l.player?.getNodeQuad(k));
      const box =
        quads.length > 1 && !quads.some((q) => !q)
          ? unionBox(quads as Pt[][])
          : null;
      const inside =
        (box
          ? inQuad(boxQuad(box), down)
          : !!quads[0] && inQuad(quads[0], down)) ||
        (!!target && l.selKeys.includes(target));
      if (mod || (!target && !inside)) {
        // Empty canvas, or Cmd/Ctrl anywhere: a drag past the slop draws a marquee.
        l.marquee = {
          id: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          x: e.clientX,
          y: e.clientY,
          started: false,
          deep: mod,
          shift: e.shiftKey,
          base: l.selected,
          cands: [],
          hits: [],
          shown: [],
        };
        return;
      }
      if (
        l.tool === "select" &&
        l.onEdit &&
        !l.editing &&
        l.movers.some((m) => writable(m.move)) &&
        inside
      )
        l.drag = dragAt(e, "move", e);
    };
    /** Candidates at the current click depth (the primary's parent scope), or every leaf shape with Cmd/Ctrl. */
    const marqueeCands = (deep: boolean): Marquee["cands"] => {
      const l = live.current;
      const p = l.player;
      const root = l.sceneRoot;
      if (!p || !root) return [];
      const out: Marquee["cands"] = [];
      const add = (k: string) => {
        const q = p.getNodeQuad(k);
        if (q) out.push({ key: k, quad: q });
      };
      const walk = (n: SceneNode, k: string) =>
        n.children.forEach((c, i) => {
          const ck = k === "@" ? `@${i}` : `${k}.${i}`;
          if (c.children.length) walk(c, ck);
          else add(ck);
        });
      if (deep) walk(root, "@");
      else {
        const scope = clickScope(l.selKey);
        childKeys(scope, nodeAtKey(root, scope)?.children.length ?? 0).forEach(
          add,
        );
      }
      return out;
    };
    const endMarquee = () => {
      const l = live.current;
      const mq = l.marquee;
      if (mq && area.hasPointerCapture(mq.id))
        area.releasePointerCapture(mq.id);
      l.marquee = null;
      kick();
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
        Object.assign(c, {
          x: e.clientX,
          y: e.clientY,
          shift: e.shiftKey,
          alt: e.altKey,
        });
        return;
      }
      if (l.pen) {
        l.pen.hover = { x: e.clientX, y: e.clientY };
        l.pen.shift = e.shiftKey;
        if (e.pointerId === l.pen.drag?.id)
          penHandle(e.clientX, e.clientY, e.altKey);
        return;
      }
      const mq = l.marquee;
      // A release that never reached the area leaves an unstarted marquee behind.
      if (mq && !mq.started && e.buttons === 0) l.marquee = null;
      else if (mq && e.pointerId === mq.id) {
        Object.assign(mq, { x: e.clientX, y: e.clientY, shift: e.shiftKey });
        if (!mq.started && Math.hypot(mq.x - mq.x0, mq.y - mq.y0) > DRAG_SLOP) {
          mq.started = true;
          mq.cands = marqueeCands(mq.deep);
          if (!area.hasPointerCapture(mq.id)) area.setPointerCapture(mq.id);
          setHover(null);
          kick();
        }
        if (mq.started) {
          const rect = rectQuad({ x: mq.x0, y: mq.y0 }, { x: mq.x, y: mq.y });
          mq.hits = mq.cands
            .filter((c) => quadsTouch(c.quad, rect))
            .map((c) => c.key);
          marqueeShown(mq);
        }
        return;
      }
      const d = l.drag;
      if (d && e.pointerId === d.id) {
        Object.assign(d, {
          x: e.clientX,
          y: e.clientY,
          shift: e.shiftKey,
          alt: e.altKey,
          mod: e.metaKey || e.ctrlKey,
        });
        // A drag right after a write (a flushed nudge) waits for the rebuild, so it measures the written pose.
        if (
          !d.started &&
          !l.stale &&
          Math.hypot(d.x - d.x0, d.y - d.y0) > DRAG_SLOP
        ) {
          d.started = true;
          if (d.kind === "move") d.snap = snapFor();
          if (!area.hasPointerCapture(d.id)) area.setPointerCapture(d.id);
          setHover(null);
          setDragging(d.kind);
          if (d.copy) area.style.cursor = "copy";
          kick();
        }
        return;
      }
      pointer = { x: e.clientX, y: e.clientY };
      altCursor(e.altKey);
      if (l.tool === "select" && !l.space) {
        const hit = hitAt(e);
        setHover(
          hit &&
            clickTarget(hit.key, l.selKey, e.metaKey || e.ctrlKey, l.selKeys),
        );
      }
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
      const mq = l.marquee;
      if (mq && e.pointerId === mq.id) {
        endMarquee();
        if (mq.started) {
          down = null;
          const root = l.sceneRoot;
          const hits = root
            ? mq.hits.flatMap((k) => selectionAt(root, k) ?? [])
            : [];
          l.onSelectMany(marqueeSelection(mq.base, hits, e.shiftKey));
          return;
        }
      }
      const d = l.drag;
      if (d && e.pointerId === d.id) {
        if (d.started) {
          Object.assign(d, {
            x: e.clientX,
            y: e.clientY,
            shift: e.shiftKey,
            alt: e.altKey,
            mod: e.metaKey || e.ctrlKey,
          });
          const g = gesture(d);
          endDrag();
          down = null;
          setPreview(g?.preview ?? null);
          if (!g) return;
          const r = g.edit();
          if (r.ok && r.skipped?.length) toastSkipped(r.skipped);
          const wrote = write(
            r,
            d.copy
              ? "the copy"
              : d.kind === "move"
                ? "position"
                : d.kind === "resize"
                  ? "size"
                  : "rotation",
            g.ghost,
          );
          settlePreview(wrote);
          const copies = (r.ok && r.select) || [];
          if (wrote && copies.length === 1)
            l.onSelect({ selector: `#${copies[0]}`, id: copies[0], key: null });
          else if (wrote && copies.length)
            l.onSelectMany(
              copies.map((id) => ({ selector: `#${id}`, id, key: null })),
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
      const target =
        hit &&
        clickTarget(hit.key, l.selKey, e.metaKey || e.ctrlKey, l.selKeys);
      const s =
        hit && target === hit.key
          ? { selector: hit.selector, id: hit.id, key: hit.key }
          : target && l.sceneRoot
            ? selectionAt(l.sceneRoot, target)
            : null;
      // Shift toggles the clicked node in the set; a Shift-click on empty canvas keeps it.
      if (e.shiftKey) {
        if (s) l.onSelectMany(toggleIn(l.selected, s));
      } else l.onSelect(s);
    };
    const onCancel = (e: PointerEvent) => {
      const l = live.current;
      if (l.drag?.id === e.pointerId) {
        endDrag();
        setPreview(null);
      }
      if (l.create?.id === e.pointerId) l.create = null;
      if (l.pen?.drag?.id === e.pointerId) l.pen.drag = null;
      if (l.marquee?.id === e.pointerId) endMarquee();
      kick();
    };

    /** Rectangle/Ellipse/Line start a drag; Text places on click; Pen adds an anchor. A Pen or Text click on an existing path or text edits it instead. */
    const createDown = (e: PointerEvent) => {
      const l = live.current;
      e.preventDefault();
      if (
        (l.tool === "text" || (l.tool === "pen" && !l.pen)) &&
        openEditor(hitAt(e), l.tool === "pen" ? "path" : "text")
      )
        return;
      if (l.editing) setEditing(null);
      if (l.tool === "rect" || l.tool === "ellipse" || l.tool === "line") {
        area.setPointerCapture(e.pointerId);
        l.create = {
          kind: l.tool,
          id: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          x: e.clientX,
          y: e.clientY,
          shift: e.shiftKey,
          alt: e.altKey,
        };
        kick();
        return;
      }
      const m = sceneMap(l.player, area);
      if (!m) return;
      let at = apply(m.toScene, { x: e.clientX, y: e.clientY });
      if (l.tool === "text") {
        const id = uniqueId(l.source, "text");
        // With the text editor available the new text opens in it; otherwise the inspector's field takes focus.
        if (place(textRule(id, at), id, null, EDITORS ? undefined : "content"))
          l.editNext = EDITORS && { kind: "text", id };
        return;
      }
      l.pen ??= {
        points: [],
        drag: null,
        last: null,
        hover: null,
        shift: false,
      };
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
        if (canClose(pen.points)) finishPen(true);
        else if (pen.points.length > 1) finishPen(false);
        return;
      }
      const prevPt = pen.points[pen.points.length - 1];
      if (prevPt && e.shiftKey) at = snapAngle(prevPt, at);
      pen.shift = e.shiftKey;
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
      if (c.kind === "line") {
        const a = { x: c.x0, y: c.y0 };
        const b = lineEnd({
          ...c,
          x: e.clientX,
          y: e.clientY,
          shift: e.shiftKey,
        });
        if (!moved) return;
        const id = uniqueId(l.source, "line");
        place(
          penRule(id, [apply(m.toScene, a), apply(m.toScene, b)], false),
          id,
          [a, b],
        );
        return;
      }
      const box = dragBox(
        apply(m.toScene, { x: c.x0, y: c.y0 }),
        moved ? apply(m.toScene, { x: e.clientX, y: e.clientY }) : null,
        e.shiftKey,
        e.altKey,
      );
      if (box.width < 1 || box.height < 1) return;
      const id = uniqueId(l.source, c.kind);
      place(
        shapeRule(c.kind, id, box),
        id,
        boxOutline(box, c.kind === "ellipse").map((p) => apply(m.toClient, p)),
      );
    };
    /** Select tool only: double-click selects one level deeper under the pointer; on a selected path or text it edits its points or content in place. */
    const onDblClick = (e: MouseEvent) => {
      const l = live.current;
      if (l.tool !== "select" || l.space || onEditor(e)) return;
      const hit = hitAt(e);
      if (!hit) return;
      const deeper = deeperTarget(hit.key, l.selKey);
      if (deeper) {
        const s =
          deeper === hit.key
            ? { selector: hit.selector, id: hit.id, key: hit.key }
            : l.sceneRoot && selectionAt(l.sceneRoot, deeper);
        if (s) l.onSelect(s);
      } else if (hit.key === l.selKey) openEditor(hit);
    };
    const onLeave = () => {
      pointer = null;
      altCursor(false);
      setHover(null);
    };
    // Wheel and pinch input accumulates and applies once per frame.
    const wheel = { zoom: 1, cx: 0, cy: 0, dx: 0, dy: 0, raf: 0 };
    const flushWheel = () => {
      wheel.raf = 0;
      const v = view.current;
      let next = { ...v, x: v.x + wheel.dx, y: v.y + wheel.dy };
      if (wheel.zoom !== 1) {
        // The wrapper's untransformed origin doesn't move with the view.
        const r = wrapper.getBoundingClientRect();
        next = zoomAt(
          next,
          wheel.cx - (r.left - v.x),
          wheel.cy - (r.top - v.y),
          wheel.zoom,
          fitZoom(),
        );
      }
      wheel.zoom = 1;
      wheel.dx = 0;
      wheel.dy = 0;
      applyView(next);
    };
    const onWheel = (e: WheelEvent) => {
      if (!onSurface(e) && !onEmpty(e) && !onHandles(e)) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) {
        // Trackpad pinch arrives as a ctrl+wheel.
        const dy = Math.max(-50, Math.min(50, e.deltaY * unit));
        wheel.zoom *= Math.exp(-dy * 0.01);
        wheel.cx = e.clientX;
        wheel.cy = e.clientY;
      } else {
        wheel.dx -= e.deltaX * unit;
        wheel.dy -= e.deltaY * unit;
      }
      wheel.raf ||= requestAnimationFrame(flushWheel);
    };
    /** Shift+0 actual size, Shift+1 fit, Shift+2 the selection, Cmd/Ctrl +/- step about the viewport centre. */
    const zoomKey = (code: string) => {
      const v = view.current;
      const a = area.getBoundingClientRect();
      const w = wrapper.getBoundingClientRect();
      const ox = w.left - v.x;
      const oy = w.top - v.y;
      const cx = a.left + a.width / 2 - ox;
      const cy = a.top + a.height / 2 - oy;
      const fit = fitZoom();
      if (code === "Digit1") return applyView(FIT_VIEW);
      if (code === "Digit0")
        return applyView(zoomAt(v, cx, cy, 1 / (fit * v.scale), fit));
      if (code === "Digit2") {
        const l = live.current;
        const b = unionBox(
          l.selKeys
            .map((k) => l.player?.getNodeQuad(k))
            .filter((q) => !!q) as Pt[][],
        );
        if (b)
          applyView(
            zoomToRect(
              v,
              {
                x: a.left - ox,
                y: a.top - oy,
                width: a.width,
                height: a.height,
              },
              {
                x: b.minX - ox,
                y: b.minY - oy,
                width: b.maxX - b.minX,
                height: b.maxY - b.minY,
              },
              ZOOM_PAD,
              fit,
            ),
          );
        return;
      }
      const into = code === "Equal" || code === "NumpadAdd";
      applyView(zoomAt(v, cx, cy, into ? 1.25 : 1 / 1.25, fit));
    };
    /** Arrow keys: 1 scene unit (Shift 10), written in the parent space of whatever each move writes. */
    const nudge = (dx: number, dy: number) => {
      const l = live.current;
      const p = l.player;
      const ms = l.movers.filter((m) => writable(m.move));
      if (!p || !ms.length || !l.onEdit) return;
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
      const fromScene = toScene && invert(toScene);
      if (!fromScene) return;
      const steps: {
        base: string;
        type: string;
        key: string;
        dx: number;
        dy: number;
      }[] = [];
      for (const m of ms) {
        const target = m.move.how === "wrapper" ? parentKey(m.key) : m.key;
        const toTarget = map(target);
        if (!toTarget) return;
        const delta = applyLinear(compose(toTarget, fromScene), {
          x: dx,
          y: dy,
        });
        steps.push({
          base: m.base,
          type: m.type,
          key: target,
          dx: delta.x,
          dy: delta.y,
        });
      }
      const now = performance.now();
      if (now - l.nudge.at > 1000) l.nudge.run++;
      l.nudge.at = now;
      const sig = steps.map((s) => s.base).join(",");
      const keys = steps.map((s) => s.key).join(",");
      if (
        l.nudging &&
        (l.nudging.sig !== sig ||
          l.nudging.items.map((i) => i.key).join(",") !== keys)
      )
        flushNudge();
      l.nudging ??= {
        sig,
        items: steps.map((s) => ({ ...s, dx: 0, dy: 0 })),
        skipped: l.movers.filter((m) => !writable(m.move)).map((m) => m.base),
      };
      l.nudging.items.forEach((it, i) => {
        it.dx += steps[i].dx;
        it.dy += steps[i].dy;
      });
      setPreview(
        l.nudging.items.map((i) => ({
          key: i.key,
          m: [1, 0, 0, 1, i.dx, i.dy],
        })),
      );
    };
    const ARROWS: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const onKeyDown = (e: KeyboardEvent) => {
      syncMods(e);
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
      if (e.key === "Escape" && live.current.marquee) {
        e.preventDefault();
        endMarquee();
        down = null;
        return;
      }
      if (e.key === "Escape" && live.current.drag) {
        e.preventDefault();
        endDrag();
        setPreview(null);
        return;
      }
      if (isTyping(e) || e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (live.current.editing) setEditing(null);
        else live.current.onSelect(null);
        return;
      }
      const focus = document.activeElement;
      const l = live.current;
      const mod = e.metaKey || e.ctrlKey;
      if (
        !e.altKey &&
        ((e.shiftKey && !mod && /^Digit[012]$/.test(e.code)) ||
          (mod && /^(?:Equal|Minus|NumpadAdd|NumpadSubtract)$/.test(e.code)))
      ) {
        // Also stops the browser's own page zoom on Cmd/Ctrl +/-.
        e.preventDefault();
        zoomKey(e.code);
        return;
      }
      // Select all: every candidate a plain marquee would take, at the current click depth.
      if (
        mod &&
        !e.altKey &&
        !e.shiftKey &&
        e.code === "KeyA" &&
        l.tool === "select" &&
        !l.editing &&
        !l.pen &&
        l.sceneRoot &&
        (!focus || focus === document.body || area.contains(focus))
      ) {
        e.preventDefault();
        const root = l.sceneRoot;
        l.onSelectMany(
          marqueeCands(false).flatMap((c) => selectionAt(root, c.key) ?? []),
        );
        return;
      }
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
      else if (mod && !e.altKey && e.code === "KeyG")
        action = { kind: e.shiftKey ? "ungroup" : "group" };
      if (action && l.selection && l.onEdit && !l.pen && !l.editing) {
        // Also stops the browser's own Cmd+[ (back) and Cmd+G (find next).
        e.preventDefault();
        // Reorder is single-node only; a set deletes or groups as one edit.
        if (multiOf(l)) {
          if (action.kind === "delete" || action.kind === "group")
            runSetAction(
              {
                source: l.source,
                player: l.player,
                onEdit: l.onEdit,
                onSelect: l.onSelect,
                onSelectMany: l.onSelectMany,
              },
              l.selected,
              action.kind,
            );
        } else if (l.selection.selector !== "root")
          runLayerAction(
            {
              source: l.source,
              player: l.player,
              onEdit: l.onEdit,
              onSelect: l.onSelect,
              onSelectMany: l.onSelectMany,
            },
            l.selection,
            action,
          );
        return;
      }
      const arrow = ARROWS[e.key];
      if (
        arrow &&
        !l.editing &&
        live.current.onEdit &&
        live.current.movers.some((m) => writable(m.move)) &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        (!focus ||
          focus === document.body ||
          focus === area ||
          handlesRef.current?.contains(focus))
      ) {
        e.preventDefault();
        l.arrows.add(e.key);
        const step = e.shiftKey ? 10 : 1;
        nudge(arrow[0] * step, arrow[1] * step);
        return;
      }
      if (
        e.code === "Space" &&
        (!focus || focus === document.body || focus === area) &&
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
      syncMods(e);
      if (e.code === "Space") releaseSpace();
      const arrows = live.current.arrows;
      if (arrows.delete(e.key) && !arrows.size) flushNudge();
    };
    const releaseSpace = () => {
      if (!live.current.space) return;
      live.current.space = false;
      syncCursor();
    };
    const onBlur = () => {
      endMarquee();
      releaseSpace();
      live.current.arrows.clear();
      flushNudge();
    };
    // Anything but an arrow or a modifier writes a pending arrow run first; capture runs before the app's undo.
    const flushOnKey = (e: KeyboardEvent) => {
      if (!ARROWS[e.key] && !/^(?:Shift|Alt|Meta|Control)$/.test(e.key))
        flushNudge();
    };

    area.addEventListener("pointerdown", onDown);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onCancel);
    area.addEventListener("pointerleave", onLeave);
    area.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", flushOnKey, true);
    window.addEventListener("pointerdown", flushNudge, true);
    area.addEventListener("dblclick", onDblClick);
    return () => {
      cancelAnimationFrame(wheel.raf);
      area.removeEventListener("pointerdown", onDown);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onCancel);
      area.removeEventListener("pointerleave", onLeave);
      area.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", flushOnKey, true);
      window.removeEventListener("pointerdown", flushNudge, true);
      area.removeEventListener("dblclick", onDblClick);
    };
  }, [
    areaRef,
    wrapperRef,
    applyView,
    fitZoom,
    kick,
    syncCursor,
    gesture,
    write,
    place,
    finishPen,
    setPreview,
    settlePreview,
    flushNudge,
  ]);

  // Leaving edit mode resets the view.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const area = areaRef.current;
    const l = live.current;
    // Focusable from script only, so an in-canvas editor can hand focus back to the canvas.
    if (area) {
      area.tabIndex = -1;
      area.style.outline = "none";
    }
    return () => {
      if (area) {
        area.removeAttribute("tabindex");
        area.style.outline = "";
      }
      flushNudge();
      l.player?.clearPreviewTransforms();
      l.preview = null;
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      clearTimeout(resizeTimer.current);
      if (wrapper) wrapper.style.transform = "";
      if (area) area.style.cursor = "";
      // Shrink a zoomed backing store back to the unscaled size.
      l.player?.resize();
    };
  }, [wrapperRef, areaRef, flushNudge]);

  // NOTE: a set gets no resize/rotate handles; a group transform around the union box would add them.
  const showHandles =
    tool === "select" && !!movability && !!selKey && !editing && !multi;
  const Editor = editing && EDITORS?.[editing.kind];
  const area = areaRef.current;
  const scaleOff =
    movability && !writable(movability.scale)
      ? reasonOf(movability.scale)
      : null;
  const rotateOff =
    movability && !writable(movability.rotate)
      ? reasonOf(movability.rotate)
      : null;
  const notice = multi
    ? null
    : noticeFor(base, movability?.move, dragging, shared.notice);

  // Handle cursors are written per frame; a change in what's allowed forces the next layout.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-lay out when the gates change
  useEffect(() => {
    if (handlesRef.current) delete handlesRef.current.dataset.at;
    kick();
  }, [scaleOff, rotateOff, kick]);

  return (
    <>
      <svg
        ref={svgRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 size-full overflow-visible"
      >
        <polygon
          ref={stagePoly}
          className="fill-none stroke-foreground/25"
          strokeWidth={1}
        />
        <polygon
          ref={hoverPoly}
          className="fill-none stroke-sky-400/70"
          strokeWidth={1}
        />
        <path
          ref={outlinePath}
          className="fill-none stroke-sky-400/80"
          strokeWidth={1}
        />
        <polygon
          ref={marqueePoly}
          className="fill-sky-400/10 stroke-sky-400"
          strokeWidth={1}
        />
        <polygon
          ref={selPoly}
          className={
            symbolTint && !multi
              ? "fill-violet-400/5 stroke-violet-400"
              : "fill-sky-400/5 stroke-sky-400"
          }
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
        <path
          ref={guidePath}
          className="fill-none stroke-pink-500"
          strokeWidth={1}
        />
      </svg>
      {showHandles && (
        <fieldset
          ref={handlesRef}
          aria-label={`Transform ${base}`}
          className="pointer-events-none absolute inset-0 z-20 m-0 min-w-0 border-0 p-0"
        >
          {/* Corner rotate zones sit under the resize handles; the knob is their accessible twin. */}
          {CORNERS.map(([cx, cy], i) => (
            <div
              key={`${cx}${cy}`}
              ref={(el) => {
                zoneEls.current[i] = el;
              }}
              aria-hidden="true"
              aria-disabled={rotateOff ? true : undefined}
              onPointerDown={(e) => beginHandle(e, "rotate")}
              style={{ cursor: rotateOff ? "not-allowed" : "grab" }}
              className="pointer-events-auto absolute top-0 left-0 origin-top-left"
            />
          ))}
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
                  : "Drag to resize (Shift keeps the aspect ratio, Alt resizes from the centre)"
              }
              onPointerDown={(e) => beginHandle(e, "resize", h)}
              style={scaleOff ? { cursor: "not-allowed" } : undefined}
              className="group pointer-events-auto absolute top-0 left-0 origin-top-left focus-visible:outline-none"
            >
              <span className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-sky-400 bg-background group-focus-visible:ring-2 group-focus-visible:ring-ring group-aria-disabled:border-muted-foreground/60 group-aria-disabled:bg-muted" />
            </button>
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
      {Editor && player && area && onEdit && selection && (
        <div
          ref={editorRef}
          className="pointer-events-none absolute inset-0 z-20"
        >
          <Editor
            player={player}
            source={source}
            selection={selection}
            area={area}
            onEdit={onEdit}
            onExit={() => setEditing(null)}
          />
        </div>
      )}
      <div
        data-tour="tools"
        className="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2"
      >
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
        </div>
      )}
    </>
  );
}

/** Keys the marquee overlay outlines: its hits, or with Shift the start set toggled by them. */
function marqueeShown(mq: Marquee): void {
  if (!mq.shift) {
    mq.shown = mq.hits;
    return;
  }
  const start = mq.base.map((s) => s.key).filter((k) => k !== null);
  mq.shown = [
    ...start.filter((k) => !mq.hits.includes(k)),
    ...mq.hits.filter((k) => !start.includes(k)),
  ];
}

/** One toast naming the nodes a set operation left out. */
const toastSkipped = (names: string[]) =>
  toast.warning(`Skipped ${names.join(", ")}`, {
    description: "These can't be moved here; select one alone to see why.",
  });

const reasonOf = (h: Handling) =>
  h.how === "disabled" || h.how === "wrap" ? h.reason : "";

/** The status line over the canvas: shared-rule wording while dragging, else why a move writes elsewhere or not at all. */
function noticeFor(
  base: string,
  move: Handling | undefined,
  dragging: DragKind | null,
  sharedNotice: string | null,
): string | null {
  if (dragging && sharedNotice) return sharedNotice;
  if (!move || dragging) return null;
  if (move.how === "wrap" && move.refusal)
    return `Can't move ${base}: ${move.reason}, and it can't be wrapped: ${move.refusal}`;
  if (move.how === "disabled") return `Can't move ${base}: ${move.reason}`;
  return null;
}
