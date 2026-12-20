import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { BrandMark } from "@/components/brand-mark";
import { buttonVariants } from "@/components/ui/button";
import { SITE } from "@/routes/__root";

export type Faq = { q: string; a: string }[];

/** FAQPage structured data; answers must match the visible FAQ text. */
export function faqJsonLd(faq: Faq) {
  return {
    type: "application/ld+json",
    children: JSON.stringify({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faq.map(({ q, a }) => ({
        "@type": "Question",
        name: q,
        acceptedAnswer: { "@type": "Answer", text: a },
      })),
    }),
  };
}

/** Title/description/canonical (and FAQ structured data) for a keyword landing page. */
export function landingHead(
  path: string,
  title: string,
  description: string,
  faq?: Faq,
) {
  return {
    scripts: faq ? [faqJsonLd(faq)] : [],
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: `${SITE}${path}` },
    ],
    links: [{ rel: "canonical", href: `${SITE}${path}` }],
  };
}

/** Visible questions and answers, the same list `faqJsonLd` publishes. */
export function FaqSection({ faq }: { faq: Faq }) {
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold text-foreground">
        Frequently asked questions
      </h2>
      {faq.map(({ q, a }) => (
        <div key={q}>
          <h3 className="text-sm font-semibold text-foreground">{q}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{a}</p>
        </div>
      ))}
    </section>
  );
}

/** sessionStorage handoff: the drop zone writes the Lottie JSON, the workspace imports it on load. */
export const PENDING_LOTTIE_KEY = "popkorn:pending-lottie";

/** Drop or pick a Lottie .json file and open it in the workspace. */
export function LottieDropZone() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  async function open(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      sessionStorage.setItem(
        PENDING_LOTTIE_KEY,
        JSON.stringify({ name: file.name, text }),
      );
      void navigate({ to: "/workspace" });
    } catch (e: unknown) {
      setError(
        `Couldn't open that file: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  return (
    <>
      <label
        className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-border p-10 text-sm text-muted-foreground hover:bg-muted/30"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void open(e.dataTransfer.files[0]);
        }}
      >
        <span>Drop a Lottie .json file here, or click to choose one</span>
        <input
          type="file"
          accept=".json,application/json"
          className="sr-only"
          onChange={(e) => void open(e.target.files?.[0])}
        />
      </label>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </>
  );
}

/** Shared shell: header, h1 + lede, page body, FAQ, and the "why the CSS file" pitch. */
export function Landing({
  heading,
  lede,
  children,
  faq,
}: {
  heading: string;
  lede: ReactNode;
  children: ReactNode;
  faq?: Faq;
}) {
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <BrandMark />
        <Link
          to="/workspace"
          className={buttonVariants({ size: "sm", className: "ml-auto" })}
        >
          Open workspace
        </Link>
      </header>
      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
          <h1 className="text-3xl font-semibold tracking-tight">{heading}</h1>
          <p className="mt-3 text-muted-foreground">{lede}</p>
          <div className="mt-8">{children}</div>
          {faq && (
            <div className="mt-12 border-t border-border pt-8">
              <FaqSection faq={faq} />
            </div>
          )}
          <section className="mt-12 border-t border-border pt-8">
            <h2 className="text-xl font-semibold">
              Your AI writes a short readable file. Popkorn turns it into a
              Lottie.
            </h2>
            <p className="mt-3 text-sm text-muted-foreground">
              Popkorn is free and open source (MIT). Under the hood, every
              animation is stored as a short CSS-shaped file with{" "}
              <code>@keyframes</code>, <code>transform</code> and{" "}
              <code>offset-path</code>, so your AI agent can write or edit it
              reliably without breaking raw Lottie JSON. Export Lottie, MP4, or
              GIF when you ship, or embed the Popkorn player directly if you
              want hover states and state machines.
            </p>
            <p className="mt-3 text-sm">
              <Link
                to="/docs/{-$section}"
                params={{ section: "introduction" }}
                className="underline"
              >
                Introduction
              </Link>
              {" · "}
              <Link
                to="/docs/{-$section}"
                params={{ section: "exporting-to-lottie" }}
                className="underline"
              >
                Exporting to Lottie
              </Link>
              {" · "}
              <Link to="/lottie-mcp" className="underline">
                Lottie MCP
              </Link>
              {" · "}
              <Link to="/lottie-to-mp4" className="underline">
                Lottie to MP4 and GIF
              </Link>
              {" · "}
              <Link to="/lottie-ai-alternative" className="underline">
                Popkorn vs Lottie AI
              </Link>
              {" · "}
              <Link to="/community" className="underline">
                Community
              </Link>
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
