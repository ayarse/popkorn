import { type LucideIcon, Plug, Sparkles, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import {
  ConnectAgent,
  PromptList,
  StatusDot,
} from "@/components/agent/connect-agent";
import { randomVerb } from "@/components/agent/working-verbs";
import { Button } from "@/components/ui/button";
import { labelClass } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { type OwnAgentEvent, useOwnAgent } from "@/hooks/use-own-agent";
import { cn } from "@/lib/utils";

// How long the log keeps its working indicator after an event.
const AGENT_ACTIVE_MS = 4000;

export type AgentPanelProps = {
  open: boolean;
  onClose: () => void;
  source: string;
  onApplySource: (css: string) => void;
  fullscreen?: boolean;
};

function AgentPanel({
  open,
  onClose,
  source,
  onApplySource,
  fullscreen,
}: AgentPanelProps) {
  const own = useOwnAgent(source, onApplySource);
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
    if (el) el.scrollTop = el.scrollHeight;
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
          <HeaderIconButton icon={X} label="Close panel" onClick={onClose} />
        </div>

        <div
          ref={scrollRef}
          className="flex flex-1 flex-col gap-5 overflow-y-auto p-3"
        >
          {(!connected || setupOpen) && (
            <ConnectAgent
              status={own.status}
              mcpUrl={own.mcpUrl}
              clientName={own.clientName}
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
                  Ask your agent for an animation
                </h3>
                <p className="text-[12px] leading-relaxed text-muted-foreground">
                  Its edits land in the editor as it makes them, and its
                  activity shows up here. Some prompts to try:
                </p>
                <PromptList />
              </section>
            )
          )}
        </div>
      </div>
    </div>
  );
}

// A quiet muted "<Verb>…" row: one random verb per mount, rerolled every 5–10s
// while it stays on screen.
function WorkingIndicator() {
  const [verb, setVerb] = useState(randomVerb);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      timer = setTimeout(
        () => {
          setVerb(randomVerb());
          tick();
        },
        5000 + Math.random() * 5000,
      );
    };
    tick();
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12px] leading-snug text-muted-foreground">
      <span className="size-1 shrink-0 animate-pulse rounded-full bg-muted-foreground/50" />
      <span className="min-w-0 truncate" title={`${verb}…`}>
        {verb}…
      </span>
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

// The agent's tool activity, with a working indicator shortly after its
// latest event.
function ToolLog({ events }: { events: OwnAgentEvent[] }) {
  const active = useRecent(events[events.length - 1]?.at, AGENT_ACTIVE_MS);
  return (
    <section className="space-y-2">
      <h3 className={labelClass}>Activity</h3>
      <div className="flex flex-col gap-1">
        {events.map((ev, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: append-only log, index is stable
            key={i}
            className={cn(
              "flex min-w-0 items-center gap-2 text-[12px] leading-snug",
              ev.ok ? "text-muted-foreground" : "text-destructive",
            )}
          >
            <span
              className={cn(
                "size-1 shrink-0 rounded-full",
                ev.ok ? "bg-muted-foreground/50" : "bg-destructive",
              )}
            />
            <span className="min-w-0 truncate" title={ev.label}>
              {ev.label}
            </span>
          </div>
        ))}
        {active && <WorkingIndicator />}
      </div>
    </section>
  );
}

export default AgentPanel;
