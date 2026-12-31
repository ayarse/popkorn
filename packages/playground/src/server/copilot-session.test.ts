import { describe, expect, test } from "bun:test";
import {
  CopilotSession,
  isToolImage,
  localToolResult,
  PendingCalls,
} from "./copilot-session";

const tab = (readyState = 1) => ({
  readyState,
  sent: [] as string[],
  send(data: string) {
    this.sent.push(data);
  },
  close() {},
});

describe("localToolResult", () => {
  test("read_docs returns the authoring guide", () => {
    const result = localToolResult("read_docs");
    expect(result).not.toBeNull();
    expect(result?.isError).toBe(false);
    expect(result?.text.length).toBeGreaterThan(1000);
    expect(result?.text).toContain("## Quick reference");
    expect(result?.text).toContain("wrapper group");
  });

  test("read_docs serves requested reference sections", () => {
    const result = localToolResult("read_docs", { sections: ["12"] });
    expect(result?.text).toContain("## 12. @keyframes");
    expect(localToolResult("read_docs", { sections: ["zzz"] })?.isError).toBe(
      true,
    );
  });

  test("anything else falls through to the tab relay", () => {
    expect(localToolResult("get_outline")).toBeNull();
  });
});

describe("PendingCalls", () => {
  test("resolve() settles the matching promise", async () => {
    const calls = new PendingCalls();
    const a = calls.create(tab());
    const b = calls.create(tab());
    expect(a.id).not.toBe(b.id);
    calls.resolve(b.id, { text: "second", isError: false });
    calls.resolve(a.id, { text: "first", isError: true });
    expect(await a.promise).toEqual({ text: "first", isError: true });
    expect(await b.promise).toEqual({ text: "second", isError: false });
  });

  test("resolve() with an unknown id is a no-op", () => {
    const calls = new PendingCalls();
    expect(() =>
      calls.resolve(999, { text: "x", isError: false }),
    ).not.toThrow();
  });

  test("double resolve keeps the first result", async () => {
    const calls = new PendingCalls();
    const a = calls.create(tab());
    calls.resolve(a.id, { text: "one", isError: false });
    calls.resolve(a.id, { text: "two", isError: false });
    expect(await a.promise).toEqual({ text: "one", isError: false });
  });

  test("failFor() settles only the calls sent to that tab", async () => {
    const calls = new PendingCalls();
    const [gone, open] = [tab(), tab()];
    const a = calls.create(gone);
    const b = calls.create(open);
    calls.failFor(gone, "tab disconnected");
    calls.resolve(b.id, { text: "done", isError: false });
    expect(await a.promise).toEqual({
      text: "tab disconnected",
      isError: true,
    });
    expect(await b.promise).toEqual({ text: "done", isError: false });
  });

  test("times out with an in-band error", async () => {
    const calls = new PendingCalls(10);
    const a = calls.create(tab());
    const result = await a.promise;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("timed out");
  });
});

test("isToolImage accepts only base64 image payloads", () => {
  expect(isToolImage({ data: "abc", mimeType: "image/jpeg" })).toBe(true);
  expect(isToolImage({ data: "abc", mimeType: "text/html" })).toBe(false);
  expect(isToolImage({ data: 1, mimeType: "image/png" })).toBe(false);
  expect(isToolImage(null)).toBe(false);
});

test("a call goes to the reconnected tab and survives the old one closing", async () => {
  const [old, fresh] = [tab(2), tab()];
  const session = new CopilotSession({
    acceptWebSocket() {},
    getWebSockets: () => [old, fresh],
  });
  const reply = session.fetch(
    new Request("https://x/mcp/s", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_outline", arguments: {} },
      }),
    }),
  );
  while (!fresh.sent.length) await new Promise((r) => setTimeout(r, 0));
  expect(old.sent).toEqual([]);
  session.webSocketClose(old);
  const { id } = JSON.parse(fresh.sent[0]);
  session.webSocketMessage(fresh, JSON.stringify({ id, result: "outline" }));
  expect(JSON.stringify(await (await reply).json())).toContain("outline");
});

test("an agent connection is new to the first tab only, not to one that reconnects", async () => {
  const g = globalThis as { WebSocketPair?: unknown; Response: unknown };
  const { WebSocketPair: prevPair, Response: prevResponse } = g;
  const tabs: ReturnType<typeof tab>[] = [];
  g.WebSocketPair = class {
    0 = {};
    1 = tab();
  };
  // Only workerd can answer an upgrade with a 101.
  g.Response = class extends Response {
    constructor(body?: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { status: 200 } : init);
    }
  };
  try {
    const session = new CopilotSession({
      acceptWebSocket: (ws) => tabs.unshift(ws as ReturnType<typeof tab>),
      getWebSockets: () => tabs,
    });
    const openTab = () =>
      session.fetch(
        new Request("https://x/mcp/s/tab", {
          headers: { Upgrade: "websocket" },
        }),
      );
    const connectAgent = () =>
      session.fetch(
        new Request("https://x/mcp/s", {
          method: "POST",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { clientInfo: { name: "claude" } },
          }),
        }),
      );
    const heard = () =>
      tabs.map((t) => t.sent.map((d) => JSON.parse(d).isNew)).reverse();
    // The agent is usually there before the tab opens.
    await connectAgent();
    await openTab();
    await openTab();
    expect(heard()).toEqual([[true], [false]]);
    await connectAgent();
    await openTab();
    expect(heard()).toEqual([[true], [false, true], [false]]);
  } finally {
    Object.assign(g, { WebSocketPair: prevPair, Response: prevResponse });
  }
});
