import type { PopkornPlayer, TimelineTrack } from "@popkorn/player";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  animAnchor,
  animSpan,
  type MachineState,
  normalizeTimelineTime,
  pickMachineStates,
  pickTracks,
  type StateExit,
  stateExits,
  type TimelinePick,
  toggle,
} from "./geometry";

/** The live playhead time, read and subscribed to outside React state. */
export interface Clock {
  get(): number;
  subscribe(fn: () => void): () => void;
}

function createClock() {
  let time = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => time,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    set(t: number) {
      time = t;
      for (const fn of listeners) fn();
    },
  };
}

// NOTE: the view wraps a free-running scene's time per working length, though its formulas don't repeat; an unbounded ruler would fix it.
/** A free-running scene's player time inside the view: held while paused, wrapped while playing. */
function freeTime(player: PopkornPlayer, end: number): number {
  return normalizeTimelineTime(
    player.currentTime,
    Infinity,
    end,
    player.paused,
    false,
  );
}

function computeDisplayEnd(
  duration: number,
  tracks: TimelineTrack[],
  machineStates: MachineState[],
): number {
  let d = Number.isFinite(duration) ? duration : 0;
  // A bounded scene loops at its duration; only machine scenes run past it.
  if (d > 0 && machineStates.length === 0) return d;
  for (const t of tracks)
    for (const a of t.animations) {
      const { entry } = animAnchor(a, machineStates);
      const { start, end } = animSpan(a, entry, duration);
      // Infinite loops show at least one full cycle.
      d = Math.max(d, Number.isFinite(end) ? end : start + a.duration);
    }
  return d;
}

/** The view's length with `pick` applied: its state's animations from 0, and its timed exits. */
function computeViewEnd(
  duration: number,
  tracks: TimelineTrack[],
  machineStates: MachineState[],
  pick: TimelinePick | null,
): number {
  const end = computeDisplayEnd(
    duration,
    pickTracks(tracks, pick),
    pickMachineStates(machineStates, pick),
  );
  if (!pick) return end;
  return Math.max(
    end,
    ...stateExits(pick.machine, pick.state, tracks).map((e) => e.at),
  );
}

/**
 * Subscribes to the player's clock, transport, machine states and track
 * snapshot. Time lives in a `Clock` (per-frame, never React state) so only the
 * playhead re-paints each frame. `fallbackEnd` is the extent shown for a scene
 * with no length of its own (a still scene being edited); with `growable` the
 * view can be lengthened past the scene's end (`setLength`). `pick` shows one
 * machine state from its entry; `freeRuns` (a scene reading `input(time)` with
 * no animations) makes the clock follow the player's own time. Nothing is written.
 */
export function usePlayerTimeline(
  player: PopkornPlayer | null,
  fallbackEnd = 0,
  growable = false,
  pick: TimelinePick | null = null,
  freeRuns = false,
) {
  const [clock] = useState(createClock);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(true);
  const [rawTracks, setTracks] = useState<TimelineTrack[]>([]);
  const [rawStates, setMachineStates] = useState<MachineState[]>([]);
  const tracks = useMemo(() => pickTracks(rawTracks, pick), [rawTracks, pick]);
  const machineStates = useMemo(
    () => pickMachineStates(rawStates, pick),
    [rawStates, pick],
  );
  const exits = useMemo<StateExit[]>(
    () => (pick ? stateExits(pick.machine, pick.state, rawTracks) : []),
    [rawTracks, pick],
  );
  // Read by the player listeners, which outlive a render.
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const freeRunsRef = useRef(freeRuns);
  freeRunsRef.current = freeRuns;
  // Expansion keyed by `nodeName` / `nodeName/ruleSelector/name`: stable across
  // the snapshot refreshes every committed edit fires, unlike array indices.
  const [openLayers, setOpenLayers] = useState<Set<string>>(new Set());
  const [openAnims, setOpenAnims] = useState<Set<string>>(new Set());
  // nodeNames of the last snapshot, so a refresh default-opens only new rows.
  const seenNodeNames = useRef<Set<string>>(new Set());
  // Playback to restore on the next `ready` (an edit reinitializes the player).
  const held = useRef<{ time: number; paused: boolean } | null>(null);
  // Latest extent & machine presence for per-frame time normalization inside onTime.
  const displayEndRef = useRef(0);
  const hasMachinesRef = useRef(false);
  const fallbackRef = useRef(fallbackEnd);
  fallbackRef.current = fallbackEnd;
  // View-only length set past the scene's own end; never written to the source.
  const [extent, setExtent] = useState(0);
  const grownRef = useRef(0);
  grownRef.current = growable ? extent : 0;

  // Display extent: past the scene duration when delayed/looping/state anims
  // run longer. An unbounded scene reports Infinity — seed at 0 and let
  // animation ends (one cycle for infinite loops) establish the extent.
  const ownEnd = useMemo(
    () => computeViewEnd(duration, rawTracks, rawStates, pick),
    [duration, rawTracks, rawStates, pick],
  );
  const displayEnd = Math.max(ownEnd, grownRef.current) || fallbackEnd;
  displayEndRef.current = displayEnd;
  hasMachinesRef.current = machineStates.length > 0;

  useEffect(() => {
    held.current = null;
    setExtent(0);
    if (!player) {
      displayEndRef.current = 0;
      hasMachinesRef.current = false;
      clock.set(0);
      setDuration(0);
      setPaused(true);
      setTracks([]);
      setMachineStates([]);
      setOpenLayers(new Set());
      setOpenAnims(new Set());
      seenNodeNames.current = new Set();
      return;
    }
    // `initial` resets expansion (all layers open); later refreshes keep it.
    const refresh = (initial: boolean) => {
      const t = player.getTimelineTracks();
      const d = player.duration;
      const ms = player.getMachineStates();
      const end =
        Math.max(computeViewEnd(d, t, ms, pickRef.current), grownRef.current) ||
        fallbackRef.current;
      displayEndRef.current = end;
      hasMachinesRef.current = ms.length > 0;
      setTracks(t);
      setDuration(d);
      setMachineStates(ms);
      clock.set(
        // A lengthless scene's player always reports 0; the clock owns its time.
        d === 0
          ? freeRunsRef.current
            ? freeTime(player, end)
            : initial
              ? 0
              : Math.min(clock.get(), end)
          : normalizeTimelineTime(
              player.currentTime,
              d,
              end,
              player.paused,
              ms.length > 0,
            ),
      );
      const nodeNames = new Set(t.map((tr) => tr.nodeName));
      if (initial) {
        setOpenLayers(nodeNames);
        setOpenAnims(new Set());
      } else {
        const seen = seenNodeNames.current;
        setOpenLayers((prev) => {
          const next = new Set(prev);
          for (const name of nodeNames) if (!seen.has(name)) next.add(name);
          return next;
        });
      }
      seenNodeNames.current = nodeNames;
    };
    setPaused(player.paused);
    refresh(true);

    const onTime = (e: Event) => {
      const d = (e as CustomEvent<{ time: number; duration: number }>).detail;
      const shown = normalizeTimelineTime(
        d.time,
        d.duration,
        displayEndRef.current,
        player.paused,
        hasMachinesRef.current,
      );
      // Paused in a view lengthened past the scene's end, the clock keeps its time (the player holds its last frame).
      const past = player.paused && d.duration > 0 && clock.get() > d.duration;
      if (d.duration !== 0 && !past) clock.set(shown);
      else if (d.duration === 0 && freeRunsRef.current)
        clock.set(freeTime(player, displayEndRef.current));
      setDuration(d.duration);
      setPaused(player.paused);
    };
    const onState = () => {
      setPaused(player.paused);
      const ms = player.getMachineStates();
      hasMachinesRef.current = ms.length > 0;
      setMachineStates(ms);
    };
    const onReady = () => {
      refresh(false);
      const h = held.current;
      if (!h) return;
      held.current = null;
      const clamped = Math.max(0, Math.min(displayEndRef.current, h.time));
      player.seek(clamped);
      if (h.paused) player.pause();
      clock.set(clamped);
      setPaused(player.paused);
    };

    player.addEventListener("popkorn:timeupdate", onTime);
    player.addEventListener("popkorn:statechange", onState);
    player.addEventListener("popkorn:ready", onReady);
    return () => {
      player.removeEventListener("popkorn:timeupdate", onTime);
      player.removeEventListener("popkorn:statechange", onState);
      player.removeEventListener("popkorn:ready", onReady);
    };
  }, [player, clock]);

  const seek = useCallback(
    (ms: number) => {
      if (!player) return;
      const clamped = Math.max(0, Math.min(displayEndRef.current, ms));
      player.pause();
      player.seek(clamped);
      clock.set(clamped);
      setPaused(true);
    },
    [player, clock],
  );

  /** Set the view's length (0 drops it); never below the scene's own end. */
  const setLength = useCallback(
    (ms: number) => {
      setExtent(ms);
      grownRef.current = growable ? ms : 0;
      displayEndRef.current = Math.max(ownEnd, grownRef.current) || fallbackEnd;
    },
    [growable, ownEnd, fallbackEnd],
  );

  // A pick that shortens the view pulls the playhead back inside it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-clamp per pick only
  useEffect(() => {
    if (clock.get() > displayEndRef.current) seek(clock.get());
  }, [pick]);

  const togglePlay = () => {
    if (!player) return;
    if (player.paused) player.resume();
    else player.pause();
    setPaused(player.paused);
  };

  /** Keep the current time + play state across the reinit an edit causes. */
  const holdPlayback = useCallback(() => {
    if (player) held.current = { time: clock.get(), paused: player.paused };
  }, [player, clock]);

  const toggleLayer = useCallback(
    (name: string) => setOpenLayers((prev) => toggle(prev, name)),
    [],
  );
  const toggleAnim = useCallback(
    (key: string) => setOpenAnims((prev) => toggle(prev, key)),
    [],
  );

  /** Open a layer and one of its animations (after keying it). */
  const reveal = useCallback((name: string, animKey: string) => {
    setOpenLayers((prev) => new Set(prev).add(name));
    setOpenAnims((prev) => new Set(prev).add(animKey));
  }, []);

  return {
    clock,
    paused,
    /** The scene has no length of its own; `displayEnd` is the fallback. */
    still: ownEnd <= 0 && !freeRuns,
    tracks,
    machineStates,
    /** The picked state's timed exits (ms after entry). */
    exits,
    displayEnd,
    /** The scene's own length (the working length when still), without the view's lengthening. */
    sceneEnd: ownEnd || fallbackEnd,
    openLayers,
    openAnims,
    toggleLayer,
    toggleAnim,
    reveal,
    seek,
    setLength,
    togglePlay,
    holdPlayback,
  };
}
