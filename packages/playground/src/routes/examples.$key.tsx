import { createFileRoute, notFound } from "@tanstack/react-router";
import { findExample, loadExampleSource } from "@/examples";
import { clip, sceneBlurb } from "@/lib/scene-blurb";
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
    const source = (await loadExampleSource(ex.key)) ?? "";
    return { label: ex.label, source, blurb: sceneBlurb(source) };
  },
  head: ({ loaderData, params }) => {
    if (!loaderData) return {};
    const title = `${loaderData.label} | Popkorn`;
    const description = loaderData.blurb
      ? clip(`${loaderData.blurb} Remix it with AI or export to Lottie.`)
      : `${loaderData.label}, a vector animation in the Popkorn workspace. Remix it with your AI agent, tweak on the timeline, or export it as Lottie, MP4 or GIF.`;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: `${SITE}/examples/${params.key}` },
      ],
      links: [{ rel: "canonical", href: `${SITE}/examples/${params.key}` }],
      scripts: [
        {
          type: "application/ld+json",
          children: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "CreativeWork",
            name: loaderData.label,
            description: loaderData.blurb || description,
            url: `${SITE}/examples/${params.key}`,
            encodingFormat: "text/css",
            isAccessibleForFree: true,
            license: "https://opensource.org/licenses/MIT",
          }),
        },
      ],
    };
  },
  component: Playground,
});
