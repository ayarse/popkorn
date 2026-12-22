import type { PopkornPlayer, SceneNode } from "@popkorn/player";
import {
  AlertCircle,
  AlertTriangle,
  Code2,
  Crosshair,
  MousePointer2,
  Sparkles,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import type { Mode } from "@/app";
import {
  BgContextMenu,
  PLAYER_BACKGROUNDS,
} from "@/components/bg-context-menu";
import type { OnEdit } from "@/components/edit/commit";
import { EditLayer } from "@/components/edit/edit-layer";
import { OnionSkin } from "@/components/edit/onion-skin";
import type { Selection } from "@/components/edit/scene-keys";
import { ExportDialog } from "@/components/export-dialog";
import { MotionCanvas } from "@/components/motion-canvas";
import { OwnerActions } from "@/components/owner-actions";
import { EmbedDialog } from "@/components/player/embed-dialog";
import { ExportMenu } from "@/components/player/export-menu";
import { SceneByline } from "@/components/player/scene-byline";
import { useEventBadge } from "@/components/player/use-event-badge";
import { useExport } from "@/components/player/use-export";
import {
  BgPicker,
  type FitMode,
  PlayerSettings,
  type RendererKind,
} from "@/components/player/view-controls";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/use-is-mobile";
import type { LottieCompat } from "@/hooks/use-lottie-compat";
import type { CommunityScene } from "@/hooks/use-scene";
import type { ExportTarget } from "@/lib/export-target";
import { humanBytes } from "@/lib/import-size";

export function PlayerPanel({
  source,
  playerSource,
  community,
  error,
  onError,
  player,
  onPlayerReady,
  onSceneRoot,
  mode,
  onModeChange,
  selection,
  selected,
  onSelect,
  onSelectMany,
  exportTarget,
  onExportTargetChange,
  lottieCompat,
  selectedSelector,
  onClearSelection,
  copilotOpen,
  onToggleCopilot,
  onEdit,
  autoKey,
  onion = false,
  lockedState = null,
}: {
  /** Latest editor text (save, export, byline). */
  source: string;
  /** What the player renders — trails `source` while typing. */
  playerSource: string;
  /** Set only on `/s/$id`; its `mine` flag unlocks the owner controls. */
  community: CommunityScene | null;
  error: string | null;
  onError: (message: string | null) => void;
  player: PopkornPlayer | null;
  onPlayerReady: (player: PopkornPlayer | null) => void;
  /** The built node tree, on every scene (re)build. */
  onSceneRoot: (root: SceneNode) => void;
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  selection: Selection | null;
  /** The whole selection, primary last. */
  selected: Selection[];
  onSelect: (selection: Selection | null) => void;
  onSelectMany: (selected: Selection[]) => void;
  exportTarget: ExportTarget;
  onExportTargetChange: (target: ExportTarget) => void;
  lottieCompat: LottieCompat;
  selectedSelector?: string | null;
  onClearSelection?: () => void;
  copilotOpen: boolean;
  onToggleCopilot: () => void;
  /** Applies canvas edits (move/resize/rotate); without it edit mode only selects. */
  onEdit?: OnEdit;
  autoKey?: boolean;
  /** Ghost the poses around the playhead (edit mode). */
  onion?: boolean;
  /** The picked non-default state; canvas moves are refused while it shows. */
  lockedState?: string | null;
}) {
  const [bgIndex, setBgIndex] = useState(2); // Paper
  const [controlsVisible, setControlsVisible] = useState(true);
  const [loop, setLoop] = useState(true);
  const [fit, setFit] = useState<FitMode>("contain");
  const [renderer, setRenderer] = useState<RendererKind>("canvas");
  const [showEmbed, setShowEmbed] = useState(false);
  // Right-click context menu over the player area ({x,y} | null).
  const [bgMenu, setBgMenu] = useState<{ x: number; y: number } | null>(null);
  const eventBadge = useEventBadge(player);
  const isMobile = useIsMobile();
  const { exporting, prompt, closePrompt, runExport, cancelExport } =
    useExport(source);

  const [sceneRoot, setSceneRoot] = useState<SceneNode | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const editing = mode === "edit";

  const activeBg = PLAYER_BACKGROUNDS[bgIndex];
  const showLottieWarnings =
    exportTarget === "lottie" && lottieCompat.warnings.length > 0;

  return (
    <div className="flex flex-1 flex-col bg-background overflow-hidden">
      {/* Toolbar */}
      {/* Scrolls sideways rather than clipping: on a phone the owner controls
          and the view controls together outrun the width. Button labels drop
          below @3xl, e.g. with the copilot open. */}
      <div className="@container flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <SceneByline community={community} source={source} />
        {community?.mine && (
          <div className="flex shrink-0 items-center gap-1">
            <OwnerActions
              key={community.id}
              community={community}
              source={source}
            />
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {showLottieWarnings && (
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 text-[11px] font-medium text-amber-500 transition-colors hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`${lottieCompat.warnings.length} Lottie export warnings`}
                >
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>{lottieCompat.warnings.length}</span>
                  <span className="hidden @3xl:inline">
                    Lottie warning
                    {lottieCompat.warnings.length === 1 ? "" : "s"}
                  </span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80">
                <div className="border-b border-border px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-amber-500">
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle className="size-3.5" />
                      {lottieCompat.warnings.length} Lottie export warning
                      {lottieCompat.warnings.length === 1 ? "" : "s"}
                    </span>
                    <span className="font-mono text-[10px] font-normal text-muted-foreground">
                      {lottieCompat.lottieBytes !== null
                        ? `${humanBytes(lottieCompat.lottieBytes)} vs ${humanBytes(lottieCompat.popkornBytes)}`
                        : humanBytes(lottieCompat.popkornBytes)}
                    </span>
                  </div>
                </div>
                <ul className="max-h-48 space-y-2 overflow-auto px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                  {lottieCompat.warnings.map((w, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: warning strings are positional
                    <li key={i} className="flex gap-1.5">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-amber-500/70" />
                      <span>
                        <span className="text-foreground">{w}</span> — works
                        as-is on the Popkorn player.
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => onExportTargetChange("popkorn")}
                  >
                    Switch target to Popkorn
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-7 gap-1 px-2 text-[11px]"
                    onClick={() => setShowEmbed(true)}
                  >
                    <Code2 className="size-3" />
                    Embed player
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={mode === "edit"}
            aria-label="Edit mode"
            data-tour="mode"
            onClick={() => onModeChange(mode === "edit" ? "prompt" : "edit")}
            className="group relative hidden h-7 cursor-pointer grid-cols-2 items-center rounded-full bg-foreground/[0.12] p-0.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid"
          >
            <span className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-full bg-primary shadow-[0_1px_3px_rgba(0,0,0,0.4)] transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] group-aria-checked:translate-x-full motion-reduce:transition-none" />
            <span className="relative flex items-center justify-center gap-1.5 px-3 text-primary-foreground transition-colors duration-200 group-aria-checked:text-muted-foreground">
              <Sparkles className="size-3.5" />
              Prompt
            </span>
            <span className="relative flex items-center justify-center gap-1.5 px-3 text-muted-foreground transition-colors duration-200 group-aria-checked:text-primary-foreground">
              <MousePointer2 className="size-3.5" />
              Edit
            </span>
          </button>
          <div className="mx-1 hidden h-5 w-px bg-border sm:block" />
          <ExportMenu
            exporting={exporting}
            onExport={runExport}
            onEmbedPopkorn={() => setShowEmbed(true)}
            onCancel={cancelExport}
            lottieBytes={lottieCompat.lottieBytes}
            popkornBytes={lottieCompat.popkornBytes}
            lottieWarningCount={lottieCompat.warnings.length}
            exportTarget={exportTarget}
            onExportTargetChange={onExportTargetChange}
          />
          <div className="mx-1 h-5 w-px bg-border" />
          <BgPicker bgIndex={bgIndex} onSelect={setBgIndex} />
          {/* Mobile only: the panel is a drawer there; on desktop it is always shown. */}
          {isMobile && (
            <>
              <div className="mx-1 h-5 w-px bg-border" />
              <Button
                data-tour="copilot"
                variant="outline"
                aria-pressed={copilotOpen}
                size="sm"
                className="h-7 gap-1.5 px-2 text-xs"
                onClick={onToggleCopilot}
              >
                <Sparkles className="size-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Player content */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click affordance only (player options also reachable via the settings button); no semantic element or keyboard equivalent applies */}
      <div
        ref={areaRef}
        className="relative flex flex-1 items-center justify-center p-6 overflow-hidden"
        onContextMenu={(e) => {
          e.preventDefault();
          setBgMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div
          ref={wrapperRef}
          className="group/player relative flex w-full max-w-[960px] rounded-xl border border-border/60 shadow-2xl shadow-black/30 overflow-hidden"
          style={{
            height: "100%",
            backgroundColor:
              activeBg.value === "transparent" ? undefined : activeBg.value,
          }}
        >
          <MotionCanvas
            key={renderer}
            source={playerSource}
            controls={controlsVisible}
            loop={loop}
            fit={fit}
            renderer={renderer}
            interactive={!editing}
            style={{ height: "100%", backgroundColor: activeBg.value }}
            onError={(err) => onError(err.message)}
            onSceneReady={(root) => {
              onError(null);
              setSceneRoot(root);
              onSceneRoot(root);
            }}
            onPlayerReady={onPlayerReady}
          >
            <div slot="controls-end" className="ml-auto flex items-center">
              <PlayerSettings
                fit={fit}
                onFit={setFit}
                renderer={renderer}
                onRenderer={setRenderer}
                loop={loop}
                onToggleLoop={() => setLoop((v) => !v)}
                controls={controlsVisible}
                onToggleControls={() => setControlsVisible((v) => !v)}
                bgIndex={bgIndex}
                onSelectBg={setBgIndex}
              />
            </div>
          </MotionCanvas>
          {editing && onion && (
            <OnionSkin
              player={player}
              source={playerSource}
              fit={fit}
              controls={controlsVisible}
            />
          )}
          {!controlsVisible && (
            <div className="absolute right-2 bottom-2 z-20 opacity-0 transition-opacity group-hover/player:opacity-100 focus-within:opacity-100">
              <PlayerSettings
                fit={fit}
                onFit={setFit}
                renderer={renderer}
                onRenderer={setRenderer}
                loop={loop}
                onToggleLoop={() => setLoop((v) => !v)}
                controls={controlsVisible}
                onToggleControls={() => setControlsVisible((v) => !v)}
                bgIndex={bgIndex}
                onSelectBg={setBgIndex}
                triggerClassName="size-7 rounded-md bg-black/55 backdrop-blur-sm hover:bg-black/75"
              />
            </div>
          )}
        </div>
        {editing && (
          <EditLayer
            player={player}
            areaRef={areaRef}
            wrapperRef={wrapperRef}
            selection={selection}
            selected={selected}
            onSelect={onSelect}
            onSelectMany={onSelectMany}
            source={source}
            sceneRoot={sceneRoot}
            onEdit={onEdit}
            autoKey={autoKey}
            lockedState={lockedState}
          />
        )}
        {/* Event badge — flashes the latest player DOM event (click / machine).
            Non-interactive so it never intercepts the pointer. */}
        {eventBadge && !editing && (
          <Badge
            variant="glass"
            shape="tag"
            className="pointer-events-none absolute top-4 left-4 z-30 font-mono font-normal"
          >
            {eventBadge}
          </Badge>
        )}
        {/* Active selection pill — lets the user see and clear what "this one"
            refers to when prompting their agent. */}
        {selectedSelector && (
          <div className="absolute top-4 right-4 z-30 flex items-center gap-1.5 rounded-full border border-border bg-popover/90 py-1 pr-1.5 pl-2.5 text-[11px] text-foreground shadow-md backdrop-blur-md">
            <Crosshair className="size-3 text-primary" />
            <span className="font-mono">{selectedSelector}</span>
            {onClearSelection && (
              <button
                type="button"
                onClick={onClearSelection}
                aria-label="Clear selection"
                className="rounded-full p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}
        {/* Scene error overlay */}
        {error && (
          <Alert
            variant="destructive"
            className="absolute bottom-5 left-1/2 z-30 w-max max-w-[calc(100%-2.5rem)] -translate-x-1/2 items-center text-foreground backdrop-blur-md"
          >
            <AlertCircle />
            <span className="max-w-[420px] truncate font-mono" title={error}>
              {error}
            </span>
          </Alert>
        )}
        {bgMenu && (
          <BgContextMenu
            key={`${bgMenu.x},${bgMenu.y}`}
            position={bgMenu}
            onClose={() => setBgMenu(null)}
            fit={fit}
            onFit={setFit}
            renderer={renderer}
            onRenderer={setRenderer}
            bgIndex={bgIndex}
            onSelectBg={setBgIndex}
            loop={loop}
            onToggleLoop={() => setLoop((v) => !v)}
            controls={controlsVisible}
            onToggleControls={() => setControlsVisible((v) => !v)}
          />
        )}
        {prompt && (
          <ExportDialog
            format={prompt.format}
            stage={prompt.stage}
            scale={prompt.scale}
            lengthMs={prompt.lengthMs}
            onSubmit={closePrompt}
            onCancel={() => closePrompt(null)}
          />
        )}
        {showEmbed && (
          <EmbedDialog
            source={source}
            popkornBytes={lottieCompat.popkornBytes}
            lottieBytes={lottieCompat.lottieBytes}
            warnings={lottieCompat.warnings}
            onClose={() => setShowEmbed(false)}
          />
        )}
      </div>
    </div>
  );
}
