import { createFileRoute } from "@tanstack/react-router";
import { DEFAULT_EXAMPLE_KEY, loadExampleSource } from "@/examples";
import { SITE } from "@/routes/__root";
import { Playground } from "@/routes/-playground";

/** The workspace on its own URL, without the landing page around it. */
export const Route = createFileRoute("/workspace")({
  loader: async () => ({
    key: DEFAULT_EXAMPLE_KEY,
    source: (await loadExampleSource(DEFAULT_EXAMPLE_KEY)) ?? "",
  }),
  head: () => ({
    meta: [{ title: "Workspace | Popkorn" }],
    links: [{ rel: "canonical", href: `${SITE}/workspace` }],
  }),
  component: Playground,
});
