import {
  isToolError,
  MCP_INSTRUCTIONS,
  READ_ONLY_TOOLS,
  readDocs,
  TOOL_DEFS,
  type ToolImage,
} from "../lib/agent-defs";
import { handleMcpMessage, type ToolCallResult, toMcpTools } from "./mcp";

/** Tool calls answered without a tab round-trip (the docs ship in the worker
 * bundle). Returns null for anything that still needs to be relayed. */
export function localToolResult(
  name: string,
  args: Record<string, unknown> = {},
): ToolCallResult | null {
  if (name !== "read_docs") return null;
  const text = readDocs(args);
  return { text, isError: isToolError(text) };
}

// Minimal structural types for the workerd surface this class touches.
// NOTE: `wrangler types` globals collide with the DOM lib this package
// compiles against (see vite-env.d.ts), so these stay hand-rolled, same as
// lib/scenes.ts does for D1.
type SessionSocket = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readyState: number;
};
type DurableCtx = {
  acceptWebSocket(ws: SessionSocket): void;
  getWebSockets(): SessionSocket[];
};
declare const WebSocketPair: new () => { 0: SessionSocket; 1: SessionSocket };

export function isToolImage(v: unknown): v is ToolImage {
  const img = v as ToolImage;
  return (
    typeof img?.data === "string" &&
    typeof img?.mimeType === "string" &&
    img.mimeType.startsWith("image/")
  );
}

const NOT_CONNECTED =
  "Playground tab not connected. Open usepopkorn.dev, click Connect in the Copilot panel, and keep the tab open.";

// WebSocket.OPEN
const OPEN = 1;

const CALL_TIMEOUT_MS = 30_000;

const MCP_TOOLS = toMcpTools(TOOL_DEFS, READ_ONLY_TOOLS);

/** Correlates relayed tool calls with their tab replies. In-memory only: an
 * in-flight MCP request keeps the DO active, and anything older than the
 * timeout is dead anyway. */
export class PendingCalls {
  // Seeded randomly, not from 1: a fresh DO instance after eviction must not
  // reuse ids from the evicted instance, or a stale tab reply arriving late
  // could settle the wrong call.
  private nextId = Math.floor(Math.random() * 2 ** 30);
  private pending = new Map<
    number,
    {
      ws: SessionSocket;
      settle: (r: ToolCallResult) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(private timeoutMs = CALL_TIMEOUT_MS) {}

  /** `ws` is the tab the call goes to. */
  create(ws: SessionSocket): { id: number; promise: Promise<ToolCallResult> } {
    const id = this.nextId++;
    const promise = new Promise<ToolCallResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({
          text: "Tool call timed out: the playground tab didn't respond.",
          isError: true,
        });
      }, this.timeoutMs);
      this.pending.set(id, { ws, settle: resolve, timer });
    });
    return { id, promise };
  }

  resolve(id: number, result: ToolCallResult): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    entry.settle(result);
  }

  /** Settles every call sent to a tab that is gone. */
  failFor(ws: SessionSocket, text: string): void {
    for (const [id, call] of this.pending)
      if (call.ws === ws) this.resolve(id, { text, isError: true });
  }
}

/** One Copilot session: the MCP http face for the user's agent and the
 * WebSocket face for the playground tab, bridged by PendingCalls. */
export class CopilotSession {
  private calls = new PendingCalls();
  // The connected agent's clientInfo.name, forwarded to the tab for display.
  // In-memory: lost on hibernation, resent on the next initialize.
  private clientName: string | null = null;
  // Whether a tab has heard of this agent, so a reconnecting tab isn't told it is new.
  private clientSent = false;

  constructor(private ctx: DurableCtx) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/tab")) return this.connectTab(request);
    if (request.method === "DELETE") return new Response(null, { status: 200 });
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    let msg: unknown;
    try {
      msg = await request.json();
    } catch {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        },
        { status: 400 },
      );
    }
    if (Array.isArray(msg)) {
      return new Response("Batching not supported", { status: 400 });
    }

    const m = msg as { method?: string; params?: any };
    if (m.method === "initialize") {
      this.clientName = m.params?.clientInfo?.name ?? null;
      this.clientSent = false;
      this.sendClient(this.tab());
    }

    const res = await handleMcpMessage(msg, {
      tools: MCP_TOOLS,
      instructions: MCP_INSTRUCTIONS,
      callTool: (name, args) => {
        const local = localToolResult(name, args);
        return local ? Promise.resolve(local) : this.relay(name, args);
      },
    });
    if (res === null) return new Response(null, { status: 202 });
    return Response.json(res);
  }

  private connectTab(request: Request): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    // One tab per session — a reconnect replaces the previous socket.
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, "replaced");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    if (this.clientName) this.sendClient(pair[1]);
    return new Response(null, {
      status: 101,
      webSocket: pair[0],
    } as ResponseInit & { webSocket: SessionSocket });
  }

  /** The connected tab; one it replaced is still listed until its close completes. */
  private tab(): SessionSocket | undefined {
    return this.ctx.getWebSockets().find((ws) => ws.readyState === OPEN);
  }

  private sendClient(ws: SessionSocket | undefined): void {
    if (!ws) return;
    try {
      ws.send(
        JSON.stringify({
          type: "client",
          name: this.clientName,
          isNew: !this.clientSent,
        }),
      );
      this.clientSent = true;
    } catch {
      // Closing socket; the tab's reconnect handles it.
    }
  }

  private relay(
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolCallResult> {
    const ws = this.tab();
    if (!ws) return Promise.resolve({ text: NOT_CONNECTED, isError: true });
    const { id, promise } = this.calls.create(ws);
    try {
      ws.send(JSON.stringify({ id, name, args }));
    } catch {
      this.calls.resolve(id, { text: NOT_CONNECTED, isError: true });
    }
    return promise;
  }

  webSocketMessage(_ws: SessionSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") return;
    let frame: {
      id?: number;
      result?: string;
      isError?: boolean;
      images?: unknown;
    };
    try {
      frame = JSON.parse(message);
    } catch {
      return;
    }
    if (typeof frame.id !== "number" || typeof frame.result !== "string")
      return;
    this.calls.resolve(frame.id, {
      text: frame.result,
      isError: frame.isError === true,
      ...(Array.isArray(frame.images)
        ? { images: frame.images.filter(isToolImage) }
        : {}),
    });
  }

  webSocketClose(ws: SessionSocket): void {
    this.calls.failFor(ws, NOT_CONNECTED);
  }
}
