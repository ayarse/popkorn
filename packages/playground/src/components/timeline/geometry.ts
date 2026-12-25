import type { MachineRule } from "@popkorn/parser";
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
/** Screen distance (px) within which a drag snaps to a target. */
export const SNAP_PX = 8;
/** Half the minimum keyframe hit width (px). */
export const KEY_HIT_HALF = 7;

/** The shift (ms) landing the nearest of `points` on a target within `tol` ms, or null. */
export function snapShift(
  points: number[],
  targets: number[],
  tol: number,
): { shift: number; at: number } | null {
  let best: { shift: number; at: number } | null = null;
  for (const p of points)
    for (const t of targets)
      if (
        Math.abs(t - p) <= tol &&
        (!best || Math.abs(t - p) < Math.abs(best.shift))
      )
        best = { shift: t - p, at: t };
  return best;
}

/** Hit extents (px) left/right of key `i` among ascending `xs`: up to `KEY_HIT_HALF`, split at the midpoint with a neighbour. */
export function keyHitSpan(
  xs: number[],
  i: number,
): { left: number; right: number } {
  const x = xs[i];
  return {
    left: i > 0 ? Math.min(KEY_HIT_HALF, (x - xs[i - 1]) / 2) : KEY_HIT_HALF,
    right:
      i < xs.length - 1
        ? Math.min(KEY_HIT_HALF, (xs[i + 1] - x) / 2)
        : KEY_HIT_HALF,
  };
}

/** Auto-scroll speed (px/frame) for a pointer at `x` against the `[left, right]` edges; 0 inside. */
export function edgeScrollStep(x: number, left: number, right: number): number {
  const past = x < left ? x - left : x > right ? x - right : 0;
  return Math.sign(past) * Math.min(30, Math.ceil(Math.abs(past) / 3));
}

/** A timing function that holds the departing value (step-end, steps(1, end)). */
export function isHold(tf: TimingFunction): boolean {
  return (
    tf === "step-end" ||
    (typeof tf === "object" &&
      tf.type === "steps" &&
      tf.count === 1 &&
      tf.position === "jump-end")
  );
}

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

/** A shown keyframe's timeline time and the animation it belongs to. */
export interface SnapKey {
  anim: TimelineAnimation;
  ms: number;
}

/** Drag auto-scroll: `track` on each move re-runs `apply` per frame while the pointer is past a lane edge. */
export interface EdgeScroll {
  track: (clientX: number, apply: () => void) => void;
  /** Current horizontal scroll (px), so drags offset by what the view moved. */
  scrollX: () => number;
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
    changes: {
      delay?: number;
      duration?: number;
      from?: { delay: number; duration: number };
    },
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
  /** Key times (ms) of the expanded property rows, for drag snapping. */
  snapKeys: SnapKey[];
  /** Show the snap guide at a time (ms), or hide it with null. */
  showGuide: (ms: number | null) => void;
  edge: EdgeScroll;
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

/** A machine state picked in Edit mode; the player holds it entered at time 0. */
export interface TimelinePick {
  machine: MachineRule;
  state: string;
}

/** Does a `:state()` belong to `machine`? An unqualified name does when the machine declares it. */
export function inMachine(
  st: { machine: string | null; state: string },
  machine: MachineRule,
): boolean {
  return st.machine === null
    ? machine.states.some((s) => s.name === st.state)
    : st.machine === machine.name;
}

/** Tracks without the animations of the picked machine's other states; every track stays, in order. */
export function pickTracks<T extends TimelineTrack>(
  tracks: T[],
  pick: TimelinePick | null,
): T[] {
  if (!pick) return tracks;
  return tracks.map((t) => ({
    ...t,
    animations: t.animations.filter(
      (a) =>
        !a.state ||
        !inMachine(a.state, pick.machine) ||
        a.state.state === pick.state,
    ),
  }));
}

/** Machine states with the picked one current, entered at 0 (the player's preview). */
export function pickMachineStates(
  states: MachineState[],
  pick: TimelinePick | null,
): MachineState[] {
  if (!pick) return states;
  return states.map((s) =>
    s.machine === pick.machine.name
      ? { machine: s.machine, state: pick.state, entryTime: 0 }
      : s,
  );
}

/** A picked state's exit with a knowable time (ms after entry). */
export interface StateExit {
  at: number;
  to: string;
}

/** Exits of `state` that fire at a known time: `on complete` (its finite animations' end) and `state-time` thresholds; event-driven ones are skipped. */
export function stateExits(
  machine: MachineRule,
  state: string,
  tracks: TimelineTrack[],
): StateExit[] {
  const own = (name: string) =>
    machine.states.find((s) => s.name === name)?.transitions ?? [];
  // Matches the player's completeAt: no animations or any infinite one never completes.
  let complete = 0;
  let any = false;
  for (const t of tracks)
    for (const a of t.animations) {
      const st = a.state;
      if (!st || st.state !== state) continue;
      if (st.machine !== null && st.machine !== machine.name) continue;
      any = true;
      complete = Math.max(complete, a.delay + a.duration * a.iterationCount);
    }
  if (!any) complete = Infinity;
  const out: StateExit[] = [];
  for (const tr of [...own("*"), ...own(state)]) {
    let at =
      tr.trigger === null ? 0 : tr.trigger.kind === "complete" ? complete : NaN;
    for (const g of tr.guards)
      at =
        g.left.kind === "state-time" &&
        (g.op === ">" || g.op === ">=") &&
        typeof g.right === "number"
          ? Math.max(at, g.right)
          : NaN;
    if (Number.isFinite(at)) out.push({ at, to: tr.to });
  }
  return out;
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
    // A finite run the display end cuts short.
    cut: finite && rawEnd > displayEnd,
  };
}

/** Left-cap trim: move the in-point by `dMs`, keeping the end fixed. */
export function trimStart(
  delay: number,
  duration: number,
  dMs: number,
  round: (ms: number) => number = snapMs,
): { delay: number; duration: number } {
  const end = delay + duration;
  const next = Math.min(
    round(delay + Math.min(dMs, duration - MIN_DURATION)),
    end - MIN_DURATION,
  );
  return { delay: next, duration: end - next };
}

/** The timing a drag changed since it began; null when nothing did, whatever else has edited the animation meanwhile. */
export function retimeChanges(
  from: { delay: number; duration: number },
  to: { delay: number; duration: number },
): { delay?: number; duration?: number } | null {
  const changes: { delay?: number; duration?: number } = {};
  if (to.delay !== from.delay) changes.delay = to.delay;
  if (to.duration !== from.duration) changes.duration = to.duration;
  return Object.keys(changes).length ? changes : null;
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
  /** Root only: the scene's `@machine` rules. */
  machines?: readonly MachineRule[];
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
