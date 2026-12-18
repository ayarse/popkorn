// In-canvas text editing: a transparent textarea laid over a text node, writing `content` live.

import {
  buildSceneGraph,
  type PopkornPlayer,
  parse,
  type Quad,
  type SceneNode,
  type ShapeData,
} from "@popkorn/player";
import { type JSX, useEffect, useRef, useState } from "react";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import { useFrameCommit } from "@/components/edit/fields";
import {
  findKey,
  nodeAtKey,
  type Selection,
  type TreeNode,
} from "@/components/edit/scene-keys";
import { cssString, lastValue, nextGesture } from "@/components/edit/values";
import { getDeclarations, setDeclarations } from "@/lib/source-edits";

export interface CanvasEditorProps {
  player: PopkornPlayer;
  source: string;
  selection: Selection;
  area: HTMLElement;
  onEdit: OnEdit;
  onExit: () => void;
}

type TextData = Extract<ShapeData, { type: "text" }>;

/** A CSS string literal that parses back to exactly `text`. */
export const contentLiteral = (text: string): string =>
  cssString(text.replace(/\\/g, "\\\\"));

/** CSS `matrix()` args taking a w×h local box onto `quad`, relative to client point (ox, oy). */
export function quadMatrix(
  quad: Quad,
  w: number,
  h: number,
  ox: number,
  oy: number,
): number[] | null {
  const [tl, tr, , bl] = quad;
  if (!(h > 0)) return null;
  const c = (bl.x - tl.x) / h;
  const d = (bl.y - tl.y) / h;
  // Empty text has no width: take the y axis turned -90° (no skew or squash).
  const [a, b] = w > 1e-6 ? [(tr.x - tl.x) / w, (tr.y - tl.y) / w] : [d, -c];
  const m = [a, b, c, d, tl.x - ox, tl.y - oy];
  return m.every(Number.isFinite) ? m : null;
}

/** The text the content declaration holds, or null when it is not a plain string (var(), calc()…). */
function editableText(source: string, selector: string): string | null {
  const raw = lastValue(getDeclarations(source, selector) ?? [], "content");
  if (raw === undefined) return "";
  if (!/^(["'])[\s\S]*\1$/.test(raw)) return null;
  const v = parse(`#t { content: ${raw}; }`).rules[0]?.declarations[0]?.value;
  return v?.type === "string" ? v.value : null;
}

function textNode(root: SceneNode, sel: Selection): TextData | null {
  let n = sel.key ? (nodeAtKey(root, sel.key) as SceneNode | null) : null;
  if (!n || n.id !== sel.id) {
    const k = findKey(root, (t: TreeNode) => t.id === sel.id);
    n = k ? (nodeAtKey(root, k) as SceneNode | null) : null;
  }
  return n?.shapeData.type === "text" ? n.shapeData : null;
}

let scratch: CanvasRenderingContext2D | null | undefined;
const fontOf = (t: TextData) =>
  `${t.fontStyle} ${t.fontWeight} ${t.fontSize}px ${t.fontFamily}`;
const lineHeight = (t: TextData) =>
  t.lineHeight > 0 ? t.lineHeight : t.fontSize * 1.2;

// NOTE: capitalize is measured uncased; the player's word rules would widen the box slightly.
const cased = (s: string, t: TextData) =>
  t.textTransform === "uppercase"
    ? s.toUpperCase()
    : t.textTransform === "lowercase"
      ? s.toLowerCase()
      : s;

/** Widest line in scene px, the way the player's measureText sizes a text box. */
function textWidth(t: TextData, text: string): number {
  scratch ??= document.createElement("canvas").getContext("2d");
  if (!scratch) return 0;
  scratch.font = fontOf(t);
  let w = 0;
  for (const line of cased(text, t).split("\n"))
    w = Math.max(
      w,
      scratch.measureText(line).width +
        Math.max(0, line.length - 1) * t.letterSpacing,
    );
  return w;
}

/** Shift from the CSS line-box top to where the canvas puts the first line (baseline at fontSize). */
function baselineShift(t: TextData): number {
  scratch ??= document.createElement("canvas").getContext("2d");
  if (!scratch) return 0;
  scratch.font = fontOf(t);
  const m = scratch.measureText("M");
  const asc = m.fontBoundingBoxAscent ?? t.fontSize * 0.8;
  const desc = m.fontBoundingBoxDescent ?? t.fontSize * 0.2;
  return t.fontSize - ((lineHeight(t) - asc - desc) / 2 + asc);
}

const ALIGN = { start: "left", middle: "center", end: "right" } as const;

export function TextEditor({
  player,
  source,
  selection,
  area,
  onEdit,
  onExit,
}: CanvasEditorProps): JSX.Element {
  const [initial] = useState(() => editableText(source, selection.selector));
  const [style] = useState(() =>
    textNode(buildSceneGraph(parse(source)), selection),
  );
  const [coalesceKey] = useState(
    () => `${selection.selector}:content:${nextGesture()}`,
  );
  const boxRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const exitRef = useRef<(refocus: boolean) => void>(() => {});

  const { schedule, flush } = useFrameCommit((v, k) => {
    if (v === null) return;
    const r = setDeclarations(sourceRef.current, selection.selector, {
      content: contentLiteral(v),
    });
    if (
      commitEdit(r, {
        current: sourceRef.current,
        what: "text",
        player,
        onEdit,
        coalesceKey: k,
      }) &&
      r.ok
    )
      sourceRef.current = r.source;
  });

  // One exit path: write the last value, hand focus back, leave once.
  const done = useRef(false);
  exitRef.current = (refocus) => {
    if (done.current) return;
    done.current = true;
    flush();
    if (refocus) area.focus({ preventScroll: true });
    onExit();
  };

  const editable = initial !== null && style !== null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: one editing session per mount
  useEffect(() => {
    const exit = (refocus: boolean) => exitRef.current(refocus);
    const field = fieldRef.current;
    if (!editable || !field) {
      // Read-only notice: any key or primary click leaves.
      const onKey = (e: KeyboardEvent) => {
        e.stopPropagation();
        e.preventDefault();
        exit(true);
      };
      const onDown = (e: PointerEvent) => e.button === 0 && exit(false);
      window.addEventListener("keydown", onKey, true);
      document.addEventListener("pointerdown", onDown, true);
      return () => {
        window.removeEventListener("keydown", onKey, true);
        document.removeEventListener("pointerdown", onDown, true);
      };
    }

    const ref = selection.key ?? selection.id;
    let t = style as TextData;
    // Box the player is drawing now (its content trails the field by one write).
    let shownW = textWidth(t, t.content);
    let shownH =
      (t.content.split("\n").length - 1) * lineHeight(t) + t.fontSize;
    let ox = 0;
    let oy = 0;
    const pad = 2 + Math.abs(t.letterSpacing);

    const layout = () => {
      const lh = lineHeight(t);
      const w = textWidth(t, field.value);
      const shift =
        t.anchor === "middle"
          ? (shownW - w) / 2
          : t.anchor === "end"
            ? shownW - w
            : 0;
      ox = shift - pad;
      oy = baselineShift(t);
      Object.assign(field.style, {
        width: `${w + 2 * pad}px`,
        height: `${field.value.split("\n").length * lh}px`,
        padding: `0 ${pad}px`,
        font: fontOf(t),
        lineHeight: `${lh}px`,
        letterSpacing: `${t.letterSpacing}px`,
        textAlign: ALIGN[t.anchor],
        textTransform: t.textTransform,
      });
    };

    const onReady = (e: Event) => {
      const root = (e as CustomEvent<{ sceneRoot: SceneNode }>).detail
        ?.sceneRoot;
      const next = root && textNode(root, selection);
      if (!next) return;
      t = next;
      shownW = textWidth(t, t.content);
      shownH = (t.content.split("\n").length - 1) * lineHeight(t) + t.fontSize;
      layout();
    };

    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const quad = player.getNodeQuad(ref);
      const box = boxRef.current?.getBoundingClientRect();
      // Mid-rebuild or hidden: keep the last placement.
      const m =
        quad && box && quadMatrix(quad, shownW, shownH, box.left, box.top);
      if (!m) return;
      field.style.transform = `matrix(${m.join(",")}) translate(${ox}px, ${oy}px)`;
      if (field.style.visibility === "visible") return;
      field.style.visibility = "visible";
      // A hidden field can't take focus, so it is focused once placed.
      field.focus({ preventScroll: true });
      field.select();
    };

    const stop = (e: Event) => e.stopPropagation();
    const onKey = (e: KeyboardEvent) => {
      // Native, on the field, so canvas/app shortcuts on window never see typing.
      e.stopPropagation();
      if (e.isComposing) return;
      if (
        e.key === "Escape" ||
        (e.key === "Enter" && (e.metaKey || e.ctrlKey))
      ) {
        e.preventDefault();
        exit(true);
      }
    };
    const onInput = () => {
      layout();
      schedule(field.value, coalesceKey);
    };
    const onPress = (e: PointerEvent) => e.button === 0 && e.stopPropagation();
    const onOutside = (e: PointerEvent) => {
      if (e.button !== 0 || e.target === field) return;
      exit(e.target instanceof Node && area.contains(e.target));
    };

    layout();
    frame = requestAnimationFrame(tick);
    field.addEventListener("keydown", onKey);
    field.addEventListener("keyup", stop);
    field.addEventListener("keypress", stop);
    field.addEventListener("input", onInput);
    field.addEventListener("pointerdown", onPress);
    document.addEventListener("pointerdown", onOutside, true);
    player.addEventListener("popkorn:ready", onReady);
    return () => {
      cancelAnimationFrame(frame);
      field.removeEventListener("keydown", onKey);
      field.removeEventListener("keyup", stop);
      field.removeEventListener("keypress", stop);
      field.removeEventListener("input", onInput);
      field.removeEventListener("pointerdown", onPress);
      document.removeEventListener("pointerdown", onOutside, true);
      player.removeEventListener("popkorn:ready", onReady);
    };
  }, []);

  return (
    <div
      ref={boxRef}
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {editable ? (
        <textarea
          ref={fieldRef}
          defaultValue={initial}
          aria-label={`Text of ${selection.id}`}
          wrap="off"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          rows={1}
          style={{ visibility: "hidden", whiteSpace: "pre" }}
          className="pointer-events-auto absolute top-0 left-0 m-0 origin-top-left resize-none overflow-hidden rounded-none border-0 bg-transparent text-transparent caret-sky-400 outline-none selection:bg-sky-400/30"
        />
      ) : (
        <div
          role="status"
          className="absolute top-14 left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-md border border-amber-500/30 bg-popover/95 px-2.5 py-1.5 text-[11px] text-amber-500 shadow-md backdrop-blur-md"
        >
          <span className="truncate">
            {style
              ? "This text comes from a variable or expression; edit it in the inspector."
              : "This element isn't plain text."}
          </span>
        </div>
      )}
    </div>
  );
}
