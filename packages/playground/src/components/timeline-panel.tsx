import type { PopkornPlayer } from "@popkorn/player";
import {
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { countBySelector } from "@/components/edit/scene-keys";
import {
  animAnchor,
  type KfRef,
  LABEL_W,
  LANE_PAD,
  type LaneHandler,
  type LayerNode,
  type LayerRow,
  layerRows,
  type SnapKey,
  type TimelineCtx,
  type TimelinePick,
} from "@/components/timeline/geometry";
import { LayerBlock } from "@/components/timeline/layer-block";
import { PlayheadLine } from "@/components/timeline/playhead";
import { Ruler } from "@/components/timeline/ruler";
import { TransportBar } from "@/components/timeline/transport-bar";
import { useEdgeScroll } from "@/components/timeline/use-edge-scroll";
import { usePlayerTimeline } from "@/components/timeline/use-player-timeline";
import { useTimelineZoom } from "@/components/timeline/use-timeline-zoom";
import { describeRule, type EditView } from "@/lib/source-edits";
import {
  addKeyframe,
  deleteKeyframe,
  findAnimationFor,
  keyableProperties,
  keyframesUsage,
  makeKeyframesUnique,
  moveKeyframe,
  readKeyframe,
  retimeAnimation,
  setKeyframeEasing,
  setSceneDuration,
  type TimelineEditResult,
  upsertKeyframeAt,
  WORKING_LENGTH_MS,
} from "@/lib/timeline-edits";

/** What the app reads from the timeline for edits made elsewhere (auto-key). */
export interface TimelineControl {
  /** Playhead time (ms). */
  getTime(): number;
  subscribe(fn: () => void): () => void;
  /** The scene's length (ms), or the working length of a still scene; a lengthened view doesn't count. */
  getLength(): number;
  /** Keep the play position and paused state across the edit about to commit. */
  hold(): void;
}

const HEIGHT_KEY = "popkorn.timeline.height";
const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 80;
const DEFAULT_VIEW: EditView = { kind: "default" };

/** The saved rows-area height (px), or the default. */
function readHeight(): number {
  try {
    const h = Number(localStorage.getItem(HEIGHT_KEY));
    return h >= MIN_HEIGHT ? h : DEFAULT_HEIGHT;
  } catch {
    return DEFAULT_HEIGHT;
  }
}

/**
 * Figma-Motion/After-Effects–style editor timeline docked under the
 * editor|player|copilot row. A slim always-visible bar over an expandable body:
 * a shared horizontal time scale (`ppm`) drives a numbered ruler, a draggable
 * playhead, per-layer/animation/property rows, keyframe diamonds, and a
 * machine strip (state chips, pickable in edit mode). Pills drag to retime
 * and diamonds drag to re-key — both splice the SOURCE via lib/timeline-edits,
 * validated before commit.
 */
export function TimelinePanel({
  player,
  sceneRoot,
  source,
  onEditSource,
  selectedKey,
  selectedKeys,
  onSelectSelector,
  onUndo,
  onRedo,
  canUndo,
  sceneKey,
  canRedo,
  editing = false,
  autoKey = false,
  onAutoKeyChange,
  onion = false,
  onOnionChange,
  controlRef,
  view = DEFAULT_VIEW,
  onView,
  alwaysOpen = false,
}: {
  player: PopkornPlayer | null;
  /** The built scene; in edit mode its unanimated nodes get rows too. */
  sceneRoot?: LayerNode | null;
  source: string;
  onEditSource: (next: string, coalesceKey?: string) => void;
  /** Scene key of the selected node; its row is highlighted in edit mode. */
  /** The primary selection's key: its row scrolls into view. */
  selectedKey?: string | null;
  /** Every selected node's key: their rows are highlighted. */
  selectedKeys?: (string | null)[];
  onSelectSelector?: (selector: string, key?: string, toggle?: boolean) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  sceneKey: string;
  canRedo: boolean;
  editing?: boolean;
  autoKey?: boolean;
  onAutoKeyChange?: (on: boolean) => void;
  onion?: boolean;
  onOnionChange?: (on: boolean) => void;
  controlRef?: RefObject<TimelineControl | null>;
  /** Edit mode's picked state; a machine state lays the timeline out from its entry. */
  view?: EditView;
  onView?: (view: EditView) => void;
  /** Shows the rows whatever the toggle says. */
  alwaysOpen?: boolean;
}) {
  const [toggled, setExpanded] = useState(false);
  const expanded = alwaysOpen || toggled;
  const [height, setHeight] = useState(readHeight);
  const resize = useRef<{ y: number; h: number } | null>(null);
  const saveHeight = (h: number) => {
    // Leaves the canvas at least 30% of the window.
    const next = Math.round(
      Math.max(MIN_HEIGHT, Math.min(window.innerHeight * 0.7, h)),
    );
    setHeight(next);
    try {
      localStorage.setItem(HEIGHT_KEY, String(next));
    } catch {}
  };
  const [editErr, setEditErr] = useState<string | null>(null);
  const [selectedKf, setSelectedKf] = useState<KfRef | null>(null);
  // Without `:root { duration }` the length is inferred; Edit mode may lengthen the view past it.
  const authored = sceneRoot?.sceneDuration != null;
  const machines = sceneRoot?.machines;
  const pick = useMemo<TimelinePick | null>(() => {
    if (!editing || view.kind !== "machine") return null;
    const machine = machines?.find((m) => m.name === view.machine);
    return machine ? { machine, state: view.state } : null;
  }, [editing, view, machines]);
  // A scene driven by formulas on time has no animations but still runs.
  const freeRuns = /\binput\(\s*time\s*\)/.test(source);
  // A still or free-running scene gets a working length so the playhead can hold a time.
  const tl = usePlayerTimeline(
    player,
    editing || freeRuns ? WORKING_LENGTH_MS : 0,
    editing && !authored,
    pick,
    freeRuns,
  );
  const formulaOnly = freeRuns && tl.tracks.every((t) => !t.animations.length);
  const pickState = useCallback(
    (machine: string, state: string) =>
      onView?.(
        pick?.machine.name === machine && pick.state === state
          ? DEFAULT_VIEW
          : { kind: "machine", machine, state },
      ),
    [onView, pick],
  );
  const {
    zoom,
    setZoom,
    fitted,
    toggleFit,
    ppm,
    viewportW,
    scrollRef,
    scrollEl,
  } = useTimelineZoom(tl.displayEnd);
  const edge = useEdgeScroll(scrollEl);
  const laneRef = useRef<HTMLDivElement>(null); // x-origin of the lanes
  const guideRef = useRef<HTMLDivElement>(null);
  // Latest source, read inside edit commits (which may fire after a re-render).
  const sourceRef = useRef(source);
  sourceRef.current = source;
  // Key of the row last clicked, so selecting from the timeline doesn't scroll it.
  const clickedKey = useRef<string | null>(null);

  const { seek, setLength, holdPlayback, displayEnd, clock, reveal } = tl;
  useImperativeHandle(
    controlRef,
    () => ({
      getTime: () => clock.get(),
      subscribe: clock.subscribe,
      getLength: () => tl.sceneEnd,
      hold: holdPlayback,
    }),
    [clock, holdPlayback, tl.sceneEnd],
  );
  const disabled = !player || displayEnd <= 0;
  const durationPx = displayEnd * ppm;
  const laneW = Math.max(durationPx + LANE_PAD, viewportW - LABEL_W);

  const scrub = useCallback(
    (clientX: number) => {
      const lane = laneRef.current;
      if (!lane) return;
      seek(Math.max(0, (clientX - lane.getBoundingClientRect().left) / ppm));
    },
    [seek, ppm],
  );
  const onLaneDown: LaneHandler = useCallback(
    (e) => {
      if (disabled) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      scrub(e.clientX);
    },
    [disabled, scrub],
  );
  const onLaneMove: LaneHandler = useCallback(
    (e) => {
      if (disabled || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const x = e.clientX;
      scrub(x);
      edge.track(x, () => scrub(x));
    },
    [disabled, scrub, edge],
  );
  const showGuide = useCallback(
    (ms: number | null) => {
      const el = guideRef.current;
      if (!el) return;
      el.style.display = ms === null ? "none" : "";
      if (ms !== null)
        el.style.transform = `translateX(${LABEL_W + ms * ppm}px)`;
    },
    [ppm],
  );

  // A different scene starts at its own length.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per scene
  useEffect(() => {
    setLength(0);
  }, [sceneKey]);

  const report = useCallback((msg: string) => {
    setEditErr(msg);
    window.setTimeout(
      () => setEditErr((cur) => (cur === msg ? null : cur)),
      4000,
    );
  }, []);

  const commit = useCallback(
    (r: TimelineEditResult, label: string, coalesceKey?: string): boolean => {
      if (!r.ok) {
        report(`${label} failed: ${r.error}`);
        return false;
      }
      if (r.source === sourceRef.current) return true;
      holdPlayback();
      onEditSource(r.source, coalesceKey);
      return true;
    },
    [holdPlayback, onEditSource, report],
  );

  // Typing a later time lengthens the view of a scene with no authored duration.
  const seekTyped = useCallback(
    (ms: number) => {
      if (editing && !authored && ms > displayEnd) setLength(ms);
      seek(ms);
    },
    [editing, authored, displayEnd, setLength, seek],
  );
  const changeLength = useCallback(
    (ms: number) => {
      if (authored)
        return void commit(
          setSceneDuration(sourceRef.current, ms),
          "Scene duration",
        );
      setLength(ms);
      // Re-clamp a playhead the shorter view cut off.
      if (clock.get() > ms) seek(clock.get());
    },
    [authored, commit, setLength, clock, seek],
  );

  // Tracks refresh after every rebuild, so this follows each committed edit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read the source per track snapshot
  const users = useMemo(() => keyframesUsage(sourceRef.current), [tl.tracks]);

  const snapKeys = useMemo(() => {
    const out: SnapKey[] = [];
    for (const t of tl.tracks) {
      if (!tl.openLayers.has(t.nodeName)) continue;
      for (const a of t.animations) {
        if (!tl.openAnims.has(`${t.nodeName}/${a.ruleSelector}/${a.name}`))
          continue;
        const base = animAnchor(a, tl.machineStates).entry + a.delay;
        for (const p of a.properties)
          for (const k of p.keyframes)
            out.push({ anim: a, ms: base + k.offset * a.duration });
      }
    }
    return out;
  }, [tl.tracks, tl.openLayers, tl.openAnims, tl.machineStates]);

  const rows = useMemo<LayerRow[]>(
    () => (editing && sceneRoot ? layerRows(sceneRoot, tl.tracks) : tl.tracks),
    [editing, sceneRoot, tl.tracks],
  );

  const shownKey = editing ? selectedKey : null;
  const shownKeys = useMemo(
    () => new Set(editing ? (selectedKeys ?? [selectedKey]) : []),
    [editing, selectedKeys, selectedKey],
  );
  useEffect(() => {
    if (!expanded || !shownKey) return;
    if (clickedKey.current !== shownKey)
      scrollEl.current
        ?.querySelector(`[data-key="${shownKey}"]`)
        ?.scrollIntoView({ block: "nearest" });
    clickedKey.current = null;
  }, [expanded, shownKey, scrollEl]);

  const ctx: TimelineCtx = useMemo(
    () => ({
      ppm,
      displayEnd,
      machineStates: tl.machineStates,
      clock: tl.clock,
      seek,
      commitRetime: (selector, name, changes) =>
        commit(
          retimeAnimation(sourceRef.current, selector, name, changes),
          "Retime",
        ),
      commitKeyframe: (name, oldOffset, newOffset) =>
        commit(
          moveKeyframe(sourceRef.current, name, oldOffset, newOffset),
          "Keyframe move",
        ),
      selectedKf,
      selectKf: setSelectedKf,
      users,
      readKf: (name, property, offset) =>
        readKeyframe(sourceRef.current, name, property, offset),
      upsertKf: (name, property, offset, value) =>
        commit(
          upsertKeyframeAt(sourceRef.current, name, property, offset, value),
          "Keyframe",
        ),
      deleteKf: (name, property, offset) => {
        if (
          commit(
            deleteKeyframe(sourceRef.current, name, property, offset),
            "Delete keyframe",
          )
        )
          setSelectedKf(null);
      },
      easeKf: (name, offset, easing, coalesceKey) =>
        commit(
          setKeyframeEasing(sourceRef.current, name, offset, easing),
          "Easing",
          coalesceKey,
        ),
      makeUnique: (selector, name) =>
        commit(
          makeKeyframesUnique(sourceRef.current, selector, name),
          "Make unique",
        ),
      report,
      onLaneDown,
      onLaneMove,
      snapKeys,
      showGuide,
      edge,
      keys: editing
        ? {
            time: () => clock.get(),
            keyable: (selector) => {
              if (pick)
                return "a machine state is picked; key it in the source";
              const info = describeRule(sourceRef.current, selector);
              const count = sceneRoot
                ? countBySelector(sceneRoot, selector)
                : 1;
              if (info?.isSymbol)
                return "it is part of a symbol (use: or @define)";
              if (info?.hasRepeat) return "it repeats (repeat:)";
              if (count > 1)
                return `its rule draws ${count} elements; key it in the source`;
              return keyableProperties(sourceRef.current, selector);
            },
            addKey: (selector, property, value, timeMs) => {
              const r = addKeyframe(
                sourceRef.current,
                selector,
                property,
                value,
                timeMs,
                tl.sceneEnd,
              );
              if (!commit(r, "Add keyframe") || !r.ok) return;
              const name = findAnimationFor(r.source, selector, property);
              if (name) reveal(selector, `${selector}/${selector}/${name}`);
            },
          }
        : undefined,
    }),
    [
      ppm,
      displayEnd,
      tl.machineStates,
      tl.clock,
      seek,
      commit,
      report,
      selectedKf,
      users,
      onLaneDown,
      onLaneMove,
      snapKeys,
      showGuide,
      edge,
      editing,
      sceneRoot,
      clock,
      reveal,
      tl.sceneEnd,
      pick,
    ],
  );

  return (
    <div
      data-tour="timeline"
      className="relative shrink-0 border-t border-border bg-background"
    >
      {expanded && (
        // biome-ignore lint/a11y/useSemanticElements: an <hr> can't take focus or drags.
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize timeline"
          aria-valuenow={height}
          tabIndex={0}
          title="Drag to resize, double-click to reset"
          className="absolute inset-x-0 -top-1 z-20 h-2 cursor-ns-resize hover:bg-primary/40 focus-visible:bg-primary/40 focus-visible:outline-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            resize.current = { y: e.clientY, h: height };
          }}
          onPointerMove={(e) => {
            const r = resize.current;
            if (r) saveHeight(r.h + r.y - e.clientY);
          }}
          onPointerUp={() => {
            resize.current = null;
          }}
          onDoubleClick={() => saveHeight(DEFAULT_HEIGHT)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            saveHeight(height + (e.key === "ArrowUp" ? 24 : -24));
          }}
        />
      )}
      <TransportBar
        expanded={expanded}
        onToggleExpanded={() => setExpanded((v) => !v)}
        paused={tl.paused}
        disabled={disabled}
        playDisabled={disabled || (tl.still && tl.paused)}
        onTogglePlay={tl.togglePlay}
        clock={tl.clock}
        displayEnd={displayEnd}
        onSeek={seekTyped}
        onSetLength={editing ? changeLength : undefined}
        editErr={editErr}
        zoom={zoom}
        onZoom={setZoom}
        fitted={fitted}
        onToggleFit={toggleFit}
        onUndo={onUndo}
        onRedo={onRedo}
        canUndo={canUndo}
        canRedo={canRedo}
        autoKey={editing ? autoKey : undefined}
        onion={editing ? onion : undefined}
        onOnionChange={onOnionChange}
        onAutoKeyChange={onAutoKeyChange}
      />

      {expanded && (
        <div
          ref={scrollRef}
          className="overflow-auto pb-2"
          style={{ maxHeight: height, overscrollBehaviorX: "contain" }}
        >
          {disabled ? (
            <div className="py-4 text-center text-xs text-muted-foreground/50">
              No animated layers in this scene.
            </div>
          ) : (
            <div className="relative" style={{ width: LABEL_W + laneW }}>
              <Ruler
                laneRef={laneRef}
                laneW={laneW}
                durationPx={durationPx}
                displayEnd={displayEnd}
                ppm={ppm}
                clock={tl.clock}
                machineStates={tl.machineStates}
                machines={machines}
                exits={tl.exits}
                pick={pick}
                onPick={editing && onView ? pickState : undefined}
                onLaneDown={onLaneDown}
                onLaneMove={onLaneMove}
              />
              <div className="relative overflow-hidden">
                <PlayheadLine clock={tl.clock} ppm={ppm} />
                <div
                  ref={guideRef}
                  style={{ display: "none" }}
                  className="pointer-events-none absolute top-0 bottom-0 left-0 z-10 w-px bg-foreground/50"
                />
                {formulaOnly && (
                  <div
                    style={{ width: viewportW }}
                    className="sticky left-0 px-2 py-3 text-xs text-muted-foreground/50"
                  >
                    Driven by formulas on time. There are no keyframes to edit.
                  </div>
                )}
                {rows.map((track, i) => (
                  <LayerBlock
                    // biome-ignore lint/suspicious/noArrayIndexKey: scene order stable within a snapshot
                    key={i}
                    index={i}
                    track={track}
                    ctx={ctx}
                    laneW={laneW}
                    layerOpen={tl.openLayers.has(track.nodeName)}
                    openAnims={tl.openAnims}
                    selected={!!track.key && shownKeys.has(track.key)}
                    onSelect={(_, toggle) => {
                      if (track.nodeName && track.nodeName !== "root") {
                        clickedKey.current = track.key ?? null;
                        onSelectSelector?.(track.nodeName, track.key, toggle);
                      }
                    }}
                    onToggleLayer={tl.toggleLayer}
                    onToggleAnim={tl.toggleAnim}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
