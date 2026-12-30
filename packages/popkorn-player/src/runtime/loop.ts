import { isKeywordValue, type Value } from "@popkorn/parser";
import { sampleTimeRemap } from "../animation/easing.js";
import { getPropHandler, type PropValue } from "../animation/registry.js";
import {
  AnimationScheduler,
  computeSceneDuration,
  sampleNodeAtProgress,
} from "../animation/scheduler.js";
import {
  effectiveFilterOps,
  filterToCSS,
  isGeometricShadow,
} from "../renderer/filter-css.js";
import type { RasterImage, Renderer } from "../renderer/interface.js";
import { computeTrim, drawContourTrims } from "../renderer/stroke.js";
import type { DeviceRect } from "../scene/bounds.js";
import {
  maskDeviceBounds,
  subtreeDeviceBounds,
  subtreeLocalBounds,
  transformBox,
  unionDeviceRects,
} from "../scene/bounds.js";
import {
  insetShadowCommands,
  shapeClip,
  shapeOutline,
} from "../scene/box-shadow.js";
import { resolveClip } from "../scene/clip.js";
import { colorStringFromValue } from "../scene/color.js";
import type { Matrix3x3 } from "../scene/matrix.js";
import {
  clamp01,
  IDENTITY_MATRIX,
  invertMatrix,
  matrixScale,
  multiplyMatrices,
} from "../scene/matrix.js";
import {
  childrenInPaintOrder,
  isInert,
  refreshSortedChildren,
  resetNodeToBase,
} from "../scene/node.js";
import type { ParticleField } from "../scene/particles.js";
import { sampleSource } from "../scene/particles.js";
import { dropCollapsed } from "../scene/path-parser.js";
import { polystarCommands } from "../scene/polystar.js";
import { nodeKey } from "../scene/quad.js";
import { applyTextTransform } from "../scene/shape-bounds.js";
import {
  computeLocalMatrix,
  computeWorldMatrixFromRoot,
} from "../scene/transform.js";
import {
  extractImageViewBox,
  extractIndividualTransform,
  extractTransform,
} from "../scene/transform-values.js";
import type {
  FilterOp,
  MaskLayer,
  MaskMode,
  NodeStateStyle,
  SceneNode,
} from "../scene/types.js";
import { forEachNode } from "../scene/walk.js";
import { subtreeToken } from "./content-hash.js";
import { hitTestClick, hitTestShape, type Point } from "./hit-test.js";
import { type InputState, InputTracker, inputPathOf } from "./inputs.js";
import {
  applyStateStyles,
  blendProp,
  InteractionManager,
  involvedStateKeys,
  readLiveProp,
  writeProp,
} from "./interaction.js";
import {
  collectBindingValues,
  sceneHasDynamicContent,
  sceneHasTimeScoping,
  sceneIsPerpetual,
  sceneIsUnbounded,
  sceneLastChange,
} from "./scene-analysis.js";
import {
  type MachineOutput,
  type PointerTriggerEvent,
  type StateBlend,
  StateMachineRunner,
} from "./state-machine.js";
import { nodeLabel } from "./timeline.js";
import { VariableResolver } from "./variables.js";

// Pixels per scene px when a drawing is turned into grains.
const SOURCE_SCALE = 2;
/** Longest side of that drawing (px). */
const SOURCE_MAX_SIDE = 4096;

/** Flags for the TOP node of a mask composite pass only; never propagated, so nested mattes resolve independently. */
interface RenderOpts {
  /** Paint this node even though it is `isMaskSource`. */
  paintSource?: boolean;
  /** Skip this node's own `mask` redirect (already inside its composite). */
  skipMask?: boolean;
}

/** A group or filter wrapper's state: undecided, decided to draw inline, or inside its own composite. */
type WrapperPass = "auto" | "inline" | "isolated";

/** Mask content pass flags (constant, so the composite path doesn't allocate them). */
const MASK_CONTENT: RenderOpts = { paintSource: true, skipMask: true };
const MASK_SOURCE: RenderOpts = { paintSource: true };

/** Masks nested past either limit draw unmasked; a published scene must not be able to hang a page. */
const MAX_MASK_DEPTH = 16;
const MAX_NESTED_MASKS = 1000;

/** Live frames drawn after the last change; hover and `fire()` triggers settle one frame late. */
const SETTLE_FRAMES = 2;

/** A filtered node's per-frame composite plan, keyed by the transform/flags it was derived under. */
interface FilterPlan {
  key: string;
  css: string | null;
  region: DeviceRect | null;
}

/** `popkorn:click` detail: hit node id, source selector, root→node id path, and scene-space point. */
export interface ClickDetail {
  id: string;
  selector: string;
  path: string[];
  x: number;
  y: number;
}

/** rAF loop; per node per frame: base → bindings → animation → :hover/:active (fixed order). */
export class RenderLoop {
  private renderer: Renderer;
  private sceneRoot: SceneNode | null = null;
  private scheduler: AnimationScheduler;
  private animationFrameId: number | null = null;
  private isRunning: boolean = false;
  private backgroundColor: string | null = null;
  private inputTracker = new InputTracker();
  private variableResolver = new VariableResolver();
  private interactionManager = new InteractionManager();
  // Evaluated once per live frame before the walk; its state is off the timeline, so seek() never touches it.
  private machineRunner = new StateMachineRunner();
  private machineEventCallback: ((output: MachineOutput) => void) | null = null;
  // Pointer-edge state for machine triggers (input-driven, off the timeline).
  private prevIsDown: boolean = false;
  private prevHit: SceneNode | null = null;
  private downHit: SceneNode | null = null;
  // Computed once per live frame; shared by hover and pointer-edge detection.
  private pointerClippedOut = false;
  // Click target at the last pointerdown edge, matched on release to synthesize `popkorn:click`.
  private downClick: ReturnType<typeof hitTestClick> = null;
  private clickCallback: ((detail: ClickDetail) => void) | null = null;
  // False suspends :hover/:active, holds machines in `initial` and freezes input(); edge state still tracks.
  private interactive = true;
  // What input() reads while non-interactive: the pre-event defaults; only `time` follows the timeline.
  private readonly restInput: InputState = {
    cursor: { x: 0, y: 0, isDown: false, pressed: false },
    scroll: { x: 0, y: 0, progress: 0 },
    time: 0,
  };
  // Root transform (scene → device px); identity = no fit.
  private viewport: Matrix3x3 = IDENTITY_MATRIX;
  // Warn once when a `filter` can't be applied by the renderer; then draw unfiltered.
  private filterWarned: boolean = false;
  private sceneWidth: number = 0;
  private sceneHeight: number = 0;
  // Crop to the scene box unless `:root { overflow: visible }`; see `shouldClip`.
  private clipToScene: boolean = true;
  private looping: boolean = false;
  private sceneDuration: number = 0;
  // Infinite animation, bindings or hover/active present; drives `isStatic`.
  private sceneDynamic: boolean = false;
  // Some subtree remaps time: a play-once clock runs on until `sceneEnd`.
  private sceneTimeScoped: boolean = false;
  // No finite end (machine/`:state()` or only-infinite animations): clock free-runs, never wraps/clamps.
  private sceneUnbounded: boolean = false;
  private frameCallback: ((time: number) => void) | null = null;
  // Latched once per pass; cleared when the clock drops back inside the clip.
  private completeCallback: (() => void) | null = null;
  private hasCompleted: boolean = false;
  // Root time past which no animation or visibility window changes anything.
  private sceneEnd: number = 0;
  // Live frames still owed before the rAF loop idles; wake() refills it.
  private settle: number = 0;
  private visible: boolean = true;
  private lastFrameError: string | null = null;
  // Listened to between start() and stop().
  private pageTargets: [EventTarget, string][] = [];
  // Stable beginNode/endNode keys; node.id isn't unique (classes, symbol expansion).
  private nodeKeys = new WeakMap<SceneNode, string>();
  private nextNodeKey = 0;
  // Per-frame memo (masks walk subtrees twice); cleared every frame, never caches across time.
  private filterPlans = new Map<SceneNode, FilterPlan>();
  // Per-frame memo of composite subtree content tokens; same lifetime as `filterPlans`.
  private contentTokens = new Map<SceneNode, string | null>();
  // Nodes whose mask is being drawn, outermost first, and this frame's nested mask count.
  private openMasks: SceneNode[] = [];
  private nestedMasks = 0;
  // Fields whose `emit-from` source hasn't been read yet.
  private unsampled: ParticleField[] = [];

  constructor(renderer: Renderer, scheduler = new AnimationScheduler()) {
    this.renderer = renderer;
    this.scheduler = scheduler;
    this.inputTracker.onInput = this.wake;
    this.variableResolver.onChange = this.wake;
  }

  /** Draw again: restarts the rAF loop if it went idle. */
  wake = (): void => {
    this.settle = SETTLE_FRAMES;
    this.schedule();
  };

  private schedule(): void {
    if (this.isRunning && this.visible && this.animationFrameId === null)
      this.animationFrameId = requestAnimationFrame(this.loop);
  }

  /** Off-screen players stop drawing; the timeline keeps wall-clock time, as in a background tab. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) this.wake();
    else this.cancelFrame();
  }

  private cancelFrame(): void {
    if (this.animationFrameId === null) return;
    cancelAnimationFrame(this.animationFrameId);
    this.animationFrameId = null;
  }

  getInputTracker(): InputTracker {
    return this.inputTracker;
  }

  getVariableResolver(): VariableResolver {
    return this.variableResolver;
  }

  getInteractionManager(): InteractionManager {
    return this.interactionManager;
  }

  getScene(): SceneNode | null {
    return this.sceneRoot;
  }

  setScene(root: SceneNode): void {
    this.sceneRoot = root;
    // Anchor t = 0 here, so a draw before start() isn't at page-lifetime time.
    if (!this.isRunning) this.scheduler.seek(0);
    this.lastFrameError = null;
    this.nodeKeys = new WeakMap();
    this.nextNodeKey = 0;
    this.interactionManager.setScene(root);
    this.machineRunner.setScene(root, 0);
    this.prevIsDown = false;
    this.prevHit = null;
    this.downHit = null;
    this.downClick = null;
    // Batch same-structure calc() bindings (repeat clones); pure optimization of the bindings step.
    this.variableResolver.planCalcBatches(collectBindingValues(root));
    this.sceneDuration = computeSceneDuration(root);
    this.hasCompleted = false;
    this.sceneDynamic = sceneHasDynamicContent(root);
    // An authored `:root { duration }` is an honest root-timeline bound: wrap/clamp there.
    const authored = root.sceneDuration !== null;
    this.sceneTimeScoped = !authored && sceneHasTimeScoping(root);
    // Not when time-scoped: a time-remap curve holds at its endpoints without the wrap.
    this.sceneUnbounded =
      sceneIsUnbounded(root) ||
      (!authored && !this.sceneTimeScoped && sceneIsPerpetual(root));
    this.sceneEnd = sceneLastChange(root);
    this.unsampled = [];
    forEachNode(root, ({ particles: p }) => {
      if (p?.sourceNode && !p.source) this.unsampled.push(p);
    });
    this.wake();
  }

  getStateMachineRunner(): StateMachineRunner {
    return this.machineRunner;
  }

  setMachineEventCallback(cb: ((output: MachineOutput) => void) | null): void {
    this.machineEventCallback = cb;
  }

  /** Fires on press+release over the same node; machine-less scenes too. */
  setClickCallback(cb: ((detail: ClickDetail) => void) | null): void {
    this.clickCallback = cb;
  }

  /** Toggle pointer-driven scene behaviour; off resets machines to `initial` (entry 0), on re-enters it at the current time. */
  setInteractive(enabled: boolean): void {
    if (enabled === this.interactive) return;
    this.interactive = enabled;
    this.interactionManager.pin(null);
    if (this.sceneRoot)
      this.machineRunner.setScene(
        this.sceneRoot,
        enabled ? this.currentTime : 0,
      );
    this.wake();
  }

  /** Non-interactive only: hold `machine` in `state` (null = initial), entered at scene time 0. */
  setPreviewState(machine: string, state: string | null): boolean {
    if (this.interactive || !this.machineRunner.hold(machine, state, 0))
      return false;
    this.wake();
    return true;
  }

  /** Non-interactive only: show `node` (null clears) with its :hover or :active styles, snapped. */
  setPreviewPointer(node: SceneNode | null, kind: "hover" | "active"): boolean {
    if (this.interactive) return false;
    this.interactionManager.pin(node, kind);
    this.wake();
    return true;
  }

  /** Topmost shape at a scene point, uncredited; the artboard clip gates it like pointer input. `tolerance` is scene units. */
  hitTestShapeAt(
    point: Point,
    tolerance?: number,
  ): (ClickDetail & { key: string }) | null {
    if (!this.sceneRoot || this.clippedOut(point.x, point.y)) return null;
    const hit = hitTestShape(this.sceneRoot, point, tolerance);
    if (!hit) return null;
    return {
      id: hit.node.id,
      key: nodeKey(hit.node),
      selector: nodeLabel(hit.node),
      path: hit.path,
      x: point.x,
      y: point.y,
    };
  }

  /** Enqueue an external `on event(name)` occurrence for the next live frame. */
  enqueueMachineEvent(name: string): void {
    // Dropped while non-interactive so nothing fires on resume.
    if (!this.interactive) return;
    this.machineRunner.enqueueEvent(name);
    this.wake();
  }

  setBackgroundColor(color: string | null): void {
    this.backgroundColor = color;
    this.wake();
  }

  setSceneSize(width: number, height: number): void {
    this.sceneWidth = width;
    this.sceneHeight = height;
    this.wake();
  }

  setViewport(matrix: Matrix3x3): void {
    this.viewport = matrix;
    this.wake();
  }

  setClip(enabled: boolean): void {
    this.clipToScene = enabled;
    this.wake();
  }

  /** Undimensioned scenes never clip. */
  private shouldClip(): boolean {
    return this.clipToScene && this.sceneWidth > 0 && this.sceneHeight > 0;
  }

  setLoop(enabled: boolean): void {
    // An idle clock runs past the end it shows; continue from what is shown.
    this.scheduler.seek(this.currentTime);
    this.looping = enabled;
    this.wake();
  }

  setFrameCallback(cb: ((time: number) => void) | null): void {
    this.frameCallback = cb;
  }

  /** Fires once when a play-once timeline reaches its end. */
  setCompleteCallback(cb: (() => void) | null): void {
    this.completeCallback = cb;
  }

  /** Ms; `Infinity` for unbounded scenes, else max animation end (infinite counts once). */
  get duration(): number {
    if (this.sceneUnbounded) return Infinity;
    return this.sceneDuration;
  }

  get running(): boolean {
    return this.isRunning;
  }

  get paused(): boolean {
    return this.scheduler.isPaused();
  }

  /** True when no further visual change is possible; only a finished one-shot, non-reactive scene settles. */
  isStatic(): boolean {
    if (!this.sceneRoot) return true;
    if (this.looping || this.sceneDynamic || this.sceneUnbounded) return false;
    return this.currentTime >= this.sceneDuration;
  }

  /** Repaint at the current time (resize while paused/stopped). */
  redraw(): void {
    this.wake();
    this.drawFrame(performance.now());
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.scheduler.start();
    this.settle = SETTLE_FRAMES;
    this.pageTargets = pageTargets();
    for (const [target, type] of this.pageTargets)
      target.addEventListener(type, this.wake);
    this.loop(performance.now());
  }

  stop(): void {
    this.isRunning = false;
    this.scheduler.stop();
    for (const [target, type] of this.pageTargets)
      target.removeEventListener(type, this.wake);
    this.pageTargets = [];
    this.cancelFrame();
  }

  reset(): void {
    this.scheduler.start();
    if (this.isRunning) this.wake();
    else this.drawFrame(performance.now());
  }

  /** Freeze the timeline; interaction stays live and wakes the idle loop. */
  pause(): void {
    this.scheduler.stop();
    this.wake();
  }

  resume(): void {
    this.scheduler.resume();
    this.wake();
  }

  /** Jump to `ms` and render that instant — works while paused or stopped. */
  seek(ms: number): void {
    const now = performance.now();
    this.scheduler.seek(ms, now);
    this.wake();
    // Draw synchronously: a paused/backgrounded loop may never get another rAF tick.
    this.drawFrame(now);
  }

  get currentTime(): number {
    return this.foldTime(this.scheduler.time());
  }

  /** Elapsed time on the scene's own clock: a loop wraps, a play-once timeline holds at its end. */
  private foldTime(t: number): number {
    if (this.sceneUnbounded || this.sceneDuration <= 0) return t;
    if (this.looping)
      return this.scheduler.isPaused() ? t : wrapTime(t, this.sceneDuration);
    return this.sceneTimeScoped ? t : Math.min(t, this.sceneDuration);
  }

  private loop = (timestamp: number): void => {
    this.animationFrameId = null;
    if (!this.isRunning) return;
    this.settle--;

    try {
      // `timestamp` anchors any transition a hover/active flip starts.
      const st = this.inputTracker.getState();
      this.pointerClippedOut =
        !!st.cursor.outside || this.clippedOut(st.cursor.x, st.cursor.y);
      if (this.interactive)
        this.interactionManager.update(st, timestamp, this.pointerClippedOut);
      else this.interactionManager.release(timestamp);

      // `live` gates machine evaluation and trigger reset so seek()/redraw() stay pure.
      this.drawFrame(timestamp, true);
    } catch (error) {
      // One bad frame must not end playback, nor log 60 times a second.
      const message = String(error);
      if (message !== this.lastFrameError)
        console.error("[popkorn] frame failed", error);
      this.lastFrameError = message;
    }

    if (this.stillChanging()) this.settle = SETTLE_FRAMES;
    if (this.settle > 0) this.schedule();
  };

  /** Will the next frame differ with no outside input? */
  private stillChanging(): boolean {
    return (
      this.clockMoves() ||
      this.interactionManager.tweening ||
      this.unsampled.length > 0 ||
      !!this.renderer.hasPendingImages?.()
    );
  }

  private clockMoves(): boolean {
    if (!this.sceneRoot || this.scheduler.isPaused()) return false;
    if (this.sceneUnbounded) return true;
    if (this.sceneDuration > 0) {
      if (this.looping) return true;
      if (!this.sceneTimeScoped) return !this.hasCompleted;
    }
    // The clock free-runs here: it matters until the last change, or while input(time) is read.
    return this.currentTime < this.sceneEnd || this.variableResolver.readsTime;
  }

  private drawFrame(now: number, live: boolean = false): void {
    if (this.sceneRoot && this.unsampled.length > 0)
      this.sampleSources(this.sceneRoot);
    // Invalidate the per-frame var() memo before machines or nodes resolve.
    this.variableResolver.beginFrame();
    this.interactionManager.tweening = false;
    if (this.sceneRoot) {
      const elapsed = this.scheduler.time(now);
      const t = this.foldTime(elapsed);
      if (elapsed < this.sceneDuration) this.hasCompleted = false;
      if (t !== elapsed) {
        // Re-anchored, so the shown frame is a pure function of time.
        this.scheduler.seek(t, now);
        if (!this.looping && !this.hasCompleted) {
          this.hasCompleted = true;
          this.completeCallback?.();
        }
      }

      // input(time) reads timeline time, so seek/pause/export drive it too.
      this.inputTracker.update(t);
      this.restInput.time = t;
      this.variableResolver.updateInputState(
        this.interactive ? this.inputTracker.getState() : this.restInput,
      );

      // Machines evaluate before the walk with `t` as time base; pointer edges also drive `popkorn:click`.
      if (live) {
        const events = this.detectPointerEvents();
        // Suspended: edge state still tracks (hover is released), machines hold their state.
        if (this.interactive && this.machineRunner.hasMachines()) {
          const outputs = this.evaluateMachines(t, events);
          // One transition per frame: a chain of them needs the next frame.
          if (outputs.length > 0) this.settle = SETTLE_FRAMES;
          if (this.machineEventCallback)
            for (const o of outputs) this.machineEventCallback(o);
        }
      }

      this.resolveNode(this.sceneRoot, t, now, t);
    }
    try {
      this.render();
    } finally {
      // fire() triggers read true for exactly this frame; reset after the whole walk.
      if (live) this.variableResolver.endFrame();
      this.frameCallback?.(this.currentTime);
    }
  }

  /** base → bindings → :state() → animation → interaction; `t` is inherited scoped time, `machineTime` global. */
  private resolveNode(
    node: SceneNode,
    t: number,
    now: number,
    machineTime: number,
  ): void {
    // Visibility uses the incoming (parent-scope) time; time scoping remaps only this node's content.
    node.hidden = t < node.visibleFrom || t >= node.visibleUntil;

    const settled = node.atRest;
    if (!settled) {
      resetNodeToBase(node);
      if (node.bindings.length > 0) this.applyBindings(node);
      if (node.stateStyles.length > 0)
        this.applyMachineStates(node, machineTime);
    }

    // After the :state() merge so a machine-set time-remap is this frame's; scalar > curve > offset/scale.
    const local =
      node.timeRemapValue !== null
        ? node.timeRemapValue
        : node.timeRemap
          ? sampleTimeRemap(node.timeRemap, t)
          : (t - node.timeOffset) * node.timeScale;

    if (node.animationTimeline && node.animations.length > 0) {
      sampleNodeAtProgress(
        node,
        clamp01(this.resolveTimelineProgress(node.animationTimeline)),
      );
    } else if (node.animations.length > 0) {
      this.scheduler.sampleNode(node, local);
    }
    if (!settled) {
      this.interactionManager.applyOverrides(node, now);
      clampToRange(node);
      node.atRest = isInert(node);
    }

    if (node.shapeData.type === "particles") node.shapeData.time = local;

    for (const child of node.children) {
      this.resolveNode(child, local, now, machineTime);
    }

    // Paint order once z-indexes resolve; render walk and hit-testing both read it.
    refreshSortedChildren(node);
  }

  /** Apply active `:state()` sets; during a `mix`, resolve both ends and blend per channel. */
  private applyMachineStates(node: SceneNode, machineTime: number): void {
    const active: {
      entry: NodeStateStyle;
      blend: StateBlend;
    }[] = [];
    let mixing = false;
    for (const entry of node.stateStyles) {
      const blend = this.machineRunner.stateBlend(
        entry.machine,
        entry.name,
        machineTime,
      );
      if (!blend) continue;
      if (blend.side !== "solid") mixing = true;
      active.push({ entry, blend });
    }
    if (active.length === 0) return;

    if (!mixing) {
      for (const { entry, blend } of active)
        this.applyStateEntry(node, entry, blend.entryTime, machineTime);
      return;
    }

    // Solid states (other machines) form the baseline both mix ends share.
    for (const { entry, blend } of active)
      if (blend.side === "solid")
        this.applyStateEntry(node, entry, blend.entryTime, machineTime);

    const keys = new Set<string>();
    for (const { entry, blend } of active)
      if (blend.side !== "solid") involvedStateKeys(entry, keys);

    const baseline = new Map<string, PropValue | null>();
    for (const key of keys) baseline.set(key, readLiveProp(node, key));

    for (const { entry, blend } of active)
      if (blend.side === "out")
        this.applyStateEntry(node, entry, blend.entryTime, machineTime);
    const from = new Map<string, PropValue | null>();
    for (const key of keys) from.set(key, readLiveProp(node, key));

    for (const key of keys) writeProp(node, key, baseline.get(key) ?? null);
    for (const { entry, blend } of active)
      if (blend.side === "in")
        this.applyStateEntry(node, entry, blend.entryTime, machineTime);

    const inSide = active.find((a) => a.blend.side === "in");
    const outSide = active.find((a) => a.blend.side === "out");
    // NOTE: concurrent mixes on one node share this progress; per-machine partitioning if needed.
    const e = inSide
      ? inSide.blend.weight
      : outSide
        ? 1 - outSide.blend.weight
        : 1;

    // Incompatible gradients/paths step at the eased midpoint (blendProp).
    for (const key of keys) {
      const handler = getPropHandler(key);
      if (!handler) continue;
      writeProp(
        node,
        key,
        blendProp(handler, from.get(key) ?? null, readLiveProp(node, key), e),
      );
    }
  }

  /** Static decls, then animations anchored at `machineTime - entryTime` via a temporary `node.animations` swap. */
  private applyStateEntry(
    node: SceneNode,
    entry: NodeStateStyle,
    entryTime: number,
    machineTime: number,
  ): void {
    applyStateStyles(node, entry.styles);
    if (entry.animations.length > 0) {
      const saved = node.animations;
      node.animations = entry.animations;
      this.scheduler.sampleNode(node, machineTime - entryTime);
      node.animations = saved;
    }
  }

  /** Raw 0..1 progress of an `animation-timeline` source (var/literal or `input(path)`). */
  private resolveTimelineProgress(value: Value): number {
    const path = inputPathOf(value);
    if (path !== null) return this.variableResolver.resolveInput(path);
    return this.variableResolver.resolveFraction(value);
  }

  private readonly resolveNumeric = (v: Value): number =>
    this.variableResolver.resolveNumeric(v);

  private applyBindings(node: SceneNode): void {
    const resolve = this.resolveNumeric;
    const setTransform: Parameters<typeof extractTransform>[1] = (key, val) => {
      node.transform[key] = val;
    };
    for (const binding of node.bindings) {
      // Transforms aren't scalar-registry props: re-extract the whole value each frame.
      if (binding.property === "transform") {
        extractTransform(binding.value, setTransform, resolve);
        continue;
      }
      // Re-extract xywh() live so a host `--frame` can page a sprite sheet.
      if (binding.property === "object-view-box") {
        if (node.shapeData.type === "image") {
          node.shapeData.viewBox = extractImageViewBox(binding.value, resolve);
        }
        continue;
      }
      if (
        binding.property === "translate" ||
        binding.property === "rotate" ||
        binding.property === "scale"
      ) {
        extractIndividualTransform(
          binding.property,
          binding.value,
          setTransform,
          resolve,
        );
        continue;
      }
      // Solid colors or `none` only; gradients and non-colors are ignored.
      if (binding.property === "fill" || binding.property === "stroke") {
        const resolved = this.variableResolver.resolveValue(binding.value);
        const color =
          colorStringFromValue(resolved) ??
          (isKeywordValue(resolved) && resolved.value === "none"
            ? null
            : undefined);
        if (color !== undefined) {
          node[binding.property] = color;
          // A gradient would paint over it.
          if (binding.property === "fill") node.fillGradient = null;
          else node.strokeGradient = null;
        }
        continue;
      }
      // String/keyword props re-apply through the builder switch (discrete).
      if (binding.applyString) {
        binding.applyString(
          node,
          this.variableResolver.resolveValue(binding.value),
        );
        continue;
      }
      const handler = getPropHandler(binding.property);
      if (!handler || handler.kind !== "number") continue;
      handler.apply(
        node,
        FRACTION_PROPS.has(binding.property)
          ? this.variableResolver.resolveFraction(binding.value)
          : resolve(binding.value),
      );
    }
  }

  private evaluateMachines(
    t: number,
    events: PointerTriggerEvent[],
  ): MachineOutput[] {
    const evaluate = (
      pointerEvents: PointerTriggerEvent[],
      pointerOnly = false,
    ) =>
      this.machineRunner.evaluate(t, {
        variableResolver: this.variableResolver,
        pointerEvents,
        pointerOnly,
      });
    // A tap inside one frame: the state its press enters must still see the release, and nothing else twice.
    const up = events.findIndex((e) => e.event === "pointerup");
    if (up < 1 || events[up - 1].event !== "pointerdown")
      return evaluate(events);
    return [
      ...evaluate(events.slice(0, up)),
      ...evaluate(events.slice(up), true),
    ];
  }

  /** Pointer edges: machine triggers reuse this frame's hover hit; `popkorn:click` uses full-tree hitTestClick on edges only. */
  private detectPointerEvents(): PointerTriggerEvent[] {
    const events: PointerTriggerEvent[] = [];
    if (!this.sceneRoot) return events;
    const st = this.inputTracker.getState();
    const point = { x: st.cursor.x, y: st.cursor.y };
    const clippedOut = this.pointerClippedOut;
    const hasMachines = this.machineRunner.hasMachines();

    const hit = hasMachines ? this.interactionManager.getHoveredNode() : null;
    if (hasMachines && hit !== this.prevHit) {
      if (this.prevHit) events.push({ event: "hoverend", node: this.prevHit });
      if (hit) events.push({ event: "hoverstart", node: hit });
    }

    const down = st.cursor.isDown;
    // Latched press so a tap whose down+up land between frames still edges; consumed here.
    const pressed = st.cursor.pressed;
    st.cursor.pressed = false;
    const downEdge = (down || pressed) && !this.prevIsDown;
    const upEdge = !down && (this.prevIsDown || pressed);

    if (downEdge) {
      if (hasMachines) {
        events.push({ event: "pointerdown", node: hit });
        this.downHit = hit;
      }
      this.downClick = clippedOut ? null : hitTestClick(this.sceneRoot, point);
    }
    if (upEdge) {
      if (hasMachines) {
        events.push({ event: "pointerup", node: hit });
        if (hit && hit === this.downHit)
          events.push({ event: "click", node: hit });
        this.downHit = null;
      }
      const up = clippedOut ? null : hitTestClick(this.sceneRoot, point);
      if (up && this.downClick && up.node === this.downClick.node) {
        this.clickCallback?.({
          id: up.node.id,
          selector: nodeLabel(up.node),
          path: up.path,
          x: point.x,
          y: point.y,
        });
      }
      this.downClick = null;
    }

    if (hasMachines) this.prevHit = hit;
    this.prevIsDown = down;
    return events;
  }

  /** Pointer outside the clipped artboard hits nothing. */
  private clippedOut(x: number, y: number): boolean {
    return (
      this.shouldClip() &&
      (x < 0 || y < 0 || x > this.sceneWidth || y > this.sceneHeight)
    );
  }

  /** Raster-cached composite; `signature` must cover everything the pixels depend on besides the content token. */
  // NOTE: pure translations miss the cache; offset blits would only be sound for whole-pixel deltas.
  private composite(
    node: SceneNode,
    kind: string,
    signature: () => string,
    region: DeviceRect,
    draw: () => void,
  ): void {
    const token = this.renderer.cacheComposite ? this.contentToken(node) : null;
    if (token === null) {
      draw();
      return;
    }
    this.renderer.cacheComposite!(
      `${this.nodeKey(node)}:${kind}`,
      `${token}|${signature()}`,
      region,
      draw,
    );
  }

  /** Memoized per frame; null when the subtree can't be hashed. */
  private contentToken(node: SceneNode): string | null {
    let token = this.contentTokens.get(node);
    if (token === undefined) {
      token = subtreeToken(node);
      this.contentTokens.set(node, token);
    }
    return token;
  }

  private render(): void {
    this.filterPlans.clear();
    this.contentTokens.clear();
    this.openMasks.length = 0;
    this.nestedMasks = 0;
    this.renderer.beginFrame();

    // beginFrame cleared the device buffer at identity; the viewport is now the root transform.
    this.renderer.setTransform(this.viewport);

    // Artboard clip in scene space; lives only in the shared walk.
    const clipping = this.shouldClip();
    if (clipping) {
      this.renderer.save();
      this.renderer.clip({
        type: "rect",
        x: 0,
        y: 0,
        width: this.sceneWidth,
        height: this.sceneHeight,
      });
    }

    // Background fills the scene box, not the device buffer, so it letterboxes.
    if (this.backgroundColor) {
      this.solidPaint(this.backgroundColor);
      this.renderer.setTrim(null);
      const w = this.sceneWidth || this.renderer.getWidth();
      const h = this.sceneHeight || this.renderer.getHeight();
      this.renderer.drawRect(0, 0, w, h);
    }
    if (this.sceneRoot) {
      this.renderNode(this.sceneRoot);
    }

    if (clipping) this.renderer.restore();

    this.renderer.endFrame();
  }

  // NOTE: a fresh `{}` default is sunk by the JIT; a shared constant measured slower in bun.
  private renderNode(
    node: SceneNode,
    opts: RenderOpts = {},
    inheritedAlpha: number = 1,
    filter: WrapperPass = "auto",
    group: WrapperPass = "auto",
  ): void {
    const paintSource = opts.paintSource ?? false;
    const skipMask = opts.skipMask ?? false;

    if (node.hidden || node.displayNone) return;

    // Mask sources paint only via their dependent's composite.
    if (!paintSource && node.isMaskSource) return;

    // Opacity/blend is the outermost wrapper (CSS: filter, mask, then opacity and blend).
    if (group === "auto") {
      if (this.needsGroup(node)) {
        if (this.renderGroup(node, opts, inheritedAlpha)) return;
      }
      group = "inline";
    }

    // CSS order: the filter's output is clipped, then masked.
    // A masked matte source is entered with skipMask=false so chained mattes composite.
    if (!skipMask && node.mask && this.canOpenMask(node)) {
      this.renderMask(node, inheritedAlpha, group);
      return;
    }

    // Outer no-spread box-shadows ride the filter.
    const filterOps = filter === "auto" ? effectiveFilterOps(node) : null;
    if (filterOps) {
      if (this.canFilter()) {
        this.renderFilter(node, opts, inheritedAlpha, filterOps, group);
        return;
      }
      if (!this.filterWarned) {
        this.filterWarned = true;
        console.warn(
          "[popkorn] filter: unsupported by this renderer; drawing unfiltered",
        );
      }
    }

    // Past the filter/mask redirects, so a composited node is bracketed exactly once.
    this.renderer.beginNode?.(this.nodeKey(node));

    this.renderer.save();

    // Inside its own group composite the node's opacity/blend land at the blit.
    const isolated = group === "isolated";
    const alpha = isolated ? inheritedAlpha : inheritedAlpha * node.opacity;

    this.renderer.transform(computeLocalMatrix(node));

    // Before the clip so a union clip-path uses the intended winding.
    this.renderer.setFillRule(node.fillRule);

    // A filtered node's clip goes around its filter composite instead.
    const clip = filter === "isolated" ? null : resolveClip(node);
    if (clip) this.renderer.clip(clip);

    // Outer geometric shadows paint behind, before the node's paint state is set.
    if (node.boxShadow) this.drawBoxShadows(node, alpha, false);

    // Per-shape blend; a blended subtree with more than one paint is isolated above.
    const blend = isolated ? "normal" : node.mixBlendMode;
    if (blend !== "normal") this.renderer.setBlendMode(blend);
    this.renderer.setFill(node.fill);
    this.renderer.setFillGradient(node.fillGradient);
    // Platforms disagree on zero width: canvas keeps the last one, Skia draws a hairline.
    const stroked = node.strokeWidth > 0;
    this.renderer.setStroke(stroked ? node.stroke : null, node.strokeWidth);
    this.renderer.setStrokeGradient(stroked ? node.strokeGradient : null);
    this.renderer.setStrokeLineCap(node.strokeLineCap);
    this.renderer.setStrokeLineJoin(node.strokeLineJoin);
    this.renderer.setStrokeMiterLimit(node.strokeMiterLimit);
    this.renderer.setTrim(computeTrim(node));
    this.renderer.setDash(node.strokeDashArray, node.strokeDashOffset);
    this.renderer.setPaintOrder(node.paintOrder);
    this.renderer.setOpacity(alpha);
    switch (node.shapeData.type) {
      case "rect": {
        const r = node.shapeData;
        // An unset radius follows the other one, as in SVG (rx alone rounds both axes).
        this.renderer.drawRect(
          r.x,
          r.y,
          r.width,
          r.height,
          r.rx || r.ry,
          r.ry || r.rx,
          r.cornerRadii,
        );
        break;
      }
      case "circle": {
        const c = node.shapeData;
        this.renderer.drawCircle(c.cx, c.cy, c.r);
        break;
      }
      case "ellipse": {
        const e = node.shapeData;
        this.renderer.drawEllipse(e.cx, e.cy, e.rx, e.ry);
        break;
      }
      case "path": {
        const p = node.shapeData;
        if (!drawContourTrims(this.renderer, node))
          this.renderer.drawPath(
            node.growsSubpaths ? dropCollapsed(p.commands) : p.commands,
          );
        break;
      }
      case "star":
      case "polygon":
        this.renderer.drawPath(polystarCommands(node));
        break;
      case "text": {
        const t = node.shapeData;
        // Lines split here so backends stay single-line primitives.
        const lines = applyTextTransform(t.content, t.textTransform).split(
          "\n",
        );
        const lh = t.lineHeight > 0 ? t.lineHeight : t.fontSize * 1.2;
        for (let i = 0; i < lines.length; i++) {
          this.renderer.drawText(
            lines[i],
            t.x,
            t.y + i * lh,
            t.fontSize,
            t.fontFamily,
            t.fontWeight,
            t.anchor,
            t.letterSpacing,
            t.fontStyle,
          );
        }
        break;
      }
      case "image": {
        const im = node.shapeData;
        const vb = im.viewBox;
        if (vb) {
          if (vb.width <= 0 || vb.height <= 0) break;
          // A 0 dest size falls back to the crop's size, not the bitmap's.
          const dw = im.width > 0 ? im.width : vb.width;
          const dh = im.height > 0 ? im.height : vb.height;
          this.renderer.drawImage(
            im.src,
            im.x,
            im.y,
            dw,
            dh,
            vb.x,
            vb.y,
            vb.width,
            vb.height,
          );
        } else {
          this.renderer.drawImage(im.src, im.x, im.y, im.width, im.height);
        }
        break;
      }
      case "particles":
        this.drawParticles(node, node.shapeData.time);
        break;
      case "group":
        break;
    }

    if (blend !== "normal") this.renderer.setBlendMode("normal");

    if (node.boxShadow) this.drawBoxShadows(node, alpha, true);

    for (const child of childrenInPaintOrder(node)) {
      this.renderNode(child, undefined, alpha);
    }

    this.renderer.restore();
    this.renderer.endNode?.();
  }

  private drawParticles(node: SceneNode, time: number): void {
    const field = node.particles!;
    const { renderer } = this;
    if (!renderer.drawParticles) return;
    // Keeps the loop awake while the grains move with the clock.
    if (field.inputs.has("time")) this.variableResolver.resolveInput("time");
    if (field.sourceNode && !field.source) return;
    renderer.drawParticles(
      field,
      {
        time,
        input: (path) => this.variableResolver.resolveInput(path),
        variable: (v) => this.variableResolver.resolveNumericAt(v, time),
      },
      node.mixBlendMode === "plus-lighter",
    );
  }

  /** Read each `emit-from` source once, at rest, so the grains don't depend on when the field is first drawn. */
  private sampleSources(root: SceneNode): void {
    if (!this.renderer.drawParticles || !this.renderer.rasterize) {
      this.unsampled = [];
      return;
    }
    if (typeof document !== "undefined" && document.fonts?.status === "loading")
      return;
    this.restInput.time = 0;
    this.variableResolver.updateInputState(this.restInput);
    this.poseAtRest(root);
    this.unsampled = this.unsampled.filter(
      (field) => !this.sampleGrains(field),
    );
  }

  /** Base values and bindings only: no animation, state, hover or visibility window. */
  private poseAtRest(node: SceneNode): void {
    node.hidden = false;
    node.atRest = false;
    resetNodeToBase(node);
    this.applyBindings(node);
    clampToRange(node);
    for (const child of node.children) this.poseAtRest(child);
    refreshSortedChildren(node);
  }

  /** Read the source's pixels in its parent's space; false until they are ready to try. */
  private sampleGrains(field: ParticleField): boolean {
    const { renderer, viewport } = this;
    const source = field.sourceNode!;
    // A fade must not leave the grains nothing to read.
    source.opacity = 1;
    const toParent = invertMatrix(computeWorldMatrixFromRoot(source.parent));
    let box = subtreeLocalBounds(source);
    if (box === "unbounded")
      box = transformBox(
        { minX: 0, minY: 0, maxX: this.sceneWidth, maxY: this.sceneHeight },
        toParent,
      );
    // Room for antialiasing, as in the composites.
    const x = Math.floor(box?.minX ?? 0) - 1;
    const y = Math.floor(box?.minY ?? 0) - 1;
    const width = Math.ceil(box?.maxX ?? 0) + 1 - x;
    const height = Math.ceil(box?.maxY ?? 0) + 1 - y;
    const scale = Math.min(
      SOURCE_SCALE,
      SOURCE_MAX_SIDE / Math.max(width, height),
    );
    const toBuffer: Matrix3x3 = [
      scale,
      0,
      -x * scale,
      0,
      scale,
      -y * scale,
      0,
      0,
      1,
    ];
    let img: RasterImage | null;
    try {
      img = renderer.rasterize!(width, height, scale, (r) => {
        this.renderer = r;
        // Composites place themselves by world matrix, so the viewport has to undo the parent's.
        this.viewport = multiplyMatrices(toBuffer, toParent);
        this.filterPlans.clear();
        this.contentTokens.clear();
        this.nestedMasks = 0;
        r.setTransform(toBuffer);
        this.renderNode(source, { paintSource: true });
      });
    } catch (error) {
      // Such as another site's picture, whose pixels the browser won't hand over.
      console.warn(`[popkorn] emit-from: can't read '#${source.id}'`, error);
      return true;
    } finally {
      this.renderer = renderer;
      this.viewport = viewport;
    }
    if (!img) return false;
    field.source = sampleSource(img, scale, field.total, 1, x, y);
    return true;
  }

  /** Scene → device px for `node` (setTransform bypasses the root viewport, so it's folded in). */
  private deviceMatrix(node: SceneNode | null): Matrix3x3 {
    return multiplyMatrices(this.viewport, computeWorldMatrixFromRoot(node));
  }

  /** Filter composites need both the capability probe and the method. */
  private canFilter(): boolean {
    return !!(
      this.renderer.supportsFilter?.() && this.renderer.compositeFilter
    );
  }

  /** Flat solid fill, no stroke. */
  private solidPaint(color: string): void {
    this.renderer.setFill(color);
    this.renderer.setFillGradient(null);
    this.renderer.setStroke(null, 0);
    this.renderer.setStrokeGradient(null);
  }

  private nodeKey(node: SceneNode): string {
    let key = this.nodeKeys.get(node);
    if (key === undefined) {
      key = "n" + this.nextNodeKey++;
      this.nodeKeys.set(node, key);
    }
    return key;
  }

  /** False for a mask inside its own drawing (a cycle) or past the nesting limits. */
  private canOpenMask(node: SceneNode): boolean {
    const open = this.openMasks;
    if (open.length === 0) return true;
    return (
      open.length < MAX_MASK_DEPTH &&
      !open.includes(node) &&
      ++this.nestedMasks <= MAX_NESTED_MASKS
    );
  }

  private renderMask(
    node: SceneNode,
    contentAlpha: number,
    group: WrapperPass,
  ): void {
    this.openMasks.push(node);
    this.compositeMaskLayers(node, contentAlpha, group);
    this.openMasks.pop();
  }

  /** Each closure sets its own world transform, so content/source align wherever the source lives. */
  private compositeMaskLayers(
    node: SceneNode,
    contentAlpha: number,
    group: WrapperPass,
  ): void {
    const layers = node.maskLayers;
    const contentParent = this.deviceMatrix(node.parent);
    const w = this.renderer.getWidth();
    const h = this.renderer.getHeight();

    // Region = content box, intersected with the layers' union only when no layer is inverted.
    let maskBox: DeviceRect | null = null;
    let inverted = false;
    for (const layer of layers) {
      if (isInvertedMode(layer.mode)) {
        inverted = true;
        break;
      }
      maskBox = unionDeviceRects(
        maskBox,
        subtreeDeviceBounds(
          layer.source,
          this.deviceMatrix(layer.source.parent),
          w,
          h,
          true,
        ),
      );
    }
    const region = maskDeviceBounds(
      subtreeDeviceBounds(node, contentParent, w, h, true),
      maskBox,
      inverted,
    );
    if (!region) return;

    const drawContent = () => {
      this.renderer.setTransform(contentParent);
      this.renderNode(node, MASK_CONTENT, contentAlpha, "auto", group);
    };
    this.composite(
      node,
      "mask",
      () =>
        `${maskLayersKey(layers, node, (n) => this.deviceMatrix(n))}|${contentParent.join(",")}|${contentAlpha}|${regionKey(region)}`,
      region,
      () => {
        if (layers.length === 1) {
          this.renderer.compositeMask(
            layers[0].mode,
            drawContent,
            () => this.drawMaskSource(layers[0].source, node),
            region,
          );
        } else {
          this.renderer.compositeMask(
            "alpha",
            drawContent,
            () => this.drawMaskFold(layers, node, 0, region),
            region,
          );
        }
      },
    );
  }

  /** A mask source at its own world transform; shared ancestors' opacity already lands on the composite. */
  private drawMaskSource(source: SceneNode, masked: SceneNode): void {
    this.renderer.setTransform(this.deviceMatrix(source.parent));
    this.renderNode(source, MASK_SOURCE, unsharedAlpha(source, masked));
  }

  /** Alpha coverage of one layer: the source itself, or an opaque region masked by it in its mode. */
  private drawLayerCoverage(
    layer: MaskLayer,
    masked: SceneNode,
    region: DeviceRect,
  ): void {
    if (layer.mode === "alpha") {
      this.drawMaskSource(layer.source, masked);
      return;
    }
    this.renderer.compositeMask(
      layer.mode,
      () => this.fillRegion(region),
      () => this.drawMaskSource(layer.source, masked),
      region,
    );
  }

  /** CSS mask-composite fold: layer i composited over the result of layers i+1..n as alpha coverage. */
  // NOTE: exclude draws s·(1-d) then d·(1-s) source-over, exact only for hard-edged coverage; a native xor primitive would be exact.
  private drawMaskFold(
    layers: MaskLayer[],
    masked: SceneNode,
    i: number,
    region: DeviceRect,
  ): void {
    const layer = layers[i];
    if (i === layers.length - 1) {
      this.drawLayerCoverage(layer, masked, region);
      return;
    }
    const top = () => this.drawLayerCoverage(layer, masked, region);
    const below = () => this.drawMaskFold(layers, masked, i + 1, region);
    switch (layer.composite) {
      case "add":
        below();
        top();
        break;
      case "intersect":
        this.renderer.compositeMask("alpha", top, below, region);
        break;
      case "subtract":
        this.renderer.compositeMask("alpha-invert", top, below, region);
        break;
      case "exclude":
        this.renderer.compositeMask("alpha-invert", top, below, region);
        this.renderer.compositeMask("alpha-invert", below, top, region);
        break;
    }
  }

  /** Opaque white over a device rect, the base an inverted or luminance layer cuts its coverage from. */
  private fillRegion(r: DeviceRect): void {
    this.renderer.save();
    this.renderer.setTransform(IDENTITY_MATRIX);
    this.solidPaint("#ffffff");
    this.renderer.setTrim(null);
    this.renderer.setDash(EMPTY_DASH, 0);
    this.renderer.setPaintOrder("normal");
    this.renderer.setOpacity(1);
    this.renderer.drawRect(r.x, r.y, r.width, r.height);
    this.renderer.restore();
  }

  /** Paint count past which an opacity or blend can change pixels when applied per paint. */
  private needsGroup(node: SceneNode): boolean {
    const normal = node.mixBlendMode === "normal";
    if (normal && (node.opacity >= 1 || node.opacity <= 0)) return false;
    if (!this.renderer.compositeGroup) return false;
    const own = ownPaintCount(node);
    if (own >= 2) return true;
    const total = subtreePaintCount(node, 2);
    // A blend on a node whose only paint is a descendant still has to reach that paint.
    return total >= 2 || (!normal && own === 0 && total === 1);
  }

  /** Isolated group composite; false when the renderer declines, so the caller draws inline. */
  private renderGroup(
    node: SceneNode,
    opts: RenderOpts,
    inheritedAlpha: number,
  ): boolean {
    const parentWorld = this.deviceMatrix(node.parent);
    const paintSource = opts.paintSource ?? false;
    const region = subtreeDeviceBounds(
      node,
      parentWorld,
      this.renderer.getWidth(),
      this.renderer.getHeight(),
      paintSource,
    );
    if (!region) return true;
    const opacity = inheritedAlpha * node.opacity;
    const blend = node.mixBlendMode;
    const draw = () => {
      this.renderer.setTransform(parentWorld);
      this.renderNode(node, opts, 1, "auto", "isolated");
    };
    // Content token excludes the node's own opacity/blend, so a fade alone re-blits the raster.
    const token = this.renderer.cacheComposite
      ? subtreeToken(node, true)
      : null;
    if (token === null)
      return this.renderer.compositeGroup!(opacity, blend, draw, region);
    return this.renderer.cacheComposite!(
      `${this.nodeKey(node)}:group${paintSource ? "S" : ""}${opts.skipMask ? "M" : ""}`,
      `${token}|${parentWorld.join(",")}|${regionKey(region)}`,
      region,
      draw,
      opacity,
      blend,
    );
  }

  /** Offscreen at device space; filter lengths are pre-scaled by world scale since ctx.filter CTM handling varies. */
  private renderFilter(
    node: SceneNode,
    opts: RenderOpts,
    inheritedAlpha: number,
    ops: FilterOp[],
    group: WrapperPass,
  ): void {
    const parentWorld = this.deviceMatrix(node.parent);
    const paintSource = opts.paintSource ?? false;
    const planKey = `${parentWorld.join(",")}|${paintSource}`;
    let plan = this.filterPlans.get(node);
    if (!plan || plan.key !== planKey) {
      plan = {
        key: planKey,
        ...this.planFilter(node, parentWorld, ops, paintSource),
      };
      this.filterPlans.set(node, plan);
    }
    // All ops identity at this scale: draw inline, skip the offscreen.
    const { css, region } = plan;
    if (css === null) {
      this.renderNode(node, opts, inheritedAlpha, "inline", group);
      return;
    }
    if (!region) return;
    const clip = resolveClip(node);
    if (clip) {
      // Its own bracket, so a retained backend clips a wrapper and not the parent.
      this.renderer.beginNode?.(`${this.nodeKey(node)}$clip`);
      this.renderer.save();
      this.renderer.setTransform(this.deviceMatrix(node));
      this.renderer.setFillRule(node.fillRule);
      this.renderer.clip(clip);
      this.renderer.setTransform(parentWorld);
    }
    this.composite(
      node,
      // Variant in the key so mask-content and normal-walk rasters don't evict each other.
      `filter${paintSource ? "S" : ""}${opts.skipMask ? "M" : ""}`,
      () =>
        `${css}|${parentWorld.join(",")}|${inheritedAlpha}|${regionKey(region)}`,
      region,
      () =>
        this.renderer.compositeFilter!(
          css,
          () => {
            this.renderer.setTransform(parentWorld);
            this.renderNode(node, opts, inheritedAlpha, "isolated", group);
          },
          region,
        ),
    );
    if (clip) {
      this.renderer.restore();
      this.renderer.endNode?.();
    }
  }

  private planFilter(
    node: SceneNode,
    parentWorld: Matrix3x3,
    ops: FilterOp[],
    paintSource: boolean,
  ): { css: string | null; region: DeviceRect | null } {
    const world = this.deviceMatrix(node);
    // User-space filters (SVG) already get the parent's scale; pass only the local part.
    const scale = this.renderer.filtersUseUserSpace?.()
      ? matrixScale(world) / (matrixScale(parentWorld) || 1)
      : matrixScale(world);
    const css = filterToCSS(ops, scale);
    if (css === null) return { css: null, region: null };
    const region = subtreeDeviceBounds(
      node,
      parentWorld,
      this.renderer.getWidth(),
      this.renderer.getHeight(),
      paintSource,
    );
    return { css, region };
  }

  /** Inflated (outer) or punched-out (inset) shapes, blurred via compositeFilter; sharp without filter support. */
  private drawBoxShadows(node: SceneNode, alpha: number, inset: boolean): void {
    if (!node.boxShadow) return;
    const shadows = node.boxShadow.filter(
      (s): s is Extract<FilterOp, { type: "drop-shadow" }> =>
        s.type === "drop-shadow" &&
        isGeometricShadow(node, s) &&
        (s.inset ?? false) === inset,
    );
    if (shadows.length === 0) return;
    const world = this.deviceMatrix(node);
    const scale = matrixScale(world);
    const clip = inset ? shapeClip(node.shapeData) : null;
    // CSS paints the first-listed shadow on top; draw back-to-front.
    for (let i = shadows.length - 1; i >= 0; i--) {
      const s = shadows[i];
      const spread = s.spread ?? 0;
      const commands = inset
        ? insetShadowCommands(node.shapeData, s.dx, s.dy, spread)
        : shapeOutline(node.shapeData, s.dx, s.dy, spread);
      if (!commands) continue;
      const draw = () => {
        this.renderer.setTransform(world);
        this.renderer.save();
        this.solidPaint(s.color);
        this.renderer.setFillRule(inset ? "evenodd" : "nonzero");
        this.renderer.setOpacity(alpha);
        if (inset && clip) this.renderer.clip(clip);
        this.renderer.drawPath(commands);
        this.renderer.restore();
      };
      const blur = s.blur * scale;
      // NOTE: no region, so this claims the full buffer; pass the shadow's device rect to fix.
      if (blur > 0 && this.canFilter()) {
        this.renderer.compositeFilter!(`blur(${blur}px)`, draw);
      } else {
        this.renderer.save();
        draw();
        this.renderer.restore();
      }
    }
  }
}

const EMPTY_DASH: number[] = [];

/** Bound properties whose percentages are fractions of 1. */
const FRACTION_PROPS = new Set([
  "opacity",
  "trim-start",
  "trim-end",
  "trim-offset",
  "offset-distance",
]);

/** Clamps what an overshooting easing pushes out of CSS range; canvas throws on a negative radius and ignores other bad values. */
function clampToRange(node: SceneNode): void {
  node.opacity = clamp01(node.opacity);
  if (node.strokeWidth < 0) node.strokeWidth = 0;
  const sd = node.shapeData;
  if (sd.type === "circle") {
    if (sd.r < 0) sd.r = 0;
  } else if (sd.type === "rect" || sd.type === "ellipse") {
    if (sd.rx < 0) sd.rx = 0;
    if (sd.ry < 0) sd.ry = 0;
    if (sd.type === "rect" && sd.cornerRadii?.some((r) => r < 0)) {
      const [tl, tr, br, bl] = sd.cornerRadii;
      sd.cornerRadii = [
        Math.max(0, tl),
        Math.max(0, tr),
        Math.max(0, br),
        Math.max(0, bl),
      ];
    }
  } else if (sd.type === "text" && sd.fontSize < 0) sd.fontSize = 0;
  if (node.clipPath?.type === "circle" && node.clipPath.r < 0)
    node.clipPath.r = 0;
}

/** Page events that change what a frame reads: `media.*` inputs and web fonts. Empty outside a browser. */
function pageTargets(): [EventTarget, string][] {
  const out: [EventTarget, string][] = [];
  // React Native has a `window` with no events.
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  )
    out.push([window, "resize"]);
  if (typeof matchMedia !== "undefined")
    for (const q of ["(prefers-reduced-motion: reduce)", "(hover: hover)"])
      out.push([matchMedia(q), "change"]);
  if (typeof document !== "undefined" && document.fonts)
    out.push([document.fonts, "loadingdone"]);
  return out;
}

function isInvertedMode(mode: MaskMode): boolean {
  return mode === "alpha-invert" || mode === "luminance-invert";
}

/** Everything a multi-layer mask raster depends on besides content tokens. */
function maskLayersKey(
  layers: MaskLayer[],
  masked: SceneNode,
  world: (n: SceneNode | null) => Matrix3x3,
): string {
  let key = "";
  for (const l of layers)
    key += `${l.mode}:${l.composite}:${world(l.source.parent).join(",")}:${unsharedAlpha(l.source, masked)};`;
  return key;
}

/** Paints the node itself issues (fill, stroke, shadow, multi-line text); each may overlap the others. */
function ownPaintCount(node: SceneNode): number {
  const sd = node.shapeData;
  if (sd.type === "group") return 0;
  if (sd.type === "image") return sd.src ? 1 : 0;
  let n = 0;
  if (node.fill || node.fillGradient) n++;
  if ((node.stroke || node.strokeGradient) && node.strokeWidth > 0) n++;
  if (sd.type === "text" && sd.content.includes("\n")) n *= 2;
  if (node.boxShadow && node.boxShadow.length > 0) n++;
  return n;
}

/** Paints in the walked subtree, counting up to `limit`; mirrors the walk's visibility gating. */
function subtreePaintCount(node: SceneNode, limit: number): number {
  let n = ownPaintCount(node);
  for (const child of node.children) {
    if (n >= limit) break;
    if (child.hidden || child.displayNone || child.isMaskSource) continue;
    n += subtreePaintCount(child, limit - n);
  }
  return n;
}

function regionKey(r: DeviceRect): string {
  return `${r.x},${r.y},${r.width},${r.height}`;
}

/** Opacity of the source's ancestors below its lowest common ancestor with the masked node. */
function unsharedAlpha(source: SceneNode, masked: SceneNode): number {
  let alpha = 1;
  for (let n = source.parent; n && !isAncestorOrSelf(n, masked); n = n.parent)
    alpha *= n.opacity;
  return alpha;
}

function isAncestorOrSelf(a: SceneNode, node: SceneNode): boolean {
  for (let n: SceneNode | null = node; n; n = n.parent)
    if (n === a) return true;
  return false;
}

export function wrapTime(t: number, duration: number): number {
  if (duration > 0 && t >= duration) return t % duration;
  return t;
}
