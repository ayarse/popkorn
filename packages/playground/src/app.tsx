import type { PopkornPlayer, SceneNode } from "@popkorn/player";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import AgentPanel from "@/components/agent/agent-panel";
import { AppHeader } from "@/components/app-header";
import { InspectorPanel } from "@/components/edit/inspector-panel";
import { type PanelTab, PanelTabs } from "@/components/edit/panel-tabs";
import {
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
import { useLottieCompat } from "@/hooks/use-lottie-compat";
import { useScene } from "@/hooks/use-scene";
import { useWebMcp } from "@/hooks/use-webmcp";
import { autoKeyEdit } from "@/lib/timeline-edits";
import { maybeStartTour } from "@/lib/tour";
import { cn } from "@/lib/utils";

const COPILOT_OPEN_KEY = "popkorn:copilot-open";
const SOURCE_COLLAPSED_KEY = "popkorn:source-collapsed";
const MODE_KEY = "popkorn:mode";
const AUTO_KEY_KEY = "popkorn:auto-key";

export type Mode = "prompt" | "edit";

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
  const lottieCompat = useLottieCompat(scene.playerSource);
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
  const [copilotOpen, setCopilotOpenState] = useState(false);
  const [player, setPlayer] = useState<PopkornPlayer | null>(null);

  // Clear selection when loading a different scene.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on scene swap
  useEffect(() => {
    setSelection(null);
  }, [scene.currentExample, scene.community?.id, scene.importResult]);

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
  const mode: Mode = isMobile ? "prompt" : storedMode;
  const editing = mode === "edit";
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [panelTab, setPanelTab] = useState<PanelTab>("copilot");
  const [autoKey, setAutoKeyState] = useState(false);
  const setAutoKey = (on: boolean) => {
    setAutoKeyState(on);
    try {
      localStorage.setItem(AUTO_KEY_KEY, on ? "1" : "0");
    } catch {}
  };
  const timelineRef = useRef<TimelineControl | null>(null);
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
  const editSource = (next: string, coalesceKey?: string) => {
    const sel = selected.length > 1 ? undefined : selection?.selector;
    const r =
      editing && autoKey && sel
        ? autoKeyEdit(scene.source, next, sel, {
            timeMs: timelineRef.current?.getTime() ?? 0,
            lengthMs: timelineRef.current?.getLength(),
          })
        : null;
    if (!r) return scene.replaceSource(next, coalesceKey);
    if (!r.ok)
      return toast.error("Couldn't add a keyframe", { description: r.error });
    // The timeline clock keeps the key time across the rebuild.
    timelineRef.current?.hold();
    scene.replaceSource(r.source, coalesceKey);
  };
  const setMode = (next: Mode) => {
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

  // Desktop collapses source by default (canvas-first); mobile keeps its stacked
  // player-on-top / editor-below layout.
  const [sourceCollapsed, setSourceCollapsedState] = useState(false);

  const setSourceCollapsed = (collapsed: boolean) => {
    setSourceCollapsedState(collapsed);
    try {
      localStorage.setItem(SOURCE_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {}
  };

  // Copilot opens by default on desktop; explicit open/close choices for
  // Copilot and source are remembered.
  const setCopilotOpen = (open: boolean) => {
    setCopilotOpenState(open);
    try {
      localStorage.setItem(COPILOT_OPEN_KEY, open ? "1" : "0");
    } catch {}
  };
  useEffect(() => {
    if (window.matchMedia("(max-width: 639px)").matches) return;
    let storedCopilot: string | null = null;
    let storedSource: string | null = null;
    let savedMode: string | null = null;
    try {
      setAutoKeyState(localStorage.getItem(AUTO_KEY_KEY) === "1");
      storedCopilot = localStorage.getItem(COPILOT_OPEN_KEY);
      storedSource = localStorage.getItem(SOURCE_COLLAPSED_KEY);
      savedMode = localStorage.getItem(MODE_KEY);
    } catch {}
    if (savedMode === "edit") {
      setStoredMode("edit");
      setPanelTab("inspector");
    }
    setCopilotOpenState(storedCopilot !== null ? storedCopilot === "1" : true);
    setSourceCollapsedState(
      storedSource !== null ? storedSource === "1" : true,
    );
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
        <AppHeader
          currentExample={scene.currentExample}
          onSelectExample={scene.selectExample}
          community={scene.community}
          importResult={scene.importResult}
          onDismissImport={scene.dismissImport}
          onImport={() => setShowImport(true)}
          onShare={() => setShowShare(true)}
        />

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
              onEdit={editSource}
              exportTarget={scene.exportTarget}
              onExportTargetChange={scene.setExportTarget}
              lottieCompat={lottieCompat}
              selectedSelector={selectedSelector}
              onClearSelection={() => setSelection(null)}
              copilotOpen={editing ? panelTab === "copilot" : copilotOpen}
              onToggleCopilot={() =>
                editing
                  ? setPanelTab(
                      panelTab === "copilot" ? "inspector" : "copilot",
                    )
                  : setCopilotOpen(!copilotOpen)
              }
            />
          </div>

          {/* Agent panel — sidebar on desktop, fullscreen drawer on mobile.
              Always mounted: it owns the agent's live connection. */}
          <AgentPanel
            open={editing ? panelTab === "copilot" : copilotOpen}
            onClose={() =>
              editing ? setPanelTab("inspector") : setCopilotOpen(false)
            }
            tabs={
              editing && <PanelTabs value={panelTab} onChange={setPanelTab} />
            }
            source={scene.source}
            onApplySource={scene.applyGenerated}
            exportTarget={scene.exportTarget}
            lottieWarnings={lottieCompat.warnings}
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
              onEdit={editSource}
              keyTime={autoKey ? keyTime : null}
              player={player}
              sceneRoot={sceneRoot}
              selection={selection}
              selected={selected}
              onSelect={setSelection}
              onSelectMany={setSelected}
            />
          )}
        </div>

        {/* Timeline is desktop-only — skip it entirely on mobile. */}
        {!isMobile && (
          <TimelinePanel
            player={player}
            sceneRoot={sceneRoot}
            source={scene.source}
            onEditSource={scene.replaceSource}
            selectedKey={selection?.key ?? null}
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
            controlRef={timelineRef}
          />
        )}

        {(showImport || importOpen) && (
          <ImportModal
            onFile={(file) => {
              void scene.importFile(file).then((ok) => {
                if (ok) closeImport(true);
              });
            }}
            onText={(text) => {
              void scene.importText(text).then((ok) => {
                if (ok) closeImport(true);
              });
            }}
            onClose={() => closeImport(false)}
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
