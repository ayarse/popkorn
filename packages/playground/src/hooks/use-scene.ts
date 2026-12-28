import { parse, serialize } from "@popkorn/parser";
import {
  useLocation,
  useMatch,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { findExample } from "@/examples";
import { track } from "@/lib/analytics";
import {
  type ExportTarget,
  readExportTarget,
  writeExportTarget,
} from "@/lib/export-target";
import {
  buildImportResult,
  bytes,
  gzipSizes,
  type ImportResult,
  type SizeDelta,
} from "@/lib/import-size";
import {
  drafts,
  markOpening,
  type SceneDraft,
  unopenedDraft,
} from "@/lib/scene-draft";
import { SourceHistory } from "@/lib/source-history";
import { loadChunk } from "@/lib/stale";
import { PENDING_LOTTIE_KEY } from "@/routes/-landing";
import { PENDING_SVG_KEY } from "@/routes/svg-to-lottie";

// Detects pasted SVG markup (vs Lottie JSON) — leading xml decl / comments then <svg.
const SVG_RE =
  /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<(svg|!DOCTYPE svg)/i;

/** How long typing must pause before the player reloads the scene. */
const TYPING_DEBOUNCE_MS = 150;

/** How long typing must pause before it becomes one undo entry. */
const TYPING_HISTORY_MS = 1000;

/** How long a restored draft must stay up before it counts as safe to open again. */
const DRAFT_SETTLE_MS = 2000;

// One id per scene: sonner dismisses a frame late, which would take down the next scene's toast.
const draftToast = (slot: string) => `scene-draft:${slot}`;

/** The scene the URL opens; `slot` keys its unsaved draft. */
interface RouteScene {
  slot: string;
  css: string;
  example: string | null;
  community: CommunityScene | null;
}

interface OpenedScene {
  route: RouteScene;
  /** Unsaved work to show in place of the route's scene. */
  draft: SceneDraft | null;
  /** A draft left closed because the workspace went down while opening it. */
  held: SceneDraft | null;
}

/** The scene `route` opens, with this browser's unsaved work on it. */
function openRoute(route: RouteScene): OpenedScene {
  const draft = drafts.read(route.slot);
  if (!draft || (draft.own && draft.css === route.css))
    return { route, draft: null, held: null };
  if (unopenedDraft() !== route.slot) return { route, draft, held: null };
  drafts.release(route.slot);
  return { route, draft: null, held: draft };
}

/** A community submission opened in the editor, for the header's byline and
 *  report button. Null for examples and for scratch scenes. */
export interface CommunityScene {
  id: string;
  title: string;
  author: string | null;
  tags: string[];
  /** True when the signed-in user published it — unlocks save/delete. */
  mine: boolean;
}

// Owns the playground's scene state — the source, its format flags, and the
// import/minify logic that loads and transforms it. App keeps only view state.
export function useScene() {
  // Each playground route's loader fetches its scene: `/examples/$key` and
  // `/` an example source, `/s/$id` a community scene.
  const navigate = useNavigate();
  const routeKey = useParams({ strict: false }).key;
  const loaded = useMatch({ from: "/s/$id", shouldThrow: false })?.loaderData;
  const exampleSource = useMatch({ from: "/examples/$key", shouldThrow: false })
    ?.loaderData?.source;
  const index = useMatch({ from: "/", shouldThrow: false })?.loaderData;
  const workspace = useMatch({
    from: "/workspace",
    shouldThrow: false,
  })?.loaderData;
  const home = index ?? workspace;
  const route: RouteScene | null = loaded
    ? {
        slot: `community:${loaded.id}`,
        css: loaded.css,
        example: null,
        community: toCommunity(loaded),
      }
    : routeKey && exampleSource !== undefined
      ? {
          slot: `example:${routeKey}`,
          css: exampleSource,
          example: routeKey,
          community: null,
        }
      : home
        ? {
            slot: "workspace",
            css: home.source,
            example: home.key,
            community: null,
          }
        : null;
  // The landing page frames the workspace before anyone has entered it.
  const landing = useLocation({
    select: (l) =>
      l.pathname === "/" && l.maskedLocation?.pathname !== "/workspace",
  });

  // The app is client-only (see -playground.tsx), so storage is readable on the first render.
  const [opened, setOpened] = useState<OpenedScene>(() =>
    openRoute(
      route ?? { slot: "workspace", css: "", example: null, community: null },
    ),
  );
  const [initial] = useState(() => {
    const { route, draft } = opened;
    const own = !draft || draft.own;
    return {
      css: draft?.css ?? route.css,
      example: own ? route.example : null,
      community: own ? route.community : null,
      importedFrom: draft?.importedFrom ?? null,
    };
  });
  const [currentExample, setCurrentExample] = useState<string | null>(
    initial.example,
  );
  const [source, setSource] = useState(initial.css);
  // What the player renders: trails `source` while typing, else in lockstep.
  const [playerSource, setPlayerSource] = useState(initial.css);
  const [error, setError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importedFrom, setImportedFrom] = useState<string | null>(
    initial.importedFrom,
  );
  const [minified, setMinified] = useState(false);
  const [sizeDelta, setSizeDelta] = useState<SizeDelta | null>(null);
  const [community, setCommunity] = useState<CommunityScene | null>(
    initial.community,
  );
  const [exportTarget, setExportTargetState] = useState<ExportTarget>("lottie");
  const typingTimer = useRef<number | undefined>(undefined);
  const [history] = useState(() => new SourceHistory(initial.css));
  // Typed text not yet recorded in the history; flushed on pause or before any other change.
  const pendingTyped = useRef<string | null>(null);
  const historyTimer = useRef<number | undefined>(undefined);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const sceneKey = community
    ? `community:${community.id}`
    : currentExample
      ? `example:${currentExample}`
      : "scratch";

  useEffect(() => {
    setExportTargetState(readExportTarget(sceneKey));
  }, [sceneKey]);

  const setExportTarget = (target: ExportTarget) => {
    setExportTargetState(target);
    writeExportTarget(sceneKey, target);
  };

  useEffect(
    () => () => {
      clearTimeout(typingTimer.current);
      clearTimeout(historyTimer.current);
    },
    [],
  );

  function syncHistory() {
    setCanUndo(history.canUndo || pendingTyped.current !== null);
    setCanRedo(history.canRedo);
    setMinified(history.minified);
  }

  function flushTyped() {
    clearTimeout(historyTimer.current);
    if (pendingTyped.current === null) return;
    history.push(pendingTyped.current);
    pendingTyped.current = null;
  }

  /** Shows `css` in the editor and player at once, outside the history. */
  function show(css: string) {
    clearTimeout(typingTimer.current);
    setSource(css);
    setPlayerSource(css);
  }

  /** Programmatic source change: the player follows immediately. */
  function commit(css: string, coalesceKey?: string, minified?: boolean) {
    flushTyped();
    history.push(css, coalesceKey, minified);
    syncHistory();
    show(css);
  }

  // A different scene starts a fresh history.
  function resetHistory(css: string) {
    pendingTyped.current = null;
    clearTimeout(historyTimer.current);
    history.reset(css);
    syncHistory();
  }

  function step(dir: "undo" | "redo") {
    flushTyped();
    const css = history[dir]();
    syncHistory();
    if (css === null) return;
    show(css);
    setSizeDelta(null);
  }

  // A fresh scene replaces the format/size state that no longer applies.
  function loadScene(css: string, example: string | null) {
    commit(css, undefined, false);
    setCurrentExample(example);
    setCommunity(null);
    setSizeDelta(null);
    toast.dismiss(draftToast(opened.route.slot));
  }

  function loadExample(key: string, css: string) {
    loadScene(css, key);
    resetHistory(css);
    setImportResult(null);
    setImportedFrom(null);
    setError(null);
  }

  /** Show the route's scene, or `draft` over it. */
  function showRoute(r: RouteScene, draft: SceneDraft | null) {
    const own = !draft || draft.own;
    loadScene(draft?.css ?? r.css, own ? r.example : null);
    setCommunity(own ? r.community : null);
    setImportedFrom(draft?.importedFrom ?? null);
    setImportResult(null);
    setError(null);
  }

  // Keep the working scene in this browser; the route's own scene, untouched, needs no copy.
  // Declared before the effect that opens another scene, so a last edit is saved under its own.
  const own = community !== null || currentExample !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a save per change of the scene
  useEffect(() => {
    const { slot, css } = opened.route;
    drafts.schedule(
      slot,
      own && source === css ? null : { css: source, own, importedFrom },
    );
  }, [source, own, importedFrom]);

  useEffect(() => {
    const flush = () => drafts.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  // Every playground route shares this editor, so a new URL swaps the scene in place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the URL's scene alone
  useEffect(() => {
    if (!route || route.slot === opened.route.slot) return;
    drafts.flush();
    const next = openRoute(route);
    setOpened(next);
    showRoute(route, next.draft);
    resetHistory(next.draft?.css ?? route.css);
  }, [route?.slot]);

  // A draft that takes the workspace down must not reopen on every reload.
  useEffect(() => {
    if (opened.held) markOpening(null);
    if (!opened.draft) return;
    markOpening(opened.route.slot);
    const t = setTimeout(() => markOpening(null), DRAFT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [opened]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once per opened scene, after the landing page
  useEffect(() => {
    const { route: r, draft, held } = opened;
    if (landing || !(draft || held)) return;
    if (source !== (draft ?? r).css) return;
    if (held)
      toast.warning("Your last edits were not opened", {
        id: draftToast(r.slot),
        duration: Number.POSITIVE_INFINITY,
        description: "The workspace closed while it was opening them.",
        action: { label: "Open them", onClick: () => showRoute(r, held) },
      });
    else
      toast("Your last edits are back", {
        id: draftToast(r.slot),
        duration: 10_000,
        action: { label: "Open original", onClick: () => showRoute(r, null) },
      });
  }, [opened, landing]);

  // A file handed over by /svg-to-lottie or /ai-lottie-editor opens through the normal importer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount
  useEffect(() => {
    let pendingSvg: string | null = null;
    let pendingLottie: string | null = null;
    try {
      pendingSvg = sessionStorage.getItem(PENDING_SVG_KEY);
      if (pendingSvg) sessionStorage.removeItem(PENDING_SVG_KEY);
      pendingLottie = sessionStorage.getItem(PENDING_LOTTIE_KEY);
      if (pendingLottie) sessionStorage.removeItem(PENDING_LOTTIE_KEY);
    } catch {}
    if (pendingLottie) {
      const { name, text } = JSON.parse(pendingLottie);
      void importLottie(text, `"${name}"`);
      return;
    }
    if (pendingSvg) {
      const { name, text } = JSON.parse(pendingSvg);
      void importSvg(text, `"${name}"`);
    }
  }, []);

  // Typing: the byte-delta badge only means something right after a
  // minify/format, and the player reload waits for a pause.
  function editSource(value: string) {
    setSource(value);
    setSizeDelta(null);
    clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(
      () => setPlayerSource(value),
      TYPING_DEBOUNCE_MS,
    );
    pendingTyped.current = value;
    clearTimeout(historyTimer.current);
    historyTimer.current = window.setTimeout(() => {
      flushTyped();
      syncHistory();
    }, TYPING_HISTORY_MS);
    if (!canUndo) setCanUndo(true);
  }

  /** Programmatic edit of the current scene; changes sharing `coalesceKey` in a row undo as one. */
  function replaceSource(value: string, coalesceKey?: string) {
    commit(value, coalesceKey);
    setSizeDelta(null);
  }

  // Picking an example is a navigation, so back/forward and pasted URLs take
  // the same path; re-picking the current URL's example loads it directly.
  function selectExample(key: string) {
    if (!findExample(key)) return;
    track("example_view", { example: key });
    if (key === routeKey && exampleSource !== undefined)
      loadExample(key, exampleSource);
    else void navigate({ to: "/examples/$key", params: { key } });
  }

  function reserialize(
    opts: Parameters<typeof serialize>[1],
    minifiedAfter: boolean,
    verb: string,
  ) {
    try {
      const next = serialize(parse(source), opts);
      setSizeDelta({ before: bytes(source), after: bytes(next) });
      commit(next, undefined, minifiedAfter);
      setError(null);
    } catch (e: any) {
      setError(`Could not ${verb}: ${e.message}`);
    }
  }

  const toggleMinify = () =>
    reserialize({ minify: !minified }, !minified, "format");

  // Destructive: minify AND rename every id/class/@keyframes/@define/custom
  // property to a short meaningless name. The UI confirms before calling this.
  const crush = () => reserialize({ crush: true }, true, "crush");

  function applyImport(
    format: string,
    label: string,
    text: string,
    converted: { css: string; warnings: string[]; blocked: string[] },
    validate: (css: string) => string[],
  ) {
    const { css, warnings, blocked } = converted;
    // Checked first: a bad result must not replace the open scene and its undo history.
    const [problem] = validate(css);
    if (problem) throw new Error(problem);
    loadScene(css, null);
    resetHistory(css);
    track("import", {
      format,
      blocked: blocked.length,
      warnings: warnings.length,
    });
    const result = buildImportResult(format, label, text, css);
    result.warnings = warnings;
    result.blocked = blocked;
    setImportResult(result);
    setImportedFrom(format);
    void gzipSizes(format, text, css).then((sizes) =>
      setImportResult((prev) =>
        prev === result && sizes
          ? { ...prev, gz: sizes.gz, crushGz: sizes.crushGz }
          : prev,
      ),
    );
  }

  // Converters load on demand, keeping them out of the main chunk.
  async function importLottie(text: string, label: string): Promise<boolean> {
    setError(null);
    let lottie: any;
    try {
      lottie = JSON.parse(text);
    } catch (e: any) {
      setError(`Invalid JSON: ${e.message}`);
      return false;
    }
    try {
      const { convertLottie, validate } = await loadChunk(
        import("@popkorn/converters"),
      );
      applyImport("Lottie", label, text, convertLottie(lottie), validate);
      setExportTargetState("lottie");
      writeExportTarget("scratch", "lottie");
      return true;
    } catch (e: any) {
      setError(`Lottie conversion failed: ${e.message}`);
      return false;
    }
  }

  async function importSvg(text: string, label: string): Promise<boolean> {
    setError(null);
    try {
      const { convertSvg, validate } = await loadChunk(
        import("@popkorn/converters"),
      );
      applyImport("SVG", label, text, convertSvg(text), validate);
      return true;
    } catch (e: any) {
      setError(`SVG conversion failed: ${e.message}`);
      return false;
    }
  }

  // Pasted markup: sniff SVG vs Lottie JSON. Resolves to success so the caller
  // can dismiss the import modal.
  function importText(text: string): Promise<boolean> {
    return SVG_RE.test(text)
      ? importSvg(text, "pasted SVG")
      : importLottie(text, "pasted JSON");
  }

  async function importFile(file: File): Promise<boolean> {
    const isSvg = /\.svg$/i.test(file.name) || file.type === "image/svg+xml";
    let text: string;
    try {
      text = await file.text();
    } catch {
      setError(`Could not read file: ${file.name}`);
      return false;
    }
    return isSvg
      ? importSvg(text, `"${file.name}"`)
      : importLottie(text, `"${file.name}"`);
  }

  // The user's agent rewrites the open scene, which stays the same scene; one turn's edits share `coalesceKey`.
  function applyGenerated(css: string, coalesceKey?: string) {
    commit(css, coalesceKey, false);
    setSizeDelta(null);
    setError(null);
  }

  return {
    source,
    playerSource,
    error,
    importResult,
    importedFrom,
    currentExample,
    sceneKey,
    community,
    exportTarget,
    setExportTarget,
    minified,
    sizeDelta,
    setError,
    editSource,
    replaceSource,
    undo: () => step("undo"),
    redo: () => step("redo"),
    canUndo,
    canRedo,
    /** Live check, for handlers that run before the next render. */
    canStep: (dir: "undo" | "redo") =>
      dir === "undo"
        ? history.canUndo || pendingTyped.current !== null
        : history.canRedo,
    selectExample,
    dismissImport: () => setImportResult(null),
    toggleMinify,
    crush,
    importText,
    importFile,
    applyGenerated,
  };
}

function toCommunity(s: {
  id: string;
  title: string;
  author: string | null;
  tags: string[];
  mine: boolean;
}): CommunityScene {
  return {
    id: s.id,
    title: s.title,
    author: s.author,
    tags: s.tags,
    mine: s.mine,
  };
}
