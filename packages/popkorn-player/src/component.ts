import { parse } from "@popkorn/parser";
import { Canvas2DRenderer } from "./renderer/canvas2d.js";
import { SVGRenderer } from "./renderer/svg.js";
import { type ClickDetail, RenderLoop } from "./runtime/loop.js";
import { type TimelineTrack, timelineTracks } from "./runtime/timeline.js";
import {
  capBackingDpr,
  computeViewport,
  type FitMode,
  viewportMatrix,
} from "./runtime/viewport.js";
import { buildSceneGraph } from "./scene/builder.js";
import { invertMatrix, transformPoint } from "./scene/matrix.js";
import {
  findNodeById,
  nodeKey,
  nodeQuad,
  type Quad,
  resolveNodeRef,
  sceneToNodeParent,
} from "./scene/quad.js";
import { computeWorldMatrixFromRoot } from "./scene/transform.js";
import { forEachNode } from "./scene/walk.js";

// Inert stub base class when there's no DOM (RN, bun tests) so the barrel import stays headless-safe.
const HTMLElementBase: typeof HTMLElement =
  typeof HTMLElement !== "undefined"
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

// <popkorn-player src="scene.css" loop controls fit="contain">; set `.source` for inline DSL text.
export class PopkornPlayer extends HTMLElementBase {
  private canvas: HTMLCanvasElement;
  // Created lazily when renderer="svg".
  private svg: SVGSVGElement | null = null;
  // Not named `renderer`: a same-named field would swallow React's `el.renderer = 'svg'` prop write.
  private backend: Canvas2DRenderer | SVGRenderer | null = null;
  private useSvg = false;
  private renderLoop: RenderLoop | null = null;
  private _source: string = "";
  // Bumped per load request; a fetch resolving with a stale token is dropped.
  private _loadToken = 0;

  // From `:root`, falling back to width/height attrs.
  private sceneWidth: number = 400;
  private sceneHeight: number = 300;

  private intersectionObserver: IntersectionObserver | null = null;
  private onScreen = true;
  private resizeObserver: ResizeObserver | null = null;
  private _resizeRaf: number | null = null;
  private _lastSize: { bw: number; bh: number; dpr: number } | null = null;
  // Editor previews while non-interactive; re-applied after a rebuild, dropped when stale.
  private previewStates = new Map<string, string>();
  private previewPointer: { ref: string; kind: "hover" | "active" } | null =
    null;

  private controlsEl: HTMLDivElement;
  private playBtn: HTMLButtonElement;
  private scrub: HTMLInputElement;
  private timeEl: HTMLSpanElement;
  private scrubbing = false;
  private wasPlaying = false;
  // Last cursor written, so the DOM is touched only on change.
  private _lastCursor = "";

  static get observedAttributes() {
    return [
      "src",
      "width",
      "height",
      "background",
      "loop",
      "controls",
      "fit",
      "autoplay",
      "renderer",
      "interactive",
    ];
  }

  constructor() {
    super();

    const shadow = this.attachShadow({ mode: "open" });

    this.canvas = document.createElement("canvas");

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: block;
        position: relative;
        width: var(--pc-width, 400px);
        aspect-ratio: var(--pc-aspect, 4 / 3);
        max-width: 100%;
      }
      canvas, svg {
        /* Host page text CSS must not restyle scene text; offscreen buffers never see it. */
        font-feature-settings: normal;
        font-variation-settings: normal;
        font-kerning: auto;
        font-optical-sizing: auto;
        font-variant: normal;
        letter-spacing: normal;
        word-spacing: normal;
        text-rendering: auto;
        -webkit-font-smoothing: auto;
        display: block;
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        /* Fill the host, but reserve the controls bar's height at the bottom so
           the scene renders above it rather than under it (var is 0 when the
           controls are hidden). An explicit height is required: <canvas>/<svg>
           are replaced elements, so top/bottom insets don't stretch them —
           height:auto would fall back to the intrinsic backing-store size. */
        height: calc(100% - var(--pc-controls-h, 0px));
      }
      .pc-controls {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 32px;
        box-sizing: border-box;
        display: none;
        align-items: center;
        gap: 8px;
        padding: 0 10px;
        background: rgba(0, 0, 0, 0.55);
        font: 12px system-ui, -apple-system, sans-serif;
        color: #fff;
        user-select: none;
      }
      .pc-controls button {
        background: none;
        border: none;
        color: #fff;
        cursor: pointer;
        font-size: 13px;
        line-height: 1;
        padding: 0;
        width: 18px;
      }
      .pc-controls input[type="range"] {
        flex: 1;
        min-width: 40px;
        accent-color: #4ecdc4;
        cursor: pointer;
      }
      .pc-time {
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .pc-controls slot {
        display: contents;
      }
    `;

    this.controlsEl = document.createElement("div");
    this.controlsEl.className = "pc-controls";

    this.playBtn = document.createElement("button");
    this.playBtn.type = "button";
    this.playBtn.textContent = "❚❚";
    this.playBtn.addEventListener("click", () => this.togglePlay());

    this.scrub = document.createElement("input");
    this.scrub.type = "range";
    this.scrub.min = "0";
    this.scrub.max = "0";
    this.scrub.step = "1";
    this.scrub.value = "0";
    this.scrub.addEventListener("input", () => this.onScrubInput());
    this.scrub.addEventListener("change", () => this.onScrubChange());

    this.timeEl = document.createElement("span");
    this.timeEl.className = "pc-time";
    this.timeEl.textContent = "0:00.0 / 0:00.0";

    const controlsEndSlot = document.createElement("slot");
    controlsEndSlot.name = "controls-end";

    this.controlsEl.append(
      this.playBtn,
      this.scrub,
      this.timeEl,
      controlsEndSlot,
    );

    shadow.append(style, this.canvas, this.controlsEl);
  }

  connectedCallback() {
    this.adoptEarlyProperties();

    if (typeof ResizeObserver !== "undefined") {
      // Coalesce resize bursts (splitter drags) into one realloc + repaint per frame.
      this.resizeObserver = new ResizeObserver(() => {
        if (this._resizeRaf !== null) return;
        this._resizeRaf = requestAnimationFrame(() => {
          this._resizeRaf = null;
          this.syncSize();
        });
      });
      this.resizeObserver.observe(this);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this.intersectionObserver = new IntersectionObserver((entries) => {
        this.onScreen = entries[entries.length - 1].isIntersecting;
        this.renderLoop?.setVisible(this.onScreen);
      });
      this.intersectionObserver.observe(this);
    }

    if (this._source) {
      this.initializePlayer();
    }
  }

  /** Properties set before the element was defined shadow the accessors; route them through. */
  private adoptEarlyProperties(): void {
    const own = this as unknown as Record<string, unknown>;
    for (const name of [...PopkornPlayer.observedAttributes, "source"]) {
      const early = Object.getOwnPropertyDescriptor(this, name);
      if (!early) continue;
      delete own[name];
      if (name === "source") {
        // Not the setter: connectedCallback initializes once for everything.
        this._loadToken++;
        this._source = early.value;
      } else own[name] = early.value;
    }
  }

  disconnectedCallback() {
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.onScreen = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this._resizeRaf !== null) {
      cancelAnimationFrame(this._resizeRaf);
      this._resizeRaf = null;
    }
    this.renderLoop?.getInputTracker().detach();
    this.stop();
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ) {
    // Skip no-op attribute writes: a rebuild would discard machine and interaction state.
    if (oldValue === newValue) return;
    switch (name) {
      case "src":
        if (newValue !== null) {
          this.loadFromUrl(newValue);
        }
        break;
      case "width":
      case "height":
        // Fallback scene size (no :root stage config); re-fit.
        this.syncSize();
        break;
      case "background":
        if (this.renderLoop) {
          this.renderLoop.setBackgroundColor(newValue);
        }
        break;
      case "loop":
        this.renderLoop?.setLoop(this.boolAttr("loop"));
        break;
      case "controls":
        this.refreshControls();
        break;
      case "fit":
        this._lastSize = null;
        this.syncSize();
        break;
      case "interactive":
        if (this.interactive) {
          this.previewStates.clear();
          this.previewPointer = null;
        }
        this.renderLoop?.setInteractive(this.interactive);
        break;
      case "renderer": {
        // Backend swap re-inits, restoring timeline position and play state.
        if (!this.renderLoop) break; // not initialized yet; init will read it
        const t = this.currentTime;
        const wasPaused = this.paused;
        void this.initializePlayer().then(() => {
          this.seek(t);
          if (wasPaused) this.pause();
        });
        break;
      }
      // `autoplay` only affects the initial start.
    }
  }

  /** `"canvas"` (default) or `"svg"`; reflected so React's property writes take effect. */
  get renderer(): string | null {
    return this.getAttribute("renderer");
  }

  set renderer(value: string | null) {
    this.reflect("renderer", value);
  }

  get source(): string {
    return this._source;
  }

  set source(value: string) {
    this._loadToken++; // supersede any in-flight src fetch
    this._source = value;
    if (this.isConnected) {
      this.initializePlayer();
    }
  }

  /** Any URL `fetch()` understands; for inline DSL text set `.source`. */
  get src(): string | null {
    return this.getAttribute("src");
  }

  set src(value: string | null) {
    this.reflect("src", value);
  }

  private async loadFromUrl(url: string): Promise<void> {
    const token = ++this._loadToken;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
      const text = await res.text();
      if (token !== this._loadToken) return; // superseded by a newer load
      this._source = text;
      if (this.isConnected) this.initializePlayer();
    } catch (error) {
      if (token !== this._loadToken) return;
      console.error("PopkornPlayer: Failed to load src", error);
      this.dispatchEvent(
        new CustomEvent("popkorn:error", { detail: { error } }),
      );
    }
  }

  get width(): number {
    return this.canvas.width;
  }

  set width(value: number) {
    this.setAttribute("width", String(value));
  }

  get height(): number {
    return this.canvas.height;
  }

  set height(value: number) {
    this.setAttribute("height", String(value));
  }

  get background(): string | null {
    return this.getAttribute("background");
  }

  set background(value: string | null) {
    this.reflect("background", value || null);
  }

  get loop(): boolean {
    return this.boolAttr("loop");
  }

  set loop(value: boolean) {
    this.reflect("loop", value ? "" : null);
  }

  get controls(): boolean {
    return this.boolAttr("controls");
  }

  set controls(value: boolean) {
    this.reflect("controls", value ? "" : null);
  }

  /** Default TRUE, unlike HTML media: only `autoplay="false"` disables it. */
  get autoplay(): boolean {
    return this.getAttribute("autoplay") !== "false";
  }

  set autoplay(value: boolean) {
    this.setAttribute("autoplay", value ? "true" : "false");
  }

  /** contain | cover | fill | none */
  get fit(): FitMode {
    const v = this.getAttribute("fit");
    return v === "cover" || v === "fill" || v === "none" ? v : "contain";
  }

  set fit(value: FitMode) {
    this.setAttribute("fit", value);
  }

  /** Default TRUE: `interactive="false"` suspends :hover/:active and cursor changes, freezes input() at rest values and holds machines in `initial`. */
  get interactive(): boolean {
    return this.getAttribute("interactive") !== "false";
  }

  set interactive(value: boolean) {
    this.setAttribute("interactive", value ? "true" : "false");
  }

  play(): void {
    if (this.renderLoop?.running) this.renderLoop.resume();
    else this.renderLoop?.start();
    this.syncPlayButton();
  }

  stop(): void {
    this.renderLoop?.stop();
  }

  reset(): void {
    this.renderLoop?.reset();
  }

  /** Freeze the timeline (interaction stays live). */
  pause(): void {
    this.renderLoop?.pause();
    this.syncPlayButton();
  }

  resume(): void {
    this.renderLoop?.resume();
    this.syncPlayButton();
  }

  /** Jump to `ms` and render it, even while paused. */
  seek(ms: number): void {
    this.renderLoop?.seek(ms);
    const d = this.duration;
    if (this.boolAttr("controls") && Number.isFinite(d)) {
      const shown = d > 0 ? Math.min(Math.max(0, ms), d) : 0;
      this.scrub.value = String(shown);
      this.setReadout(shown);
    }
  }

  /** Re-measures the surface and resizes the backing store; for host CSS transforms, which no ResizeObserver sees. */
  resize(): void {
    this.syncSize();
  }

  // --- Host variable API: sets before load are replayed on init; fire/get no-op until loaded ---
  private pendingVariables: Map<string, number | boolean | string> = new Map();

  /** Numbers/booleans feed bindings and machine inputs; a string is a paint color. */
  setVariable(name: string, value: number | boolean | string): void {
    const resolver = this.renderLoop?.getVariableResolver();
    if (resolver) {
      resolver.setVariable(name, value);
      this.renderLoop?.redraw();
    } else {
      this.pendingVariables.set(name, value);
    }
  }

  getVariable(name: string): number | boolean | string | undefined {
    return this.renderLoop?.getVariableResolver().getVariable(name);
  }

  /** A `trigger` variable fires for one frame; any other name is a machine `on event(name)`. */
  fire(name: string): void {
    if (!this.renderLoop) return;
    const resolver = this.renderLoop.getVariableResolver();
    if (resolver.getVariable(name) !== undefined) {
      resolver.fire(name);
    } else {
      this.renderLoop.enqueueMachineEvent(name);
    }
  }

  get currentTime(): number {
    return this.renderLoop?.currentTime ?? 0;
  }

  /** 0 when the scene has no animations. */
  get duration(): number {
    return this.renderLoop?.duration ?? 0;
  }

  get paused(): boolean {
    return this.renderLoop?.paused ?? true;
  }

  /** Serializable per-node animation snapshot for an external timeline UI. */
  getTimelineTracks(): TimelineTrack[] {
    const root = this.renderLoop?.getScene();
    return root ? timelineTracks(root) : [];
  }

  /** Each machine's current state and entry time (ms); refresh on `statechange`. */
  getMachineStates(): { machine: string; state: string; entryTime: number }[] {
    return this.renderLoop?.getStateMachineRunner().snapshot() ?? [];
  }

  /** Every machine's state names and initial state, in document order, for a state picker. */
  getMachines(): { machine: string; states: string[]; initial: string }[] {
    return this.renderLoop?.getStateMachineRunner().machines() ?? [];
  }

  /** Non-interactive only: hold `machine` in `state` (null = initial), entered at scene time 0; survives rebuilds. */
  setPreviewState(machine: string, state: string | null): boolean {
    if (!this.renderLoop?.setPreviewState(machine, state)) return false;
    if (state === null) this.previewStates.delete(machine);
    else this.previewStates.set(machine, state);
    this.renderLoop.redraw();
    return true;
  }

  /** Non-interactive only: show a node (id or `@` key) with its `:hover`/`:active` styles; null clears. */
  setPreviewPointerState(
    ref: string | null,
    kind: "hover" | "active" | null,
  ): boolean {
    const loop = this.renderLoop;
    if (!loop || this.interactive) return false;
    if (ref === null || kind === null) {
      loop.setPreviewPointer(null, "hover");
      this.previewPointer = null;
    } else {
      const node = this.resolveRef(ref);
      if (!node || !loop.setPreviewPointer(node, kind)) return false;
      this.previewPointer = { ref, kind };
    }
    loop.redraw();
    return true;
  }

  private reapplyPreviews(): void {
    const loop = this.renderLoop!;
    for (const [machine, state] of this.previewStates)
      if (!loop.setPreviewState(machine, state))
        this.previewStates.delete(machine);
    const pp = this.previewPointer;
    const node = pp && this.resolveRef(pp.ref);
    if (pp && !(node && loop.setPreviewPointer(node, pp.kind)))
      this.previewPointer = null;
  }

  // --- Editor geometry: viewport client px in and out; a ref is a "@…" node key or an id ---

  /** Corners of the node's local box (TL, TR, BR, BL) in viewport client px, at the current frame. */
  getNodeQuad(ref: string): Quad | null {
    const node = this.resolveRef(ref);
    const quad = node && nodeQuad(node);
    if (!quad) return null;
    const tracker = this.renderLoop!.getInputTracker();
    const out: Quad = [quad[0], quad[1], quad[2], quad[3]];
    for (let i = 0; i < 4; i++) {
      const c = tracker.sceneToClient(quad[i].x, quad[i].y);
      if (!c) return null;
      out[i] = c;
    }
    return out;
  }

  /** A client point in the node's parent space, where its translate is expressed. */
  pointToNodeParent(
    ref: string,
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null {
    const node = this.resolveRef(ref);
    if (!node) return null;
    const p = this.renderLoop!.getInputTracker().clientToScene(
      clientX,
      clientY,
    );
    return p && sceneToNodeParent(node, p);
  }

  /** A client point in the node's own local space, where its geometry (`d`, `x`, …) is expressed. */
  pointToNodeLocal(
    ref: string,
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null {
    const node = this.resolveRef(ref);
    if (!node) return null;
    const p = this.renderLoop!.getInputTracker().clientToScene(
      clientX,
      clientY,
    );
    if (!p) return null;
    const m = invertMatrix(computeWorldMatrixFromRoot(node));
    return transformPoint(m, p.x, p.y);
  }

  /** Key of the first node with `id` in document order. */
  getNodeKey(id: string): string | null {
    const root = this.renderLoop?.getScene();
    const node = root && findNodeById(root, id);
    return node ? nodeKey(node) : null;
  }

  /** Topmost shape under a client point, without crediting interactive ancestors; `tolerance` (client px) also picks outlines and strokes. */
  hitTestAt(
    clientX: number,
    clientY: number,
    options?: { tolerance?: number },
  ): { id: string; key: string; selector: string; path: string[] } | null {
    const loop = this.renderLoop;
    const tracker = loop?.getInputTracker();
    const p = tracker?.clientToScene(clientX, clientY);
    if (!p) return null;
    const tol = options?.tolerance;
    let sceneTol: number | undefined;
    if (tol !== undefined && Number.isFinite(tol) && tol >= 0) {
      // Client px → scene units through the same mapping as the point (fit, DPR, CSS zoom).
      const q = tracker!.clientToScene(clientX + tol, clientY);
      sceneTol = q ? Math.hypot(q.x - p.x, q.y - p.y) : 0;
    }
    const hit = loop!.hitTestShapeAt(p, sceneTol);
    return hit
      ? { id: hit.id, key: hit.key, selector: hit.selector, path: hit.path }
      : null;
  }

  /** Editor drag preview: affine `[a, b, c, d, e, f]` (DOMMatrix order) in the node's parent space, applied outside its local transform; `null` clears. */
  setPreviewTransform(ref: string, matrix: number[] | null): boolean {
    const node = this.resolveRef(ref);
    if (!node) return false;
    if (matrix === null) {
      node.previewTransform = null;
    } else {
      if (matrix.length !== 6 || !matrix.every(Number.isFinite)) return false;
      const [a, b, c, d, e, f] = matrix;
      node.previewTransform = [a, c, e, b, d, f, 0, 0, 1];
    }
    this.renderLoop!.redraw();
    return true;
  }

  /** Drops every preview transform; a new `source` drops them too. */
  clearPreviewTransforms(): void {
    const root = this.renderLoop?.getScene();
    if (!root) return;
    forEachNode(root, (n) => {
      n.previewTransform = null;
    });
    this.renderLoop!.redraw();
  }

  private resolveRef(ref: string) {
    const root = this.renderLoop?.getScene();
    return root ? resolveNodeRef(root, ref) : null;
  }

  private boolAttr(name: string): boolean {
    const v = this.getAttribute(name);
    return v !== null && v !== "false";
  }

  // null removes the attribute.
  private reflect(name: string, value: string | null): void {
    if (value === null) this.removeAttribute(name);
    else this.setAttribute(name, value);
  }

  private async initializePlayer(): Promise<void> {
    this.stop();
    this.renderLoop?.getInputTracker().detach();

    if (!this._source) {
      return;
    }

    try {
      const ast = parse(this._source);

      this.sceneWidth =
        ast.canvas?.width ?? parseInt(this.getAttribute("width") || "400", 10);
      this.sceneHeight =
        ast.canvas?.height ??
        parseInt(this.getAttribute("height") || "300", 10);

      // Default host size = scene aspect (overridable by the parent's CSS).
      this.style.setProperty("--pc-width", `${this.sceneWidth}px`);
      this.style.setProperty(
        "--pc-aspect",
        `${this.sceneWidth} / ${this.sceneHeight}`,
      );

      const sceneRoot = buildSceneGraph(ast);

      // The fit/DPR viewport folds into loop transforms, so both backends share it.
      this.useSvg = this.getAttribute("renderer") === "svg";
      const surface = this.useSvg ? this.ensureSvg() : this.canvas;
      this.canvas.style.display = this.useSvg ? "none" : "block";
      if (this.svg) this.svg.style.display = this.useSvg ? "block" : "none";
      this.backend = this.useSvg
        ? new SVGRenderer(this.svg!)
        : new Canvas2DRenderer(this.canvas);
      this._lastSize = null;
      this.renderLoop = new RenderLoop(this.backend);
      this.renderLoop.setScene(sceneRoot);
      this.renderLoop.setSceneSize(this.sceneWidth, this.sceneHeight);
      // Artboard clipping on by default; `:root { overflow: visible }` opts out.
      this.renderLoop.setClip(ast.canvas?.overflow !== "visible");
      this.renderLoop.setLoop(this.boolAttr("loop"));
      this.renderLoop.setInteractive(this.interactive);
      this.reapplyPreviews();
      this.renderLoop.setFrameCallback((t) => this.onFrame(t));
      // Non-looping end -> `complete` once; looping/machine scenes never fire it.
      this.renderLoop.setCompleteCallback(() => {
        this.dispatchEvent(new CustomEvent("popkorn:complete"));
      });
      this.renderLoop.setMachineEventCallback((o) => {
        if (o.type === "statechange") {
          this.dispatchEvent(
            new CustomEvent("popkorn:statechange", {
              detail: { machine: o.machine, from: o.from, to: o.to },
            }),
          );
        } else {
          this.dispatchEvent(
            new CustomEvent("popkorn:machine-event", {
              detail: { machine: o.machine, name: o.name },
            }),
          );
        }
      });
      // Click = press+release on the same node; fires with or without machines.
      this.renderLoop.setClickCallback((detail: ClickDetail) => {
        this.dispatchEvent(new CustomEvent("popkorn:click", { detail }));
      });

      // Explicit attr wins, else the authored `:root` background.
      const bg =
        this.getAttribute("background") ?? ast.canvas?.background ?? null;
      if (bg) {
        this.renderLoop.setBackgroundColor(bg);
      }

      const variableResolver = this.renderLoop.getVariableResolver();
      variableResolver.setVariables(ast.variables);

      // Replay setVariable() calls made before load.
      for (const [name, value] of this.pendingVariables) {
        variableResolver.setVariable(name, value);
      }
      this.pendingVariables.clear();

      const inputTracker = this.renderLoop.getInputTracker();
      inputTracker.attach(surface as HTMLCanvasElement);

      this.syncSize();

      this.renderLoop.setVisible(this.onScreen);

      // Autoplay off: the loop still runs for interaction, timeline frozen at 0.
      this.renderLoop.start();
      if (!this.autoplay) {
        this.renderLoop.pause();
      }

      this.refreshControls();

      this.dispatchEvent(
        new CustomEvent("popkorn:ready", {
          detail: { sceneRoot, duration: this.duration },
        }),
      );
    } catch (error) {
      console.error("PopkornPlayer: Failed to initialize", error);
      this.dispatchEvent(
        new CustomEvent("popkorn:error", { detail: { error } }),
      );
    }
  }

  private ensureSvg(): SVGSVGElement {
    if (!this.svg) {
      this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      // Before the controls overlay so the overlay stays on top.
      this.shadowRoot!.insertBefore(this.svg, this.controlsEl);
    }
    return this.svg;
  }

  /** Backing store = surface size × DPR; recomputes the fit viewport shared with input mapping. */
  private syncSize(): void {
    if (!this.renderLoop) return;

    // Measure the surface (inset above the controls bar), not the host.
    const surface: Element = this.useSvg && this.svg ? this.svg : this.canvas;
    const rect = surface.getBoundingClientRect();
    const elemW = rect.width || this.sceneWidth;
    const elemH = rect.height || this.sceneHeight;
    const rawDpr =
      (typeof window !== "undefined" && window.devicePixelRatio) || 1;
    // A bitmap has a size ceiling (CSS-zoomed ancestors inflate rect); SVG doesn't.
    const dpr = this.useSvg ? rawDpr : capBackingDpr(elemW, elemH, rawDpr);

    const bw = Math.max(1, Math.round(elemW * dpr));
    const bh = Math.max(1, Math.round(elemH * dpr));
    // Observer fires without a real size change; skip the realloc + repaint.
    const last = this._lastSize;
    if (last && last.bw === bw && last.bh === bh && last.dpr === dpr) return;
    this._lastSize = { bw, bh, dpr };
    this.backend?.resize(bw, bh);

    const vp = computeViewport(
      this.sceneWidth,
      this.sceneHeight,
      elemW,
      elemH,
      dpr,
      this.fit,
    );
    this.renderLoop.setViewport(viewportMatrix(vp));
    this.renderLoop.getInputTracker().setViewport(vp, bw, bh);

    // Resizing cleared the surface; repaint now, or an idle player shows a blank frame.
    this.renderLoop.redraw();
  }

  // --- Controls ---

  private togglePlay(): void {
    if (!this.renderLoop) return;
    if (this.renderLoop.paused) this.resume();
    else this.pause();
    this.syncPlayButton();
  }

  private onScrubInput(): void {
    if (!this.scrubbing) {
      this.wasPlaying = !this.paused;
      this.scrubbing = true;
    }
    this.pause();
    const t = Number(this.scrub.value);
    this.seek(t);
    this.setReadout(t);
  }

  private onScrubChange(): void {
    this.scrubbing = false;
    if (this.wasPlaying) this.resume();
    this.syncPlayButton();
  }

  private syncPlayButton(): void {
    this.playBtn.textContent = this.paused ? "▶" : "❚❚";
  }

  private setReadout(ms: number): void {
    this.timeEl.textContent = `${formatTime(ms)} / ${formatTime(this.duration)}`;
  }

  /** Per-frame tick: advances the scrubber + readout unless dragging. */
  private onFrame(t: number): void {
    // Fires every frame even with controls hidden (drives external timelines).
    const d = this.duration;
    this.dispatchEvent(
      new CustomEvent("popkorn:timeupdate", {
        detail: { time: d > 0 ? Math.min(t, d) : 0, duration: d },
      }),
    );
    // Mirror the hovered node's `cursor: pointer`; hover is already resolved by the interaction manager.
    this.syncCursor();
    if (!this.boolAttr("controls")) return;
    // Unbounded: scrubber and readout are hidden.
    if (!this.scrubbing && Number.isFinite(d)) {
      // Animation-less scenes (d = 0) free-run; clamp the readout.
      const shown = d > 0 ? Math.min(t, d) : 0;
      this.scrub.value = String(shown);
      this.setReadout(shown);
    }
  }

  private syncCursor(): void {
    const hovered = this.renderLoop?.getInteractionManager().getHoveredNode();
    const cursor = hovered?.cursorPointer ? "pointer" : "";
    if (cursor === this._lastCursor) return;
    this._lastCursor = cursor;
    const surface = this.useSvg && this.svg ? this.svg : this.canvas;
    surface.style.cursor = cursor;
  }

  private refreshControls(): void {
    const show = this.boolAttr("controls");
    this.controlsEl.style.display = show ? "flex" : "none";
    // Reserve the bar's height so the surface doesn't render under it; re-fit.
    this.style.setProperty("--pc-controls-h", show ? "32px" : "0px");
    this.syncSize();
    if (!show) return;
    const d = this.duration;
    const finite = Number.isFinite(d);
    // Unbounded scenes have no endpoint: play/pause only (like Rive's state machines).
    this.scrub.style.display = finite ? "" : "none";
    this.timeEl.style.display = finite ? "" : "none";
    this.scrub.max = String(finite ? d : 0);
    this.scrub.disabled = !finite || d <= 0;
    this.scrub.value = String(this.currentTime);
    this.syncPlayButton();
    if (finite) this.setReadout(this.currentTime);
  }
}

/** m:ss.t */
function formatTime(ms: number): string {
  const totalSeconds = Math.max(0, ms) / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const tenths = Math.floor((totalSeconds * 10) % 10);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

export function registerPopkornPlayer(): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("popkorn-player")) {
    customElements.define("popkorn-player", PopkornPlayer);
  }
}

// No-op where `customElements` is absent (RN/Hermes may polyfill `window` without it).
registerPopkornPlayer();
