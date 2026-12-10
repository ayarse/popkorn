#!/usr/bin/env bun
// `bun tools/harness/serve.ts [port]`: repo root as static files, bundles built per request.
import { statSync } from "node:fs";
import { resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

// Bundle URL -> entry point; built in memory so a stale bundle is never served.
const BUNDLES: Record<string, string> = {
  "/tools/harness/dist/popkorn.js": "packages/popkorn-player/src/index.ts",
  "/tools/harness/dist/converter.js":
    "packages/popkorn-converters/src/lottie2popkorn.ts",
};

const headers = { "cache-control": "no-store" };
const text = (body: string, status: number) =>
  new Response(body, { status, headers });

/** Absolute path for a URL pathname, or null when it is malformed or leaves the root. */
export function resolveInRoot(pathname: string, root = ROOT): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const abs = resolve(root, `.${sep}${decoded}`);
  return abs === root || abs.startsWith(root + sep) ? abs : null;
}

export async function bundle(entry: string): Promise<Response> {
  try {
    const out = await Bun.build({
      entrypoints: [resolve(ROOT, entry)],
      format: "esm",
      target: "browser",
    });
    if (!out.success) return text(Bun.inspect(out.logs), 500);
    return new Response(await out.outputs[0].text(), {
      headers: { ...headers, "content-type": "text/javascript" },
    });
  } catch (err) {
    // Bun.build throws an AggregateError whose message omits the per-file errors.
    return text(`build of ${entry} failed:\n${Bun.inspect(err)}`, 500);
  }
}

const isFile = (p: string) => statSync(p, { throwIfNoEntry: false })?.isFile();

if (import.meta.main) {
  const port = Number(process.argv[2] || process.env.PORT || 4317);
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const entry = BUNDLES[pathname];
      if (entry) return bundle(entry);
      const abs = resolveInRoot(pathname);
      if (!abs) return text("bad path", 400);
      // Extensionless /tools/harness/harness resolves too, as it does under `bun x serve`.
      const file = [abs, `${abs}.html`].find(isFile);
      if (!file) return text("not found", 404);
      return new Response(Bun.file(file), { headers });
    },
  });
  const base = `http://127.0.0.1:${port}/tools/harness/harness.html`;
  console.log(`harness: ${base}?json=../../examples/lottie/Shapes.json`);
}
