import type { PopkornPlayer } from "@popkorn/player";
import { useParams } from "@tanstack/react-router";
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
import { useScene } from "@/hooks/use-scene";
import { useWebMcp } from "@/hooks/use-webmcp";
import { maybeStartTour } from "@/lib/tour";
import { cn } from "@/lib/utils";

const COPILOT_OPEN_KEY = "popkorn:copilot-open";

function App({ intro = false }: { intro?: boolean }) {
  const scene = useScene();
  useWebMcp(scene.source, scene.applyGenerated);
  const [showImport, setShowImport] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [copilotOpen, setCopilotOpenState] = useState(false);
  const [player, setPlayer] = useState<PopkornPlayer | null>(null);
  // Desktop: editor | player | copilot. Mobile: player on top / editor below,
  // copilot as a fullscreen drawer, no timeline.
  const isMobile = useIsMobile();
  const viewingScene = Boolean(useParams({ strict: false }).id);
  const [sourceCollapsed, setSourceCollapsed] = useState(false);

  // Copilot opens by default on wide desktops (not when viewing a community
  // scene); an explicit open/close is remembered per visitor.
  const setCopilotOpen = (open: boolean) => {
    setCopilotOpenState(open);
    try {
      localStorage.setItem(COPILOT_OPEN_KEY, open ? "1" : "0");
    } catch {}
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: initial layout only.
  useEffect(() => {
    if (window.matchMedia("(max-width: 639px)").matches) return;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(COPILOT_OPEN_KEY);
    } catch {}
    setCopilotOpenState(
      stored !== null
        ? stored === "1"
        : !viewingScene && window.innerWidth >= 1280,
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
          copilotOpen={copilotOpen}
          onToggleCopilot={() => setCopilotOpen(!copilotOpen)}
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
              onToggleCollapse={() => setSourceCollapsed((v) => !v)}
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
            />
          </div>

          {/* Agent panel — sidebar on desktop, fullscreen drawer on mobile */}
          <AgentPanel
            open={copilotOpen}
            onClose={() => setCopilotOpen(false)}
            source={scene.source}
            onApplySource={scene.applyGenerated}
            fullscreen={isMobile}
          />
        </div>

        {/* Timeline is desktop-only — skip it entirely on mobile. */}
        {!isMobile && (
          <TimelinePanel
            player={player}
            source={scene.source}
            onEditSource={scene.replaceSource}
          />
        )}

        {showImport && (
          <ImportModal
            onFile={(file) => {
              void scene.importFile(file).then((ok) => {
                if (ok) setShowImport(false);
              });
            }}
            onText={(text) => {
              void scene.importText(text).then((ok) => {
                if (ok) setShowImport(false);
              });
            }}
            onClose={() => setShowImport(false)}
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
