import type { PopkornPlayer, SceneNode } from "@popkorn/player";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import AgentPanel from "@/components/agent/agent-panel";
import { AppHeader } from "@/components/app-header";
import type { OnEdit } from "@/components/edit/commit";
import { InspectorPanel } from "@/components/edit/inspector-panel";
import { type PanelTab, PanelTabs } from "@/components/edit/panel-tabs";
import {
  findKey,
  reconcileSelection,
  type Selection,
  selectionAt,
  selectionFor,
} from "@/components/edit/scene-keys";
import { sameNode, toggleIn } from "@/components/edit/select-logic";
import { ImportModal } from "@/components/import-modal";
import { PlayerPanel } from "@/components/player-panel";
import { ShareModal } from "@/components/share-modal";
import { SourcePanel } from "@/components/source-panel";
import {
  type TimelineControl,
  TimelinePanel,
} from "@/components/timeline-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { useScene } from "@/hooks/use-scene";
import { useWebMcp } from "@/hooks/use-webmcp";
import { track, trackOnce } from "@/lib/analytics";
import { type EditView, viewLabel } from "@/lib/source-edits";
import { autoKeyEdit } from "@/lib/timeline-edits";
import { maybeStartTour } from "@/lib/tour";
import { cn } from "@/lib/utils";

const SOURCE_COLLAPSED_KEY = "popkorn:source-collapsed";
const MODE_KEY = "popkorn:mode";
const AUTO_KEY_KEY = "popkorn:auto-key";
const ONION_KEY = "popkorn:onion";

export type Mode = "prompt" | "edit";

const DEFAULT_VIEW: EditView = { kind: "default" };

function App({
  intro = false,
  importOpen = false,
  onImportClose,
}: {
  intro?: boolean;
  /** The landing page opens the import modal from outside. */
  importOpen?: boolean;
  onImportClose?: (imported: boolean) => void;
}) {
  const scene = useScene();
  // The whole selection; the last entry is the primary (last clicked), which single-node UI reads.
  const [selected, setSelected] = useState<Selection[]>([]);
  const selection = selected[selected.length - 1] ?? null;
  const setSelection = useCallback(
    (s: Selection | null) => setSelected(s ? [s] : []),
    [],
  );
  const selectedSelector = selection?.selector ?? null;
  const [sceneRoot, setSceneRoot] = useState<SceneNode | null>(null);
  useWebMcp(
    scene.source,
    scene.applyGenerated,
    scene.exportTarget,
    selectedSelector,
  );
  const [showImport, setShowImport] = useState(false);
  const closeImport = (imported: boolean) => {
    setShowImport(false);
    onImportClose?.(imported);
  };
  const [showShare, setShowShare] = useState(false);
  // The mobile drawer, opened from the header menu; on desktop the panel is always shown.
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [player, setPlayer] = useState<PopkornPlayer | null>(null);
  // The picked state (Edit mode only): where inspector edits go and what the canvas shows.
  const [view, setView] = useState<EditView>(DEFAULT_VIEW);

  // Clear selection and the picked state when loading a different scene.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on scene swap
  useEffect(() => {
    setSelection(null);
    setView(DEFAULT_VIEW);
  }, [scene.currentExample, scene.community?.id, scene.importResult]);

  // The framed workspace shows its first element selected; entering starts with nothing selected.
  useEffect(() => {
    if (!intro || !sceneRoot) return;
    setSelection(selectionAt(sceneRoot, "@0"));
    return () => setSelection(null);
  }, [intro, sceneRoot, setSelection]);

  // A rebuild keeps the selected node if it still exists.
  useEffect(() => {
    if (!sceneRoot) return;
    setSelected((list) => {
      const next: Selection[] = [];
      for (const s of list) {
        const r = reconcileSelection(sceneRoot, s);
        if (r && !next.some((x) => sameNode(x, r))) next.push(r);
      }
      return next.length === list.length && next.every((s, i) => s === list[i])
        ? list
        : next;
    });
  }, [sceneRoot]);

  // Desktop: editor | player | copilot. Mobile: player on top / editor below,
  // copilot as a fullscreen drawer, no timeline.
  const isMobile = useIsMobile();
  // Edit mode is desktop-only.
  const [storedMode, setStoredMode] = useState<Mode>("prompt");
  // The landing page frames the workspace in Edit mode: canvas, inspector and timeline, no header or source.
  const mode: Mode = isMobile ? "prompt" : intro ? "edit" : storedMode;
  const editing = mode === "edit";
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [storedTab, setPanelTab] = useState<PanelTab>("copilot");
  const panelTab = intro ? "inspector" : storedTab;
  const [autoKey, setAutoKeyState] = useState(false);
  const setAutoKey = (on: boolean) => {
    setAutoKeyState(on);
    if (on) track("autokey_on");
    try {
      localStorage.setItem(AUTO_KEY_KEY, on ? "1" : "0");
    } catch {}
  };
  const [onion, setOnionState] = useState(false);
  const setOnion = (on: boolean) => {
    setOnionState(on);
    try {
      localStorage.setItem(ONION_KEY, on ? "1" : "0");
    } catch {}
  };
  const timelineRef = useRef<TimelineControl | null>(null);

  // sceneRoot marks a rebuild, after which the machines are fresh.
  const machines = useMemo(
    () => (player && sceneRoot ? player.getMachines() : []),
    [player, sceneRoot],
  );
  const selId = selected.length === 1 ? (selection?.id ?? null) : null;
  const selKey =
    selId === null
      ? null
      : (selection?.key ??
        (sceneRoot && findKey(sceneRoot, (n) => n.id === selId)));
  const lastSelId = useRef(selId);
  // Hover/Pressed belong to one element: another selection (or none) goes back to Default; a machine state needs its machine.
  useEffect(() => {
    const changed = lastSelId.current !== selId;
    lastSelId.current = selId;
    setView((v) => {
      if (!editing) return DEFAULT_VIEW;
      if (v.kind === "machine")
        return machines.some(
          (m) => m.machine === v.machine && m.states.includes(v.state),
        )
          ? v
          : DEFAULT_VIEW;
      if (v.kind === "default") return v;
      if (changed || !selKey) return DEFAULT_VIEW;
      return v.key === selKey ? v : { ...v, key: selKey };
    });
  }, [editing, machines, selId, selKey]);
  // The player clears its previews when it turns interactive again, so they only apply in Edit mode.
  useEffect(() => {
    if (!player || !editing) return;
    for (const m of machines)
      player.setPreviewState(
        m.machine,
        view.kind === "machine" && view.machine === m.machine
          ? view.state
          : null,
      );
    const pointer = view.kind === "hover" || view.kind === "active";
    player.setPreviewPointerState(
      pointer ? view.key : null,
      pointer ? view.kind : null,
    );
  }, [player, editing, machines, view]);
  // Playhead time the inspector reads keyed values at; follows the clock once it rests.
  const [keyTime, setKeyTime] = useState(0);
  useEffect(() => {
    const tl = timelineRef.current;
    if (isMobile || !editing || !autoKey || !tl) return;
    let timer: number | undefined;
    let last = tl.getTime();
    setKeyTime(last);
    // The clock ticks every frame, moved or not.
    const off = tl.subscribe(() => {
      if (tl.getTime() === last) return;
      last = tl.getTime();
      clearTimeout(timer);
      timer = window.setTimeout(() => setKeyTime(last), 120);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [editing, autoKey, isMobile]);

  // Inspector/canvas seam: the edit result (keyed at the playhead with auto-key on) for the caller to commit.
  // Canvas and inspector writes; with auto-key on, the selected rule's changed values become keyframes at the playhead.
  // NOTE: only the selected rule is re-keyed; a drag that writes a wrapper group stays a static edit.
  // NOTE: a multi-selection edit stays static; keying it means running autoKeyEdit per changed rule.
  // NOTE: an edit in a picked state or on a @define stays static; keying it needs autoKeyEdit to key state blocks.
  const editSource: OnEdit = (next, coalesceKey, wrote) => {
    const sel =
      selected.length > 1 || view.kind !== "default" || selection?.symbol
        ? undefined
        : selection?.selector;
    const r =
      editing && autoKey && sel
        ? autoKeyEdit(scene.source, next, sel, {
            timeMs: timelineRef.current?.getTime() ?? 0,
            lengthMs: timelineRef.current?.getLength(),
            wrote,
          })
        : null;
    if (r && !r.ok) {
      toast.error("Couldn't add a keyframe", { description: r.error });
      return true;
    }
    const source = r?.source ?? next;
    // Nothing is rebuilt, so there is no playhead to restore.
    if (source === scene.source) return true;
    // The timeline clock keeps the key time across the rebuild.
    if (r) timelineRef.current?.hold();
    scene.replaceSource(source, coalesceKey);
    return !!r;
  };
  const setMode = (next: Mode) => {
    if (next !== mode) track("mode_switch", { mode: next });
    setStoredMode(next);
    setPanelTab(next === "edit" ? "inspector" : "copilot");
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {}
  };

  // Prompt mode: clicking an element selects its selector for the agent (edit mode hit-tests instead).
  useEffect(() => {
    if (!player) return;
    const onClick = (e: Event) => {
      if (editingRef.current) return;
      const d = (e as CustomEvent<{ selector?: string; id?: string }>).detail;
      const sel = d?.selector;
      if (sel && sel !== "root")
        setSelection({ selector: sel, id: d.id ?? sel.slice(1), key: null });
    };
    player.addEventListener("popkorn:click", onClick);
    return () => player.removeEventListener("popkorn:click", onClick);
  }, [player, setSelection]);
  // Undo/redo for the buttons and shortcuts; the timeline restores the play position on the next ready.
  const stepHistory = (redo: boolean) => {
    if (!scene.canStep(redo ? "redo" : "undo")) return;
    timelineRef.current?.hold();
    if (redo) scene.redo();
    else scene.undo();
  };
  const stepRef = useRef(stepHistory);
  stepRef.current = stepHistory;
  // Cmd/Ctrl+Z undoes and Shift+Cmd/Ctrl+Z or Ctrl+Y redoes, except inside text fields and the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || t.closest("input, textarea, select"))
      )
        return;
      const key = e.key.toLowerCase();
      const redo = (key === "z" && e.shiftKey) || (key === "y" && e.ctrlKey);
      if (!redo && !(key === "z" && !e.shiftKey)) return;
      e.preventDefault();
      stepRef.current(redo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Source starts collapsed: the canvas comes first.
  const [storedCollapsed, setSourceCollapsedState] = useState(true);
  const sourceCollapsed = intro || storedCollapsed;

  const setSourceCollapsed = (collapsed: boolean) => {
    setSourceCollapsedState(collapsed);
    try {
      localStorage.setItem(SOURCE_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {}
  };

  useEffect(() => {
    let storedSource: string | null = null;
    let savedMode: string | null = null;
    try {
      setAutoKeyState(localStorage.getItem(AUTO_KEY_KEY) === "1");
      setOnionState(localStorage.getItem(ONION_KEY) === "1");
      storedSource = localStorage.getItem(SOURCE_COLLAPSED_KEY);
      savedMode = localStorage.getItem(MODE_KEY);
    } catch {}
    if (savedMode === "edit") {
      setStoredMode("edit");
      setPanelTab("inspector");
    }
    setSourceCollapsedState(storedSource !== "0");
  }, []);

  // First-run onboarding tour — fire once the layout has painted so every
  // `[data-tour]` target exists to be highlighted.
  useEffect(() => {
    if (intro) return;
    const t = window.setTimeout(maybeStartTour, 600);
    return () => window.clearTimeout(t);
  }, [intro]);

  return (
    <TooltipProvider delayDuration={400}>
      <div className="flex h-full flex-col bg-background text-foreground">
        {!intro && (
          <AppHeader
            currentExample={scene.currentExample}
            onSelectExample={scene.selectExample}
            community={scene.community}
            importResult={scene.importResult}
            onDismissImport={scene.dismissImport}
            onImport={() => setShowImport(true)}
            onShare={() => setShowShare(true)}
            onOpenCopilot={() => setCopilotOpen(true)}
          />
        )}

        {/* DOM order is fixed [editor | divider | player] so neither panel
            remounts on a breakpoint change; mobile stacks the player on top
            via `order`. A collapsed editor shrinks to its rail. */}
        <div
          className={
            isMobile
              ? "flex flex-1 flex-col overflow-hidden"
              : "flex flex-1 overflow-hidden"
          }
        >
          <div
            data-tour="source"
            className={cn(
              "flex min-h-0 min-w-0 overflow-hidden",
              sourceCollapsed ? "flex-none" : "flex-1",
            )}
          >
            <SourcePanel
              source={scene.source}
              onSourceChange={scene.editSource}
              sizeDelta={scene.sizeDelta}
              minified={scene.minified}
              onToggleMinify={scene.toggleMinify}
              onCrush={scene.crush}
              collapsed={sourceCollapsed}
              onToggleCollapse={() => setSourceCollapsed(!sourceCollapsed)}
            />
          </div>

          {!sourceCollapsed && (
            <div
              className={
                isMobile
                  ? "-order-1 h-px shrink-0 bg-border"
                  : "w-px shrink-0 bg-border"
              }
            />
          )}

          <div
            data-tour="player"
            className={cn(
              "flex min-h-0 min-w-0 flex-1 overflow-hidden",
              isMobile && "-order-2",
            )}
          >
            <PlayerPanel
              source={scene.source}
              playerSource={scene.playerSource}
              community={scene.community}
              error={scene.error}
              onError={scene.setError}
              player={player}
              onPlayerReady={setPlayer}
              onSceneRoot={setSceneRoot}
              mode={mode}
              onModeChange={setMode}
              selection={selection}
              selected={selected}
              onSelect={(s) => {
                // A new text element opens the inspector to type its content.
                if (s?.focus) setPanelTab("inspector");
                setSelection(s);
              }}
              onSelectMany={setSelected}
              onEdit={(next, key, wrote) => {
                trackOnce("edit", { source: "canvas" });
                return editSource(next, key, wrote);
              }}
              keyTime={editing && autoKey ? keyTime : null}
              onion={onion}
              lockedState={view.kind === "default" ? null : viewLabel(view)}
              exportTarget={scene.exportTarget}
              onExportTargetChange={scene.setExportTarget}
              selectedSelector={selectedSelector}
              onClearSelection={() => setSelection(null)}
            />
          </div>

          {/* Agent panel — sidebar on desktop, fullscreen drawer on mobile.
              Always mounted: it owns the agent's live connection. */}
          <AgentPanel
            open={
              editing ? panelTab === "copilot" : isMobile ? copilotOpen : true
            }
            onClose={() => setCopilotOpen(false)}
            tabs={
              editing && <PanelTabs value={panelTab} onChange={setPanelTab} />
            }
            source={scene.source}
            onApplySource={scene.applyGenerated}
            exportTarget={scene.exportTarget}
            selectedSelector={selectedSelector}
            onClearSelection={() => setSelection(null)}
            importedFrom={scene.importedFrom}
            onImport={() => setShowImport(true)}
            fullscreen={isMobile}
          />
          {editing && panelTab === "inspector" && (
            <InspectorPanel
              tabs={<PanelTabs value={panelTab} onChange={setPanelTab} />}
              source={scene.source}
              onEdit={(next, key, wrote) => {
                trackOnce("edit", { source: "inspector" });
                return editSource(next, key, wrote);
              }}
              keyTime={autoKey ? keyTime : null}
              player={player}
              sceneRoot={sceneRoot}
              selection={selection}
              selected={selected}
              onSelect={setSelection}
              onSelectMany={setSelected}
              view={view}
              onView={setView}
              machines={machines}
            />
          )}
        </div>

        {/* Timeline is desktop-only — skip it entirely on mobile. */}
        {!isMobile && (
          <TimelinePanel
            player={player}
            sceneRoot={sceneRoot}
            source={scene.source}
            sceneKey={scene.sceneKey}
            onEditSource={(next, key) => {
              trackOnce("edit", { source: "timeline" });
              scene.replaceSource(next, key);
            }}
            // Its row scrolls into view, which would scroll the landing page.
            selectedKey={intro ? null : (selection?.key ?? null)}
            selectedKeys={selected.map((s) => s.key)}
            onSelectSelector={(sel, key, toggle) => {
              const s = (sceneRoot &&
                (key
                  ? selectionAt(sceneRoot, key)
                  : selectionFor(sceneRoot, sel))) ?? {
                selector: sel,
                id: sel.replace(/^[#.]/, ""),
                key: null,
              };
              if (toggle) setSelected(toggleIn(selected, s));
              else setSelection(s);
            }}
            onUndo={() => stepHistory(false)}
            onRedo={() => stepHistory(true)}
            canUndo={scene.canUndo}
            canRedo={scene.canRedo}
            editing={editing}
            autoKey={autoKey}
            onAutoKeyChange={setAutoKey}
            onion={onion}
            onOnionChange={setOnion}
            controlRef={timelineRef}
            view={view}
            onView={setView}
            alwaysOpen={intro}
          />
        )}

        {(showImport || importOpen) && (
          <ImportModal
            onFile={async (file) => {
              const ok = await scene.importFile(file);
              if (ok) closeImport(true);
              return ok;
            }}
            onText={async (text) => {
              const ok = await scene.importText(text);
              if (ok) closeImport(true);
              return ok;
            }}
            onClose={() => closeImport(false)}
            error={scene.error}
          />
        )}

        {showShare && (
          <ShareModal
            source={scene.source}
            onClose={() => setShowShare(false)}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

export default App;
