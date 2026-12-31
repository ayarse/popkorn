import { useUser } from "@clerk/tanstack-react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { toolLabel } from "@/lib/agent";
import { isToolError } from "@/lib/agent-defs";
import { loadAgentExamples } from "@/lib/agent-examples";
import { executeToolAsync, type ToolContext } from "@/lib/agent-tools";
import { track } from "@/lib/analytics";
import type { ExportTarget } from "@/lib/export-target";
import { loadChunk } from "@/lib/stale";
import { handleTabFrame } from "./tab-frame";

export type OwnAgentStatus = "idle" | "waiting" | "connected" | "disconnected";

// `at` is the event's arrival time (ms epoch).
export type OwnAgentEvent = {
  id: number;
  tool: string;
  label: string;
  ok: boolean;
  at: number;
  // From announce: the user's ask and the agent's closing line.
  request?: string;
  summary?: string;
};

const announced = (v: unknown) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : undefined;

let eventSeq = 0;

const MAX_EVENTS = 20;

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

const STORAGE_KEY = "popkorn.agent.mcp-session";

// NOTE: the protocol has no turn id; a turn starts at announce(request) or after this idle gap between tool calls.
const AGENT_TURN_GAP_MS = 60_000;
// Well inside the relay's 30s limit on a tool call.
const LOTTIE_CHECK_MS = 10_000;
let agentTurn = 0;
let lastAgentCall = 0;

function readStoredId(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredId(id: string) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // ignore (private mode / storage disabled)
  }
}

/** Tool context over the live editor buffer, shared by every external agent
 * transport. commit() writes the ref directly because two tool calls can land
 * between React renders. */
export async function liveToolContext(
  sourceRef: { current: string },
  applyRef: { current: (css: string, coalesceKey?: string) => void },
  targetRef?: { current: ExportTarget },
  selectionRef?: { current: string | null },
): Promise<ToolContext> {
  const now = Date.now();
  if (now - lastAgentCall > AGENT_TURN_GAP_MS) agentTurn++;
  lastAgentCall = now;
  return {
    getSource: () => sourceRef.current,
    // One agent turn's edits share an undo entry.
    commit: (next) => {
      sourceRef.current = next;
      applyRef.current(next, `agent:${agentTurn}`);
    },
    startTurn: () => {
      agentTurn++;
    },
    getExportTarget: () => targetRef?.current ?? "lottie",
    getSelection: () => selectionRef?.current ?? null,
    // Only read_example needs these, so a failed load leaves the other tools working.
    examples: await loadAgentExamples().catch(() => undefined),
    renderFrames: async (src, args) =>
      (await loadChunk(import("@/lib/frame-sheet"))).renderFrameSheet(
        src,
        args,
      ),
    lottieWarnings: async (src) =>
      (await loadChunk(import("@/lib/lottie-export"))).lottieWarningsInWorker(
        src,
        { signal: AbortSignal.timeout(LOTTIE_CHECK_MS) },
      ),
  };
}

/** Bring-your-own-agent session: holds the tab side of the CopilotSession
 * WebSocket and executes relayed tool calls against the live editor buffer.
 * The session id is minted client-side and persisted in localStorage, and on
 * the Clerk account when signed in, so the capability URL (the pairing) stays
 * stable across reloads, browsers, and devices. */
export function useOwnAgent(
  source: string,
  onApplySource: (css: string, coalesceKey?: string) => void,
  exportTarget: ExportTarget = "lottie",
  selectedSelector: string | null = null,
  /** Whether a stored session reconnects by itself. */
  autoConnect = true,
) {
  // NOTE: no agent-liveness signal — "connected" persists after the agent
  // exits; a last-activity timestamp is the upgrade path.
  const [status, setStatus] = useState<OwnAgentStatus>("idle");
  const [sessionId, setSessionId] = useState<string | null>(() =>
    readStoredId(),
  );
  const [clientName, setClientName] = useState<string | null>(null);
  const [events, setEvents] = useState<OwnAgentEvent[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<{
    attempt: number;
    timer?: ReturnType<typeof setTimeout>;
  }>({ attempt: 0 });
  // Refs so the long-lived socket handler always sees the current buffer and
  // apply callback; commit() also writes the ref directly because two tool
  // calls can land between React renders.
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const applyRef = useRef(onApplySource);
  applyRef.current = onApplySource;
  const targetRef = useRef<ExportTarget>(exportTarget);
  targetRef.current = exportTarget;
  const selectionRef = useRef<string | null>(selectedSelector);
  selectionRef.current = selectedSelector;

  // Signed in, the account's id wins over this browser's: one URL everywhere.
  const { user } = useUser();
  const accountId =
    typeof user?.unsafeMetadata.mcpSession === "string"
      ? user.unsafeMetadata.mcpSession
      : null;
  const persist = useCallback(
    (id: string) => {
      writeStoredId(id);
      if (user && accountId !== id) {
        user
          .update({
            unsafeMetadata: { ...user.unsafeMetadata, mcpSession: id },
          })
          .catch(() => {}); // this browser still has it; retried next load
      }
    },
    [user, accountId],
  );

  // Opens the tab socket for a given session id; shared by connect() (which
  // reuses or mints an id) and rotate() (which always mints a fresh one).
  const openSocket = useCallback((id: string) => {
    clearTimeout(retryRef.current.timer);
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/mcp/${id}/tab`);
    wsRef.current = ws;

    ws.onopen = () => {
      retryRef.current.attempt = 0;
    };

    ws.onmessage = async (e) => {
      if (typeof e.data !== "string") return;
      const frame = await handleTabFrame(e.data, {
        execute: async (name, args) =>
          executeToolAsync(
            name,
            args,
            await liveToolContext(sourceRef, applyRef, targetRef, selectionRef),
          ),
        isError: isToolError,
      });
      if (frame === null) return;
      if (frame.kind === "client") {
        // Analytics: client and tool names only — no scene source or args.
        if (frame.isNew)
          track("mcp_client", { client: frame.name ?? "unknown" });
        setClientName(frame.name);
        setStatus("connected");
        return;
      }
      track("mcp_tool", { tool: frame.name, ok: frame.isError ? 0 : 1 });
      setStatus("connected");
      setEvents((prev) => [
        ...prev.slice(-(MAX_EVENTS - 1)),
        {
          id: eventSeq++,
          tool: frame.name,
          label: toolLabel({
            name: frame.name,
            args: frame.args,
            result: frame.result,
          }),
          ok: !frame.isError,
          at: Date.now(),
          ...(frame.name === "announce" && {
            request: announced(frame.args.request),
            summary: announced(frame.args.summary),
          }),
        },
      ]);
      ws.send(
        JSON.stringify({
          id: frame.id,
          result: frame.result,
          isError: frame.isError,
          images: frame.images,
        }),
      );
    };

    // Reconnects with exponential backoff unless another tab took over the
    // session (server close reason "replaced").
    ws.onclose = (e) => {
      if (wsRef.current !== ws) return;
      setStatus("disconnected");
      if (e.reason === "replaced") return;
      const retry = retryRef.current;
      const delay = Math.min(
        RECONNECT_MAX_MS,
        RECONNECT_BASE_MS * 2 ** retry.attempt++,
      );
      retry.timer = setTimeout(() => {
        if (wsRef.current !== ws) return;
        setStatus("waiting");
        openSocket(id);
      }, delay);
    };
  }, []);

  const connect = useCallback(() => {
    wsRef.current?.close();
    const id = sessionId ?? crypto.randomUUID();
    if (!sessionId) persist(id);
    setSessionId(id);
    setStatus("waiting");
    openSocket(id);
  }, [sessionId, openSocket, persist]);

  // Mints a fresh session id (new capability URL) for when the old one
  // leaked or the user wants a clean break — closes the old socket first.
  const rotate = useCallback(() => {
    wsRef.current?.close();
    const id = crypto.randomUUID();
    persist(id);
    setSessionId(id);
    setStatus("waiting");
    openSocket(id);
  }, [openSocket, persist]);

  const disconnect = useCallback(() => {
    clearTimeout(retryRef.current.timer);
    wsRef.current?.close();
    wsRef.current = null;
    setStatus("idle");
    setClientName(null);
  }, []);

  // Auto-reconnect: a stored session id means an MCP client may already be
  // configured with its URL, so re-open the tab socket as soon as the
  // playground loads instead of waiting for the user to open the Copilot
  // panel. Runs once autoConnect is on; the wsRef guard keeps StrictMode's
  // double-invoke from opening two sockets.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on autoConnect only by design
  useEffect(() => {
    if (autoConnect && sessionId && !wsRef.current) connect();
  }, [autoConnect]);

  // Account sync once Clerk loads: adopt the account's id (re-opening a live
  // socket on it), or upload this browser's existing pairing if it has none.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the account id only
  useEffect(() => {
    if (!user) return;
    if (!accountId) {
      if (sessionId) persist(sessionId);
      return;
    }
    if (accountId === sessionId) return;
    writeStoredId(accountId);
    setSessionId(accountId);
    if (wsRef.current) {
      wsRef.current.close();
      setStatus("waiting");
      openSocket(accountId);
    }
  }, [user?.id, accountId]);

  useEffect(
    () => () => {
      clearTimeout(retryRef.current.timer);
      wsRef.current?.close();
      wsRef.current = null;
    },
    [],
  );

  const mcpUrl = sessionId ? `${location.origin}/mcp/${sessionId}` : null;
  return { status, mcpUrl, clientName, events, connect, rotate, disconnect };
}
