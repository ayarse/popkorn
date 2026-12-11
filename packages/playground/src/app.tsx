import type { PopkornPlayer } from "@popkorn/player";
import { useEffect, useState } from "react";
import AgentPanel from "@/components/agent/agent-panel";
import { AppHeader } from "@/components/app-header";
import { ImportModal } from "@/components/import-modal";
import { PlayerPanel } from "@/components/player-panel";
import { ShareModal } from "@/components/share-modal";
import { SourcePanel } from "@/components/source-panel";
import { TimelinePanel } from "@/components/timeline-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { useLottieCompat } from "@/hooks/use-lottie-compat";
import { useScene } from "@/hooks/use-scene";
import { useWebMcp } from "@/hooks/use-webmcp";
import { maybeStartTour } from "@/lib/tour";
import { cn } from "@/lib/utils";

const COPILOT_OPEN_KEY = "popkorn:copilot-open";
const SOURCE_COLLAPSED_KEY = "popkorn:source-collapsed";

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
  const [selectedSelector, setSelectedSelector] = useState<string | null>(null);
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
    setSelectedSelector(null);
  }, [scene.currentExample, scene.community?.id, scene.importResult]);

  // Clicking an element on the canvas selects its selector for the agent.
  useEffect(() => {
    if (!player) return;
    const onClick = (e: Event) => {
      const sel = (e as CustomEvent<{ selector?: string }>).detail?.selector;
      if (sel && sel !== "root") setSelectedSelector(sel);
    };
    player.addEventListener("popkorn:click", onClick);
    return () => player.removeEventListener("popkorn:click", onClick);
  }, [player]);
  // Desktop: editor | player | copilot. Mobile: player on top / editor below,
  // copilot as a fullscreen drawer, no timeline.
  const isMobile = useIsMobile();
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
    try {
      storedCopilot = localStorage.getItem(COPILOT_OPEN_KEY);
      storedSource = localStorage.getItem(SOURCE_COLLAPSED_KEY);
    } catch {}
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
              exportTarget={scene.exportTarget}
              onExportTargetChange={scene.setExportTarget}
              lottieCompat={lottieCompat}
              selectedSelector={selectedSelector}
              onClearSelection={() => setSelectedSelector(null)}
              copilotOpen={copilotOpen}
              onToggleCopilot={() => setCopilotOpen(!copilotOpen)}
            />
          </div>

          {/* Agent panel — sidebar on desktop, fullscreen drawer on mobile */}
          <AgentPanel
            open={copilotOpen}
            onClose={() => setCopilotOpen(false)}
            source={scene.source}
            onApplySource={scene.applyGenerated}
            exportTarget={scene.exportTarget}
            lottieWarnings={lottieCompat.warnings}
            selectedSelector={selectedSelector}
            onClearSelection={() => setSelectedSelector(null)}
            importedFrom={scene.importedFrom}
            onImport={() => setShowImport(true)}
            fullscreen={isMobile}
          />
        </div>

        {/* Timeline is desktop-only — skip it entirely on mobile. */}
        {!isMobile && (
          <TimelinePanel
            player={player}
            source={scene.source}
            onEditSource={scene.replaceSource}
            selectedSelector={selectedSelector}
            onSelectSelector={setSelectedSelector}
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
