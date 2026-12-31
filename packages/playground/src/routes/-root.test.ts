import { expect, mock, test } from "bun:test";

// The real one needs exports that another test's react-start mock leaves out.
mock.module("@clerk/tanstack-react-start", () => ({ ClerkProvider: null }));
const { Route } = await import("./__root");

test("the router's head holds no script that runs, since it re-adds them on every page change", async () => {
  const head = await Route.options.head?.({} as never);
  const scripts = head?.scripts as { type?: string }[];
  expect(scripts.filter((s) => s.type !== "application/ld+json")).toEqual([]);
});
