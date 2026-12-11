import { createFileRoute, notFound } from "@tanstack/react-router";
import { findExample, loadExampleSource } from "@/examples";
import { SITE } from "@/routes/__root";
import { Playground } from "@/routes/-playground";

/**
 * An example, deep-linked. The editor itself is client-only, so all the server
 * renders here is the per-example head — which is the point: one crawlable URL
 * per scene instead of a `#key` fragment nothing indexes.
 */
export const Route = createFileRoute("/examples/$key")({
  // The source rides along so the editor's first render has the real scene.
  loader: async ({ params }) => {
    const ex = findExample(params.key);
    if (!ex) throw notFound();
    return { label: ex.label, source: (await loadExampleSource(ex.key)) ?? "" };
  },
  head: ({ loaderData, params }) => {
    if (!loaderData) return {};
    const title = `${loaderData.label} | Popkorn`;
    const description = `${loaderData.label}, a vector animation in the Popkorn workspace. Remix it with your AI agent, tweak on the timeline, or export it as Lottie, MP4 or GIF.`;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: `${SITE}/examples/${params.key}` },
      ],
      links: [{ rel: "canonical", href: `${SITE}/examples/${params.key}` }],
    };
  },
  component: Playground,
});
