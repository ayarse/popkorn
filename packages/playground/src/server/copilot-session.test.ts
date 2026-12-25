import { describe, expect, test } from "bun:test";
import {
  CopilotSession,
  isToolImage,
  localToolResult,
  PendingCalls,
} from "./copilot-session";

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
    const a = calls.create();
    const b = calls.create();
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
    const a = calls.create();
    calls.resolve(a.id, { text: "one", isError: false });
    calls.resolve(a.id, { text: "two", isError: false });
    expect(await a.promise).toEqual({ text: "one", isError: false });
  });

  test("failAll() settles everything pending as a tool error", async () => {
    const calls = new PendingCalls();
    const a = calls.create();
    const b = calls.create();
    calls.failAll("tab disconnected");
    expect(await a.promise).toEqual({
      text: "tab disconnected",
      isError: true,
    });
    expect(await b.promise).toEqual({
      text: "tab disconnected",
      isError: true,
    });
  });

  test("times out with an in-band error", async () => {
    const calls = new PendingCalls(10);
    const a = calls.create();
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

test("a replaced tab closing late leaves the new tab's calls alone", async () => {
  const socket = (readyState: number) => {
    const sent: string[] = [];
    return { readyState, sent, send: (d: string) => sent.push(d), close() {} };
  };
  const old = socket(2);
  const tab = socket(1);
  const session = new CopilotSession({
    acceptWebSocket() {},
    getWebSockets: () => [old, tab],
  });
  const res = session.fetch(
    new Request("https://x/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_outline", arguments: {} },
      }),
    }),
  );
  while (!tab.sent.length) await Bun.sleep(1);
  expect(old.sent).toEqual([]);
  session.webSocketClose();
  const { id } = JSON.parse(tab.sent[0]);
  session.webSocketMessage(tab, JSON.stringify({ id, result: "outline" }));
  expect(JSON.stringify(await (await res).json())).toContain("outline");
});
