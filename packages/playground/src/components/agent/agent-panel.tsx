import {
  AlertTriangle,
  Crosshair,
  type LucideIcon,
  Plug,
  Sparkles,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import {
  ConnectAgent,
  ContinueOnComputer,
  PromptList,
  StatusDot,
} from "@/components/agent/connect-agent";
import { randomVerb } from "@/components/agent/working-verbs";
import AITextLoading from "@/components/kokonutui/ai-text-loading";
import AIToolCalls, {
  type ToolCallItem,
} from "@/components/kokonutui/ai-tool-calls";
import { Button } from "@/components/ui/button";
import { labelClass } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMediaQuery } from "@/hooks/use-is-mobile";
import { type OwnAgentEvent, useOwnAgent } from "@/hooks/use-own-agent";
import type { ExportTarget } from "@/lib/export-target";
import { cn } from "@/lib/utils";

// How long the log keeps its working indicator after an event.
const AGENT_ACTIVE_MS = 4000;

export type AgentPanelProps = {
  open: boolean;
  onClose: () => void;
  source: string;
  onApplySource: (css: string, coalesceKey?: string) => void;
  exportTarget: ExportTarget;
  lottieWarnings: string[];
  selectedSelector?: string | null;
  onClearSelection?: () => void;
  importedFrom?: string | null;
  onImport?: () => void;
  fullscreen?: boolean;
  /** Edit mode's Copilot | Inspector switch, above the header. */
  tabs?: ReactNode;
};

function AgentPanel({
  open,
  onClose,
  source,
  onApplySource,
  exportTarget,
  lottieWarnings,
  selectedSelector = null,
  onClearSelection,
  importedFrom,
  onImport,
  fullscreen,
  tabs,
}: AgentPanelProps) {
  // A session has one live tab, so a phone only takes it once the panel is opened.
  const isPhone = useMediaQuery("(max-width: 639px) and (pointer: coarse)");
  const [armed, setArmed] = useState(!isPhone);
  if (open && !armed) setArmed(true);
  const own = useOwnAgent(
    source,
    onApplySource,
    exportTarget,
    selectedSelector,
    armed,
  );
  const [setupOpen, setSetupOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Clears the API-key config stored by the old in-app chat.
  useEffect(() => {
    try {
      localStorage.removeItem("popkorn.agent.config");
    } catch {}
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run triggers — keep the newest activity in view
  useEffect(() => {
    const el = scrollRef.current;
    // With no activity yet the panel is setup steps, which read from the top.
    if (el && own.events.length > 0) el.scrollTop = el.scrollHeight;
  }, [own.events, open]);

  // First open mints the link so its commands show without another click.
  // biome-ignore lint/correctness/useExhaustiveDependencies: connect is re-created every render
  useEffect(() => {
    if (open && own.status === "idle" && !own.mcpUrl) own.connect();
  }, [open, own.status, own.mcpUrl]);

  if (!open) return null;

  const connected = own.status === "connected";

  return (
    <div
      data-tour={fullscreen ? undefined : "copilot"}
      className={
        fullscreen
          ? "fixed inset-0 z-50 flex flex-col bg-popover/95 text-popover-foreground backdrop-blur-sm animate-in fade-in-0"
          : "flex w-[360px] shrink-0 flex-col border-l border-border bg-popover text-popover-foreground animate-in fade-in-0 slide-in-from-right-2"
      }
    >
      <div
        className={cn(
          "flex h-full flex-col",
          fullscreen && "mx-auto w-full max-w-3xl",
        )}
      >
        {tabs}
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
          <AgentAvatar />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[13px] font-semibold">
              Popkorn Copilot
            </div>
            <div className="flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
              <StatusDot status={own.status} />
              {own.status === "connected"
                ? `${own.clientName ?? "Your agent"} connected`
                : own.status === "waiting"
                  ? "Waiting for your agent…"
                  : "Not connected"}
            </div>
          </div>
          {connected && (
            <HeaderIconButton
              icon={Plug}
              label="Connection details"
              onClick={() => setSetupOpen((v) => !v)}
            />
          )}
          {fullscreen && (
            <HeaderIconButton icon={X} label="Close panel" onClick={onClose} />
          )}
        </div>

        <div
          ref={scrollRef}
          className="flex flex-1 flex-col gap-5 overflow-y-auto p-3"
        >
          {selectedSelector && (
            <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-[11px]">
              <Crosshair className="size-3.5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1 leading-snug">
                <div className="truncate font-mono font-medium text-foreground">
                  {selectedSelector}
                </div>
                <div className="text-muted-foreground">
                  Selected for your agent ("this one")
                </div>
              </div>
              {onClearSelection && (
                <button
                  type="button"
                  onClick={onClearSelection}
                  aria-label="Clear selected element"
                  className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          )}
          {exportTarget === "lottie" && lottieWarnings.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed">
              <div className="flex items-center gap-1.5 font-medium text-amber-500">
                <AlertTriangle className="size-3.5 shrink-0" />
                {lottieWarnings.length} Lottie warning
                {lottieWarnings.length === 1 ? "" : "s"}
              </div>
              <ul className="space-y-1 text-muted-foreground">
                {lottieWarnings.slice(0, 4).map((w, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: warning strings are positional
                  <li key={i}>
                    <span className="text-foreground">{w}</span> — works as-is
                    on Popkorn player.
                  </li>
                ))}
                {lottieWarnings.length > 4 && (
                  <li>…+{lottieWarnings.length - 4} more</li>
                )}
              </ul>
            </div>
          )}
          {isPhone && !connected && <ContinueOnComputer />}
          {(!connected || setupOpen) && (
            <ConnectAgent
              status={own.status}
              mcpUrl={own.mcpUrl}
              clientName={own.clientName}
              importedFrom={importedFrom}
              onImport={onImport}
              onConnect={own.connect}
              onDisconnect={own.disconnect}
              onRotate={own.rotate}
            />
          )}
          {own.events.length > 0 ? (
            <ToolLog events={own.events} />
          ) : (
            connected &&
            !setupOpen && (
              <section className="space-y-2">
                <h3 className="text-[13px] font-medium text-foreground">
                  {importedFrom
                    ? `Ask for changes to this ${importedFrom}`
                    : "Describe an animation"}
                </h3>
                <p className="text-[12px] leading-relaxed text-muted-foreground">
                  {importedFrom ? (
                    "Edits land on the canvas live and activity shows up here. Try one:"
                  ) : (
                    <>
                      Tell your agent what you want — edits land on the canvas
                      live.{" "}
                      {onImport && (
                        <>
                          Or{" "}
                          <button
                            type="button"
                            onClick={onImport}
                            className="font-medium text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            import a Lottie or SVG
                          </button>{" "}
                          and ask for changes.
                        </>
                      )}
                    </>
                  )}
                </p>
                <PromptList mode={importedFrom ? "edit" : "generate"} />
              </section>
            )
          )}
        </div>
      </div>
    </div>
  );
}

function HeaderIconButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClick}
          aria-label={label}
          className="size-7"
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function AgentAvatar() {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-primary to-accent text-primary-foreground",
        "size-7",
      )}
    >
      <Sparkles className="size-4" />
    </div>
  );
}

// True until `ms` after `since`; re-renders once when the window lapses.
function useRecent(since: number | undefined, ms: number): boolean {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (since === undefined) return;
    const left = since + ms - Date.now();
    if (left <= 0) return;
    const t = setTimeout(rerender, left);
    return () => clearTimeout(t);
  }, [since, ms]);
  return since !== undefined && Date.now() - since < ms;
}

// The agent's tool activity: one folding block per turn. A turn starts at an
// announced request or after a pause, and ends at an announced summary.
function ToolLog({ events }: { events: OwnAgentEvent[] }) {
  const active = useRecent(events[events.length - 1]?.at, AGENT_ACTIVE_MS);
  const [verbs] = useState(() =>
    Array.from({ length: 6 }, () => `${randomVerb()}…`),
  );
  const turns: OwnAgentEvent[][] = [];
  for (const ev of events) {
    const turn = turns[turns.length - 1];
    const prev = turn?.[turn.length - 1];
    if (
      !prev ||
      ev.request ||
      turn.some((e) => e.summary) ||
      ev.at - prev.at > AGENT_ACTIVE_MS
    )
      turns.push([ev]);
    else turn.push(ev);
  }
  return (
    <section className="space-y-2">
      <h3 className={labelClass}>Activity</h3>
      <div className="flex flex-col gap-4">
        {turns.map((turn, t) => {
          const request = turn.find((e) => e.request)?.request;
          const summary = turn.filter((e) => e.summary).pop()?.summary;
          const calls: ToolCallItem[] = turn
            .filter((ev) => ev.tool !== "announce")
            .map((ev) => ({
              id: String(ev.id),
              tool: ev.tool,
              done: ev.label,
              state: ev.ok ? "output-available" : "output-error",
            }));
          if (active && !summary && t === turns.length - 1)
            calls.push({
              id: "working",
              tool: "working",
              running: (
                <AITextLoading
                  texts={verbs}
                  interval={2500}
                  label="Working"
                  className="justify-start text-[13px] font-normal text-foreground dark:text-foreground"
                />
              ),
              state: "input-available",
            });
          if (calls.length === 0)
            return (
              <div key={turn[0].id} className="flex flex-col gap-2">
                {request && <RequestBubble text={request} />}
                {summary && (
                  <p className="text-[13px] leading-relaxed">{summary}</p>
                )}
              </div>
            );
          return (
            <AIToolCalls
              key={turn[0].id}
              prompt={request}
              calls={calls}
              answer={summary}
              className="max-w-none"
            />
          );
        })}
      </div>
    </section>
  );
}

// Matches AIToolCalls' prompt bubble, for a turn with no tool calls.
function RequestBubble({ text }: { text: string }) {
  return (
    <p className="max-w-[85%] self-end text-pretty rounded-2xl rounded-br-md bg-zinc-800 px-3.5 py-2 text-[14px] leading-snug text-zinc-100">
      {text}
    </p>
  );
}

export default AgentPanel;
