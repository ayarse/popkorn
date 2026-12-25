import { Database } from "bun:sqlite";
import { beforeEach, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The server functions against a real SQLite built from the migrations.
let sqlite: Database;
let userId: string | null = "ann";
type Args = (string | number | null)[];
const prepare = (sql: string) => {
  const bound = (args: Args) => ({
    first: async () => sqlite.query(sql).get(...args),
    all: async () => ({ results: sqlite.query(sql).all(...args) }),
    run: async () => ({
      meta: { changes: sqlite.query(sql).run(...args).changes },
    }),
  });
  return { ...bound([]), bind: (...args: Args) => bound(args) };
};
mock.module("cloudflare:workers", () => ({ env: { DB: { prepare } } }));
mock.module("@clerk/tanstack-react-start/server", () => ({
  auth: async () => ({ userId }),
  clerkClient: () => ({
    users: { getUser: async () => ({ username: userId }) },
  }),
}));
mock.module("@tanstack/react-start/server", () => ({
  getRequestIP: () => "127.0.0.1",
}));
mock.module("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: unknown) => d;
    const fn = {
      validator: (v: typeof validate) => {
        validate = v;
        return fn;
      },
      handler:
        (h: (c: { data: unknown }) => unknown) =>
        async (c?: { data: unknown }) =>
          h({ data: validate(c?.data) }),
    };
    return fn;
  },
}));
mock.module("@/examples", () => ({ loadExamples: async () => [] }));
const {
  deleteScene,
  getScene,
  listScenes,
  reportScene,
  submitScene,
  updateScene,
} = await import("./scenes");

const migrations = join(import.meta.dir, "../../migrations");
beforeEach(() => {
  userId = "ann";
  sqlite = new Database(":memory:");
  for (const f of readdirSync(migrations).sort())
    sqlite.exec(readFileSync(join(migrations, f), "utf8"));
});

/** Scenes different enough to pass the near-duplicate check. */
const scene = (n: number) =>
  `:root { width: 400px; height: 200px; } ${Array.from({ length: 5 }, (_, i) => `#s${n}x${i} { type: rect; x: ${n * 7919 + i}px; width: ${n * 31 + 3}px; }`).join(" ")}`;
const submit = (n: number) =>
  submitScene({ data: { title: `Scene ${n}`, css: scene(n) } });
const count = (table: string) =>
  sqlite.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()
    ?.n;

test("publish and update both refuse outside pictures and unplayable scenes", async () => {
  const { id } = await submit(1);
  for (const css of [
    '#a { type: image; content: url("https://evil.example/x.png"); }',
    "#a { use: missing; }",
  ]) {
    await expect(submitScene({ data: { title: "x", css } })).rejects.toThrow();
    await expect(
      updateScene({ data: { id, css, tags: "" } }),
    ).rejects.toThrow();
  }
  expect(count("scenes")).toBe(1);
  expect((await listScenes())[0].aspect).toBe(2);
});

test("reports need a real scene and count once per person", async () => {
  await expect(reportScene({ data: "nope" })).rejects.toThrow("doesn't exist");
  expect(count("scene_reports")).toBe(0);

  const { id } = await submit(1);
  await reportScene({ data: id });
  await reportScene({ data: id });
  expect(count("scene_reports")).toBe(1);
  for (userId of ["bob", "cat"]) await reportScene({ data: id });
  expect(await getScene({ data: id })).toBeNull();
});

test("deleting scenes doesn't refund the hourly limit", async () => {
  for (let i = 1; i <= 10; i++) {
    const { id } = await submit(i);
    await deleteScene({ data: id });
    expect(await getScene({ data: id })).toBeNull();
    await expect(
      updateScene({ data: { id, css: scene(i), tags: "" } }),
    ).rejects.toThrow("isn't yours");
  }
  await expect(submit(11)).rejects.toThrow("Too many submissions");
  expect(sqlite.query("SELECT DISTINCT css, title FROM scenes").all()).toEqual([
    { css: "", title: "" },
  ]);

  sqlite.exec("UPDATE scenes SET created_at = created_at - 3600001");
  const { id } = await submit(1);
  await deleteScene({ data: id });
  expect(count("scenes")).toBe(1);
});

test("only the author can delete, and an old scene goes at once", async () => {
  const { id } = await submit(1);
  userId = "bob";
  await expect(deleteScene({ data: id })).rejects.toThrow("isn't yours");
  userId = "ann";
  sqlite.exec("UPDATE scenes SET created_at = 0");
  await deleteScene({ data: id });
  expect(count("scenes")).toBe(0);
});

test("scenes sent all at once still stop at the hourly limit", async () => {
  const sent = await Promise.allSettled(
    Array.from({ length: 30 }, (_, i) => submit(i + 1)),
  );
  expect(sent.filter((r) => r.status === "fulfilled")).toHaveLength(10);
  expect(String(sent.find((r) => r.status === "rejected")?.reason)).toContain(
    "Too many submissions",
  );
  expect(count("scenes")).toBe(10);
});

test("saving a copy of another scene says so in plain words", async () => {
  await submit(1);
  const { id } = await submit(2);
  await expect(
    updateScene({ data: { id, css: scene(1), tags: "" } }),
  ).rejects.toThrow("already been published");
});
