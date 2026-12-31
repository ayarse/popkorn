/// <reference types="vite/client" />
import { ClerkProvider } from "@clerk/tanstack-react-start";
import { dark } from "@clerk/themes";
import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import favicon from "@/assets/popkorn-icon.svg?url";
import { Toaster } from "@/components/ui/sonner";
import appCss from "@/globals.css?url";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";

export const SITE = "https://usepopkorn.dev";

const DESCRIPTION =
  "A free, open-source workspace for making and editing Lottie animations with your AI agent. Connect Claude Code, Codex, or any MCP client, tweak on the canvas and timeline, and export Lottie, MP4 or GIF.";

const JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Popkorn",
  url: SITE,
  image: `${SITE}/og.png`,
  sameAs: ["https://github.com/ayarse/popkorn"],
  description: DESCRIPTION,
  applicationCategory: "DesignApplication",
  operatingSystem: "Web, iOS, Android",
  isAccessibleForFree: true,
  license: "https://opensource.org/licenses/MIT",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  keywords:
    "AI Lottie generator, AI Lottie editor, Lottie MCP, edit Lottie with AI, SVG to Lottie, open source vector animation",
});

// Clerk's colour engine derives whole scales from these, so they're hex rather
// than `var(--card)` — it can't read a custom property, and oklch() isn't in the
// formats it parses. Keep in step with the `.dark` block in `globals.css`.
const CLERK_APPEARANCE = {
  theme: dark,
  variables: {
    colorPrimary: "#6875f8",
    colorBackground: "#0d111a",
    colorForeground: "#f8fafe",
    colorMutedForeground: "#8a8f9b",
    colorInput: "#161b24",
    colorInputForeground: "#f8fafe",
    colorBorder: "#23262e",
    // Dark themes want a light neutral: it's the base for borders and hovers.
    colorNeutral: "#f8fafe",
    colorDanger: "#ff6166",
    colorRing: "#6875f8",
    colorModalBackdrop: "rgba(6, 10, 19, 0.8)",
    fontFamily: '"Inter", "Inter var", system-ui, sans-serif',
    borderRadius: "0.625rem",
  },
};

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1.0" },
      {
        title: "Popkorn: Free, Open-Source AI Workspace for Lottie Animations",
      },
      {
        name: "description",
        content: DESCRIPTION,
      },
      {
        property: "og:title",
        content:
          "Popkorn: Free, open-source AI workspace for Lottie animations",
      },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { property: "og:url", content: `${SITE}/` },
      { property: "og:image", content: `${SITE}/og.png` },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:site_name", content: "Popkorn" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: favicon },
    ],
    scripts: [{ type: "application/ld+json", children: JSON_LD }],
  }),
  shellComponent: RootDocument,
});

const GTAG_INIT =
  "window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-WMECFVPC03');";

/** Plain tags: the router re-runs its own head scripts on every page change, and each run is another tracker. */
function Analytics() {
  // NOTE: dev builds ship no analytics at all, so localhost never counts.
  if (import.meta.env.DEV) return null;
  return (
    <>
      <script
        async
        src="https://www.googletagmanager.com/gtag/js?id=G-WMECFVPC03"
      />
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant */}
      <script dangerouslySetInnerHTML={{ __html: GTAG_INIT }} />
      {/* Proxied through the worker (server/entry.ts), past adblockers. */}
      <script
        defer
        src="/pk/s.js"
        data-website-id="29f483fa-c21e-43ae-9478-0e4ef8d23d72"
        data-host-url="/pk"
        data-exclude-hash="true"
      />
    </>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <ClerkProvider appearance={CLERK_APPEARANCE}>
      <html lang="en" className="dark">
        <head>
          <HeadContent />
          <Analytics />
        </head>
        <body>
          {children}
          <Toaster />
          <Scripts />
        </body>
      </html>
    </ClerkProvider>
  );
}
