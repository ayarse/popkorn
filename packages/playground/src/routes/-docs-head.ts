import { findDoc } from "@/lib/docs";
import { SITE } from "@/routes/__root";

/** Per-section title/description/canonical for the docs route. */
export function docsHead(section: string | undefined) {
  const doc = findDoc(section);
  const title = `${doc.label} | Popkorn docs`;
  const { description } = doc;
  const url = `${SITE}/docs/${doc.key}`;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
    ],
    links: [
      { rel: "canonical", href: url },
      { rel: "alternate", type: "text/markdown", href: `${url}.md` },
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            {
              "@type": "ListItem",
              position: 1,
              name: "Popkorn",
              item: `${SITE}/`,
            },
            {
              "@type": "ListItem",
              position: 2,
              name: "Docs",
              item: `${SITE}/docs/introduction`,
            },
            { "@type": "ListItem", position: 3, name: doc.label, item: url },
          ],
        }),
      },
    ],
  };
}
