import { afterEach, beforeEach, expect, test } from "bun:test";
import { DraftSaver, type SceneDraft } from "@/lib/scene-draft";

/** A `Storage` that holds at most `room` characters. */
function fakeStorage(room = Number.POSITIVE_INFINITY) {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => {
      let used = v.length;
      for (const [k2, v2] of map) if (k2 !== k) used += v2.length;
      if (used > room) throw new Error("QuotaExceededError");
      map.set(k, v);
    },
  };
}

const g = globalThis as Record<string, unknown>;
const real = { s: g.sessionStorage, l: g.localStorage };
const use = (s: unknown, l: unknown) => {
  for (const [name, value] of [
    ["sessionStorage", s],
    ["localStorage", l],
  ] as const)
    Object.defineProperty(g, name, {
      value,
      configurable: true,
      writable: true,
    });
};
let local: ReturnType<typeof fakeStorage>;
let session: ReturnType<typeof fakeStorage>;
beforeEach(() => {
  local = fakeStorage();
  session = fakeStorage();
  use(session, local);
});
afterEach(() => use(real.s, real.l));

const draft = (css: string, own = true): SceneDraft => ({
  css,
  own,
  importedFrom: null,
});
const save = (saver: DraftSaver, slot: string, d: SceneDraft | null) => {
  saver.schedule(slot, d);
  saver.flush();
};

test("a draft comes back for its own scene only", () => {
  save(new DraftSaver(), "community:a", draft("#a {}"));
  const next = new DraftSaver();
  expect(next.read("community:a")).toEqual(draft("#a {}"));
  expect(next.read("community:b")).toBeNull();
});

test("a closed tab's draft comes back from localStorage", () => {
  save(new DraftSaver(), "workspace", draft("#a {}", false));
  use(fakeStorage(), local);
  expect(new DraftSaver().read("workspace")).toEqual(draft("#a {}", false));
});

test("changing scene saves the waiting edit under the scene it was made in", () => {
  const saver = new DraftSaver();
  saver.schedule("example:a", draft("#a {}"));
  saver.schedule("example:b", null);
  expect(saver.read("example:a")).toEqual(draft("#a {}"));
  saver.flush();
  expect(saver.read("example:b")).toBeNull();
});

test("two tabs on one scene each keep their own work", () => {
  const other = fakeStorage();
  const a = new DraftSaver();
  const b = new DraftSaver();
  save(a, "workspace", draft("tab a"));
  use(other, local);
  save(b, "workspace", draft("tab b"));
  use(session, local);
  expect(new DraftSaver().read("workspace")?.css).toBe("tab a");
  // Tab a going back to the original doesn't remove tab b's draft.
  save(a, "workspace", null);
  expect(session.map.size).toBe(0);
  use(other, local);
  expect(new DraftSaver().read("workspace")?.css).toBe("tab b");
});

test("a released draft survives the untouched scene shown in its place", () => {
  save(new DraftSaver(), "workspace", draft("#a {}"));
  const saver = new DraftSaver();
  saver.read("workspace");
  saver.release("workspace");
  save(saver, "workspace", null);
  expect(saver.read("workspace")).toEqual(draft("#a {}"));
});

test("out of room: older scenes make way, and a draft that fits nowhere drops none", () => {
  local = fakeStorage(200);
  use(fakeStorage(0), local);
  const saver = new DraftSaver();
  save(saver, "example:a", draft("a".repeat(80)));
  save(saver, "example:b", draft("b".repeat(80)));
  expect(saver.read("example:a")).toBeNull();
  save(saver, "example:c", draft("c".repeat(500)));
  expect(saver.read("example:c")).toBeNull();
  expect(saver.read("example:b")?.css).toBe("b".repeat(80));
});

test("no storage, or an unreadable entry, is silent", () => {
  local.map.set("popkorn:draft:workspace", "12 {nope");
  expect(new DraftSaver().read("workspace")).toBeNull();
  for (const name of ["sessionStorage", "localStorage"])
    Object.defineProperty(g, name, {
      configurable: true,
      get: () => {
        throw new Error("SecurityError");
      },
    });
  const saver = new DraftSaver();
  save(saver, "workspace", draft("#a {}"));
  expect(saver.read("workspace")).toBeNull();
});
