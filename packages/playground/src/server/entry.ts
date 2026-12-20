import startHandler from "@tanstack/react-start/server-entry";
import { exampleIndex } from "@/examples";
import { DOCS, findDoc } from "@/lib/docs";
import { docSource } from "@/lib/docs-render";

const SITE = "https://usepopkorn.dev";

const PAGES = [
  "/",
  "/ai-lottie-generator",
  "/ai-lottie-editor",
  "/lottie-mcp",
  "/svg-to-lottie",
  "/lottie-to-mp4",
  "/lottie-ai-alternative",
  "/community",
  ...DOCS.map((d) => `/docs/${d.key}`),
  ...exampleIndex.map((e) => `/examples/${e.key}`),
];

// Community scenes come from D1 per request; the static pages are fixed at build.
async function sitemap(env: Env): Promise<string> {
  // A D1 hiccup still serves the static pages rather than a 500.
  const { results } = await env.DB.prepare(
    "SELECT id FROM scenes WHERE hidden = 0 ORDER BY created_at DESC LIMIT 5000",
  )
    .all<{ id: string }>()
    .catch(() => ({ results: [] as { id: string }[] }));
  const urls = [...PAGES, ...results.map((r) => `/s/${r.id}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((p) => `<url><loc>${SITE}${p}</loc></url>`).join("\n")}
</urlset>`;
}

const DOC_MD = /^\/docs\/([a-z0-9-]+)\.md$/;

const ROBOTS = `User-agent: *\nDisallow: /mcp/\nDisallow: /pk/\nSitemap: ${SITE}/sitemap.xml\n`;

const LLMS_TXT = `# Popkorn

> Free, open-source (MIT) browser workspace for making and editing vector animations with AI, exporting to Lottie JSON, MP4, GIF, or the zero-dependency Popkorn player.

Popkorn puts a short, readable CSS-shaped intermediate language between your AI agent and Lottie JSON. Connect your own MCP client (Claude Code, Codex, Antigravity, or any streamable-HTTP MCP client) to your open workspace tab at ${SITE}: no account or API key required.

## Core workflows

- Generate: connect an MCP agent in the Copilot panel, describe a vector animation, inspect rendered frames live, tweak on the canvas and timeline, and export Lottie (.json), MP4, or GIF.
- Edit an existing Lottie: import a Lottie JSON or SVG in the browser (nothing is uploaded), prompt targeted changes in readable source, check live Lottie export warnings, and export back to Lottie.
- Embed natively (optional): when a scene uses :hover, transition, input() bindings, or @machine state machines, embed it directly with @popkorn/player (web) or @popkorn/react-native (Skia).

## Key pages

- Workspace: ${SITE}/workspace
- AI Lottie generator: ${SITE}/ai-lottie-generator
- AI Lottie editor: ${SITE}/ai-lottie-editor
- Lottie MCP guide: ${SITE}/lottie-mcp
- SVG to Lottie converter: ${SITE}/svg-to-lottie
- Lottie to MP4 and GIF converter: ${SITE}/lottie-to-mp4
- Popkorn vs Lottie AI: ${SITE}/lottie-ai-alternative
- Community gallery: ${SITE}/community

## Documentation

${DOCS.map((d) => `- ${d.label}: ${SITE}/docs/${d.key}.md - ${d.description}`).join("\n")}

## Source

- GitHub (MIT): https://github.com/ayarse/popkorn
`;

export { CopilotSession } from "./copilot-session";

import { originAllowed } from "./mcp";

// /mcp/<uuid> (agent, http) and /mcp/<uuid>/tab (playground tab, WebSocket).
const MCP_ROUTE = /^\/mcp\/([0-9a-fA-F-]{36})(\/tab)?$/;

// Umami served first-party: blocklists kill cloud.umami.is/gateway.umami.is by
// domain, so /pk/s.js is the tracker and /pk/api/send its collect endpoint
// (data-host-url="/pk" in __root.tsx makes the script post back here).
async function proxyUmami(request: Request, path: string): Promise<Response> {
  if (path === "/pk/s.js") {
    return fetch("https://cloud.umami.is/script.js", {
      cf: { cacheEverything: true, cacheTtl: 3600 },
    } as RequestInit);
  }
  const headers = new Headers(request.headers);
  headers.delete("cookie"); // never hand Clerk's session to a third party
  headers.set("x-forwarded-for", request.headers.get("cf-connecting-ip") ?? "");
  return fetch("https://gateway.umami.is/api/send", {
    method: request.method,
    headers,
    body: await request.text(),
  });
}

type Env = Record<string, unknown> & {
  DB: {
    prepare(sql: string): { all<T>(): Promise<{ results: T[] }> };
  };
  COPILOT_SESSION: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
};

export default {
  fetch(request: Request, env: Env, ctx: unknown): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/sitemap.xml") {
      return sitemap(env).then(
        (xml) =>
          new Response(xml, { headers: { "content-type": "application/xml" } }),
      );
    }
    const doc = pathname.match(DOC_MD);
    if (doc && DOCS.some((d) => d.key === doc[1])) {
      return Promise.resolve(
        new Response(docSource(findDoc(doc[1]).file), {
          headers: { "content-type": "text/markdown; charset=utf-8" },
        }),
      );
    }
    if (pathname === "/robots.txt") {
      return Promise.resolve(new Response(ROBOTS));
    }
    if (pathname === "/llms.txt") {
      return Promise.resolve(
        new Response(LLMS_TXT, {
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      );
    }
    if (pathname === "/pk/s.js" || pathname === "/pk/api/send") {
      return proxyUmami(request, pathname);
    }
    const match = pathname.match(MCP_ROUTE);
    if (match) {
      if (!originAllowed(request)) {
        return Promise.resolve(new Response("Forbidden", { status: 403 }));
      }
      const ns = env.COPILOT_SESSION;
      return ns.get(ns.idFromName(match[1])).fetch(request);
    }
    return (
      startHandler as { fetch(...args: unknown[]): Promise<Response> }
    ).fetch(request, env, ctx);
  },
};
