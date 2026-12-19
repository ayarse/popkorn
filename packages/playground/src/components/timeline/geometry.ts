import type {
  TimelineAnimation,
  TimelineAnimationProperty,
  TimelineTrack,
  TimingFunction,
} from "@popkorn/player";
import { ruleSelector } from "@/components/edit/scene-keys";
import type { KeyableProperty } from "@/lib/timeline-edits";
import { snapMs } from "./scale";
import type { Clock } from "./use-player-timeline";

// Pure geometry / label helpers for the timeline rows (no React).

/** Fixed width (px) of the sticky-left label column, shared by ruler + rows. */
export const LABEL_W = 168;
/** Trailing slack (px) so the last pill/tick isn't flush against the edge. */
export const LANE_PAD = 48;
/** Shortest duration (ms) a trim can leave. */
export const MIN_DURATION = 10;

export type Keyframe = TimelineAnimationProperty["keyframes"][number];
export type MachineState = {
  machine: string;
  state: string;
  entryTime: number;
};

export type LaneHandler = (e: React.PointerEvent<HTMLDivElement>) => void;

/** Identifies one diamond: layer row, animation, property row, stop offset. */
export interface KfRef {
  layer: number;
  anim: string;
  property: string;
  offset: number;
}

export const sameKf = (a: KfRef | null, b: KfRef): boolean =>
  !!a &&
  a.layer === b.layer &&
  a.anim === b.anim &&
  a.property === b.property &&
  Math.abs(a.offset - b.offset) < 1e-4;

/** A stop's raw source text, as `readKeyframe` returns it. */
export interface KfSource {
  property: string;
  value: string;
  easing: string | null;
}

/** Edit-mode keying from a layer row's + menu. */
export interface KeyCtx {
  /** Playhead time (ms). */
  time: () => number;
  /** Properties `selector` can key, or why it can't be keyed here. */
  keyable: (selector: string) => KeyableProperty[] | string;
  addKey: (
    selector: string,
    property: string,
    value: string,
    timeMs: number,
  ) => void;
}

/** Shared view context threaded to the (memoized) row components. */
export interface TimelineCtx {
  ppm: number;
  displayEnd: number;
  machineStates: MachineState[];
  clock: Clock;
  seek: (ms: number) => void;
  commitRetime: (
    selector: string,
    name: string,
    changes: { delay?: number; duration?: number },
  ) => void;
  commitKeyframe: (name: string, oldOffset: number, newOffset: number) => void;
  /** Selected keyframe diamond (one popover at a time). */
  selectedKf: KfRef | null;
  selectKf: (kf: KfRef | null) => void;
  /** Rules playing each `@keyframes`, for the shared notice. */
  users: Map<string, string[]>;
  readKf: (name: string, property: string, offset: number) => KfSource | null;
  upsertKf: (
    name: string,
    property: string,
    offset: number,
    value: string,
  ) => boolean;
  deleteKf: (name: string, property: string, offset: number) => void;
  easeKf: (
    name: string,
    offset: number,
    easing: string | null,
    coalesceKey?: string,
  ) => void;
  makeUnique: (selector: string, name: string) => void;
  report: (msg: string) => void;
  onLaneDown: LaneHandler;
  onLaneMove: LaneHandler;
  /** Present in edit mode only. */
  keys?: KeyCtx;
}

/** Where an animation is anchored on the global timeline given the live machine
 * states. Un-stated animations (and active state animations) anchor at their
 * machine entry; an INACTIVE state animation anchors at 0 and renders dimmed. */
export function animAnchor(
  a: TimelineAnimation,
  machineStates: MachineState[],
): { active: boolean; entry: number } {
  if (!a.state) return { active: true, entry: 0 };
  const st = a.state;
  const m = machineStates.find(
    (s) =>
      s.state === st.state && (st.machine === null || s.machine === st.machine),
  );
  // Sampling of an active state is machineTime − entryTime, so its keys play
  // from `entryTime + delay`; inactive states never run, so anchor them at 0.
  return m ? { active: true, entry: m.entryTime } : { active: false, entry: 0 };
}

/** Timeline span (ms) of an animation, capping ∞ iterations at the display end. */
export function animSpan(
  a: Pick<TimelineAnimation, "delay" | "duration" | "iterationCount">,
  entry: number,
  displayEnd: number,
) {
  const start = entry + a.delay;
  const finite = Number.isFinite(a.iterationCount);
  const rawEnd = finite ? start + a.duration * a.iterationCount : displayEnd;
  return {
    start,
    end: Math.max(start, rawEnd),
    // Faded right edge when clipped by the scene/display end (∞ or overrun).
    faded: !finite || rawEnd > displayEnd,
  };
}

/** Left-cap trim: move the in-point by `dMs`, keeping the end fixed. */
export function trimStart(
  delay: number,
  duration: number,
  dMs: number,
): { delay: number; duration: number } {
  const end = delay + duration;
  const next = Math.min(
    snapMs(delay + Math.min(dMs, duration - MIN_DURATION)),
    end - MIN_DURATION,
  );
  return { delay: next, duration: end - next };
}

/** Human label for a timing function (keyword or cubic-bezier/steps/linear()). */
export function easingLabel(tf: TimingFunction): string {
  if (typeof tf === "string") return tf;
  if (tf.type === "cubic-bezier")
    return `cubic-bezier(${tf.x1}, ${tf.y1}, ${tf.x2}, ${tf.y2})`;
  if (tf.type === "steps") return `steps(${tf.count}, ${tf.position})`;
  return "linear()";
}

/** Anything but the identity `linear` keyword gets an easing glyph. */
export function isNonLinear(tf: TimingFunction): boolean {
  return typeof tf === "string" ? tf !== "linear" : true;
}

/** Badge text for a state animation: `machine·state` (or just `state`). */
export function stateBadge(a: TimelineAnimation): string {
  if (!a.state) return "";
  return a.state.machine
    ? `${a.state.machine}·${a.state.state}`
    : a.state.state;
}

export function toggle<T>(set: Set<T>, key: T): Set<T> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Map raw player time into `[0, displayEnd]` so unbounded scenes never run
 *  the timer or playhead off to infinity: perpetual loops wrap per cycle,
 *  state-machine scenes clamp at the display end. */
export function normalizeTimelineTime(
  rawMs: number,
  duration: number,
  displayEnd: number,
  paused: boolean,
  hasMachines: boolean,
): number {
  if (!Number.isFinite(rawMs) || displayEnd <= 0) return 0;
  if (Number.isFinite(duration)) {
    return Math.max(0, Math.min(rawMs, displayEnd));
  }
  if (hasMachines) {
    return Math.max(0, Math.min(rawMs, displayEnd));
  }
  if (paused && rawMs >= 0 && rawMs <= displayEnd) {
    return rawMs;
  }
  return ((rawMs % displayEnd) + displayEnd) % displayEnd;
}

/** The slice of a scene node the layer list reads. */
export interface LayerNode {
  id: string;
  className?: string;
  children: LayerNode[];
  animations: readonly unknown[];
  stateStyles: readonly { animations: readonly unknown[] }[];
  /** Root only: the authored `:root { duration }` (ms), null when inferred. */
  sceneDuration?: number | null;
}

/** A timeline row; `key` is the scene node's child-index path when known. */
export type LayerRow = TimelineTrack & { key?: string };

/** Every node below the root as a row, in the tree order `getTimelineTracks` walks; unanimated nodes get an empty track. */
export function layerRows(
  root: LayerNode,
  tracks: TimelineTrack[],
): LayerRow[] {
  const rows: LayerRow[] = [];
  let i = 0;
  const walk = (n: LayerNode, key: string) => {
    const name = ruleSelector(n);
    const animated =
      n.animations.length > 0 || n.stateStyles.some((s) => s.animations.length);
    // A track from a different build than `root` is skipped here and appended below.
    if (animated && tracks[i]?.nodeName === name)
      rows.push({ ...tracks[i++], key });
    else if (key !== "@") rows.push({ nodeName: name, animations: [], key });
    n.children.forEach((c, ci) => {
      walk(c, key === "@" ? `@${ci}` : `${key}.${ci}`);
    });
  };
  walk(root, "@");
  rows.push(...tracks.slice(i));
  return rows;
}
