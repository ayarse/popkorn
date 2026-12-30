import { Check, Copy, Monitor } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { OwnAgentStatus } from "@/hooks/use-own-agent";
import { track } from "@/lib/analytics";
import { cn } from "@/lib/utils";

export const CLIENTS = [
  {
    key: "claude",
    label: "Claude Code",
    snippet: (url: string) =>
      `claude mcp add --scope user --transport http popkorn ${url}`,
    hint: "Run this in your terminal, then start Claude Code and check it with /mcp.",
  },
  {
    key: "codex",
    label: "Codex",
    snippet: (url: string) => `codex mcp add popkorn --url ${url}`,
    hint: "Run this in your terminal, then start Codex and check it with /mcp.",
  },
  {
    key: "antigravity",
    label: "Antigravity",
    snippet: (url: string) =>
      `{\n  "mcpServers": {\n    "popkorn": { "serverUrl": "${url}" }\n  }\n}`,
    hint: "Add this to ~/.gemini/config/mcp_config.json, then restart popkorn from Antigravity's MCP Servers list.",
  },
  {
    key: "other",
    label: "Other",
    snippet: (url: string) => url,
    hint: "Add this URL to any MCP client that supports streamable HTTP.",
  },
] as const;

export const EXAMPLE_PROMPTS = [
  "Animate a rocket launching through clouds",
  "Create a looping loader with three morphing dots",
  "Make a celebratory checkmark burst for a payment screen",
];

export const EDIT_PROMPTS = [
  "Recolor the palette to warm sunset tones",
  "Make the motion 1.5× faster with snappier overshoot",
  "Swap the main icon for a star and keep the animation",
];

// Copies `text` and reports true for a moment afterwards.
function useCopy(text: string, onCopied?: () => void) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timerRef.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    onCopied?.();
    setCopied(true);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1200);
  };
  return { copied, copy };
}

function Step({
  n,
  title,
  children,
}: {
  n: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-[13px] font-medium text-foreground">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-[11px] text-muted-foreground">
          {n}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

function Command({ text, url }: { text: string; url: string }) {
  // Pairs with mcp_client: "copied the setup command → an agent showed up".
  const { copied, copy } = useCopy(text, () => track("mcp_command_copy"));
  const [before, after] = text.split(url);
  return (
    <div className="relative rounded-lg border border-border bg-background">
      <code className="block whitespace-pre-wrap py-2 pr-10 pl-3 font-mono text-[12px] leading-relaxed text-foreground">
        {before}
        <span className="break-all text-muted-foreground">{url}</span>
        {after}
      </code>
      <Button
        variant="ghost"
        size="icon"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy"}
        className="absolute top-1 right-1 size-7 text-muted-foreground hover:text-foreground"
      >
        {copied ? <Check className="text-primary" /> : <Copy />}
      </Button>
    </div>
  );
}

/** On a phone: send this page to the computer the agent runs on. */
export function ContinueOnComputer() {
  const url = location.href;
  const { copied, copy } = useCopy(url);
  const send = () => {
    track("send_to_computer");
    // Rejects when the share sheet is dismissed.
    if (navigator.share) navigator.share({ url }).catch(() => {});
    else void copy();
  };
  return (
    <section className="space-y-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
      <h3 className="flex items-center gap-2 text-[13px] font-medium text-foreground">
        <Monitor className="size-4 shrink-0" />
        Easiest on a computer
      </h3>
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        Copilot connects an AI agent like Claude Code, which usually runs on
        your computer. Open this page there to set it up.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={send}>
          {copied ? "Link copied" : "Send yourself the link"}
        </Button>
        <a
          href="/docs/getting-started"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          How it works
        </a>
      </div>
    </section>
  );
}

/** Example prompts; a click copies one for pasting into the agent. */
export function PromptList({
  mode = "generate",
}: {
  mode?: "generate" | "edit";
}) {
  const prompts = mode === "edit" ? EDIT_PROMPTS : EXAMPLE_PROMPTS;
  return (
    <div className="flex flex-col gap-1">
      {prompts.map((p) => (
        <PromptRow key={p} text={p} />
      ))}
    </div>
  );
}

function PromptRow({ text }: { text: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <button
      type="button"
      onClick={copy}
      className="group flex items-center gap-2 rounded-md border border-border/60 bg-secondary/30 px-2.5 py-1.5 text-left text-[12px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="min-w-0 flex-1">{text}</span>
      {copied ? (
        <Check className="size-3.5 shrink-0 text-primary" />
      ) : (
        <Copy className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      )}
    </button>
  );
}

const STATUS_COPY: Record<OwnAgentStatus, string> = {
  idle: "Not connected",
  waiting: "Waiting for your agent…",
  connected: "Agent connected",
  disconnected: "Disconnected",
};

export function StatusDot({ status }: { status: OwnAgentStatus }) {
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status === "connected" && "bg-primary",
        status === "waiting" && "animate-pulse bg-muted-foreground",
        (status === "idle" || status === "disconnected") && "bg-border",
      )}
    />
  );
}

export function ConnectAgent({
  status,
  mcpUrl,
  clientName,
  importedFrom,
  onImport,
  onConnect,
  onDisconnect,
  onRotate,
}: {
  status: OwnAgentStatus;
  mcpUrl: string | null;
  clientName: string | null;
  importedFrom?: string | null;
  onImport?: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onRotate: () => void;
}) {
  const [client, setClient] =
    useState<(typeof CLIENTS)[number]["key"]>("claude");
  const active = CLIENTS.find((c) => c.key === client) ?? CLIENTS[0];
  const live = status === "waiting" || status === "connected";
  const editing = Boolean(importedFrom);

  return (
    <div className="flex flex-col gap-5">
      <div className="space-y-1.5">
        <h3 className="text-[13px] font-medium text-foreground">
          {editing
            ? `Ask your agent to edit this ${importedFrom}`
            : "Describe an animation"}
        </h3>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          Connect Claude Code, Codex, Antigravity, or any MCP client to generate
          and tweak vector animations live here, with no account or API key
          needed.{" "}
          {!editing && onImport && (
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
        </p>
      </div>

      <Step n={1} title="Connect your agent">
        <ToggleGroup
          type="single"
          value={client}
          onValueChange={(v) => v && setClient(v as typeof client)}
          aria-label="Agent"
        >
          {CLIENTS.map((c) => (
            <ToggleGroupItem
              key={c.key}
              value={c.key}
              className="whitespace-nowrap py-1"
            >
              {c.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {mcpUrl ? (
          <>
            <Command text={active.snippet(mcpUrl)} url={mcpUrl} />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {active.hint}
            </p>
          </>
        ) : (
          <div className="h-[58px] animate-pulse rounded-lg border border-border bg-background" />
        )}
      </Step>

      <Step
        n={2}
        title={
          editing ? "Ask for changes" : "Describe an animation (click to copy)"
        }
      >
        <PromptList mode={editing ? "edit" : "generate"} />
      </Step>

      <div className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5">
        <div className="flex items-center gap-2 text-[12px]">
          <StatusDot status={status} />
          <span className="min-w-0 flex-1 truncate text-foreground">
            {clientName && status === "connected"
              ? `${clientName} connected`
              : STATUS_COPY[status]}
          </span>
          {live ? (
            <div className="-my-1 -mr-1.5 flex items-center">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-[12px] text-muted-foreground"
                onClick={onRotate}
              >
                New link
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-[12px] text-muted-foreground"
                onClick={onDisconnect}
              >
                Disconnect
              </Button>
            </div>
          ) : (
            <Button size="sm" className="-my-1 h-7" onClick={onConnect}>
              Connect
            </Button>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          The link is private to this browser. Anyone who has it can edit the
          scene while this tab is open. Keep the tab open while your agent
          works.
        </p>
      </div>
    </div>
  );
}
