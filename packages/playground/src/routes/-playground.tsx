import {
  ClientOnly,
  Link,
  useLocation,
  useMatch,
  useNavigate,
} from "@tanstack/react-router";
import { ArrowDown, ArrowUpRight, Sparkles, Upload } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import howItWorksScene from "@/assets/how-it-works.css?raw";
import { BrandMark } from "@/components/brand-mark";
import { ScenePreview } from "@/components/scene-preview";
import { Button, buttonVariants } from "@/components/ui/button";
import { GITHUB_REPO } from "@/lib/docs";
import { highlightCss, highlightJson } from "@/lib/docs-highlight";
import { loadChunk } from "@/lib/stale";
import { cn } from "@/lib/utils";
import { HOME_FAQ } from "@/routes/-faq";
import { FaqSection } from "@/routes/-landing";

const FOOTER_LINKS = [
  ["/ai-lottie-generator", "AI Lottie generator"],
  ["/ai-lottie-editor", "AI Lottie editor"],
  ["/lottie-mcp", "Lottie MCP"],
  ["/svg-to-lottie", "SVG to Lottie"],
  ["/lottie-to-mp4", "Lottie to MP4 and GIF"],
  ["/lottie-ai-alternative", "Popkorn vs Lottie AI"],
] as const;

// The workspace is a canvas/worker/custom-element app end to end. Loading it
// lazily inside ClientOnly keeps HTMLElement off the server entirely.
const App = lazy(() => loadChunk(import("@/app")));

const SAMPLE_POPKORN = `:root { width: 200px; height: 200px; }
@keyframes bounce {
  0%   { transform: translateY(0px); animation-timing-function: cubic-bezier(0.33, 0, 1, 1); }
  50%  { transform: translateY(90px); animation-timing-function: cubic-bezier(0, 0, 0.67, 1); }
  100% { transform: translateY(0px); }
}
#ball {
  type: circle;
  cx: 100px; cy: 55px; r: 28px;
  fill: #6875f8;
  animation: bounce 1.2s linear infinite;
}`;

const SAMPLE_LOTTIE_SNIPPET = `{
  "v": "5.7.4", "fr": 30, "ip": 0, "op": 36, "w": 200, "h": 200,
  "layers": [{
    "ty": 4, "nm": "scene",
    "shapes": [{
      "ty": "gr", "nm": "ball",
      "it": [
        { "ty": "el", "p": { "a": 0, "k": [100, 55] }, "s": { "a": 0, "k": [56, 56] } },
        { "ty": "fl", "c": { "a": 0, "k": [0.408, 0.459, 0.973, 1] }, "o": { "a": 0, "k": 100 } },
        { "ty": "tr", "p": { "a": 1, "k": [
          { "t": 0,  "s": [0, 0],  "o": { "x": 0.33, "y": 0 }, "i": { "x": 1, "y": 1 } },
          { "t": 18, "s": [0, 90], "o": { "x": 0, "y": 0 },    "i": { "x": 0.67, "y": 1 } },
          { "t": 36, "s": [0, 0] }
        ]}}
      ]
    }]
  }]
}`;

const EDIT_BEFORE = `:root { width: 200px; height: 180px; }
@keyframes bounce {
  0%   { transform: translateY(0px) scale(1, 1); animation-timing-function: cubic-bezier(0.33, 0, 1, 1); }
  45%  { transform: translateY(82px) scale(1.12, 0.88); animation-timing-function: cubic-bezier(0, 0, 0.67, 1); }
  100% { transform: translateY(0px) scale(1, 1); }
}
#shadow {
  type: ellipse; cx: 100px; cy: 146px; rx: 28px; ry: 7px;
  fill: #000000; opacity: 0.25;
}
#ball {
  type: circle; cx: 100px; cy: 48px; r: 24px;
  fill: #64748b;
  transform-origin: 100px 48px;
  animation: bounce 1.8s linear infinite;
}`;

const EDIT_AFTER = `:root { width: 200px; height: 180px; }
@keyframes bounce {
  0%   { transform: translateY(0px) scale(1, 1); animation-timing-function: cubic-bezier(0.33, 0, 1, 1); }
  45%  { transform: translateY(82px) scale(1.18, 0.82); animation-timing-function: cubic-bezier(0, 0, 0.67, 1); }
  100% { transform: translateY(0px) scale(1, 1); }
}
#shadow {
  type: ellipse; cx: 100px; cy: 146px; rx: 28px; ry: 7px;
  fill: #000000; opacity: 0.25;
}
#ball {
  type: circle; cx: 100px; cy: 48px; r: 24px;
  fill: linear-gradient(135deg, #fde68a, #f97316);
  transform-origin: 100px 48px;
  animation: bounce 0.9s linear infinite;
}`;

const INTERACTIVE_TOGGLE = `:root { width: 280px; height: 140px; }
@machine toggle {
  initial: off;
  state off { to: on on click(#pill); }
  state on  { to: off on click(#pill); }
}
@keyframes glow {
  0%   { opacity: 0.35; transform: scale(1); }
  50%  { opacity: 0.65; transform: scale(1.06); }
  100% { opacity: 0.35; transform: scale(1); }
}
#aura {
  type: rect; x: 70px; y: 36px; width: 140px; height: 68px; rx: 34px;
  fill: #6875f8; opacity: 0; filter: blur(18px);
  transform-origin: 140px 70px;
  transition: opacity 260ms ease;
  &:state(on) { opacity: 0.45; animation: glow 2s ease-in-out infinite; }
}
#pill {
  type: group; cursor: pointer;
  > #track {
    type: rect; x: 76px; y: 40px; width: 128px; height: 60px; rx: 30px;
    fill: #272c38; stroke: #3b4254; stroke-width: 2px;
    transition: fill 220ms ease, stroke 220ms ease;
    &:state(on) { fill: #5865f2; stroke: #818cf8; }
  }
  > #knob {
    type: circle; cx: 106px; cy: 70px; r: 22px; fill: #f8fafc;
    transition: transform 260ms cubic-bezier(0.34, 1.4, 0.64, 1), fill 180ms ease;
    &:hover { fill: #ffffff; }
    &:state(on) { transform: translate(68px, 0px); }
  }
}`;

/** Shared by `/`, `/workspace`, `/examples/$key` and `/s/$id`; which scene
 *  loads comes from the route params. On `/` it opens as a landing page with
 *  the live workspace framed right below the hero. */
export function Playground() {
  const navigate = useNavigate();
  // Entering from the landing page masks `/` as `/workspace`: the URL changes
  // but the route (and so App) stays mounted. A reload lands on the real route.
  const intro = useLocation({
    select: (l) =>
      l.pathname === "/" && l.maskedLocation?.pathname !== "/workspace",
  });
  const enter = () =>
    void navigate({
      to: "/",
      // The router skips a navigation whose real URL and state are unchanged.
      state: (prev) => ({ ...prev, workspace: true }),
      mask: { to: "/workspace", unmaskOnReload: true },
    });
  const [importOpen, setImportOpen] = useState(false);
  const openImport = () => setImportOpen(true);
  const crawlable = useCrawlableScene();
  const fallback = crawlable && <SceneText {...crawlable} />;

  return (
    <div
      className={cn(
        "h-full bg-background text-foreground",
        intro ? "intro overflow-x-hidden overflow-y-auto" : "overflow-hidden",
      )}
    >
      {intro && <Hero onEnter={enter} onImport={openImport} />}
      <div
        className={cn(
          intro ? "mx-auto w-full max-w-6xl px-4 sm:px-6" : "h-full",
        )}
      >
        <div
          className={cn(
            "relative",
            intro
              ? "h-[min(72svh,640px)] overflow-hidden rounded-2xl border border-border shadow-2xl shadow-black/40"
              : "h-full",
          )}
        >
          <div className="h-full" inert={intro}>
            {crawlable && <h1 className="sr-only">{crawlable.title}</h1>}
            <ClientOnly fallback={fallback}>
              <Suspense fallback={fallback}>
                <App
                  intro={intro}
                  importOpen={importOpen}
                  onImportClose={(imported) => {
                    setImportOpen(false);
                    // Elsewhere enter() would remount the editor and drop the import.
                    if (imported && intro) enter();
                  }}
                />
              </Suspense>
            </ClientOnly>
          </div>
          {intro && (
            <button
              type="button"
              aria-label="Open workspace"
              onClick={enter}
              className="group absolute inset-0 flex cursor-pointer items-end justify-center bg-gradient-to-t from-background/75 via-transparent to-transparent pb-5"
            >
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-popover/95 px-4 py-1.5 text-xs font-medium text-foreground shadow-lg backdrop-blur-sm transition-transform group-hover:scale-105">
                Click to open the workspace
              </span>
            </button>
          )}
        </div>
      </div>
      {intro && <LandingSections onEnter={enter} onImport={openImport} />}
    </div>
  );
}

/** Title, description and source of an example or community scene, for the server-rendered page. */
function useCrawlableScene() {
  const example = useMatch({
    from: "/examples/$key",
    shouldThrow: false,
  })?.loaderData;
  const shared = useMatch({ from: "/s/$id", shouldThrow: false })?.loaderData;
  if (example)
    return {
      title: example.label,
      blurb: example.blurb,
      source: example.source,
    };
  if (shared)
    return {
      title: shared.title,
      blurb: shared.author ? `By ${shared.author}.` : "",
      source: shared.css,
    };
  return undefined;
}

/** The scene's own words and source for crawlers and no-JS readers; the delay keeps it from flashing before the editor loads. */
function SceneText({ blurb, source }: { blurb: string; source: string }) {
  return (
    <div className="h-full overflow-hidden p-4 text-muted-foreground animate-in fade-in-0 delay-2000 fill-mode-backwards">
      {blurb && <p className="mb-3 max-w-2xl text-sm">{blurb}</p>}
      <pre className="font-mono text-xs leading-relaxed">{source}</pre>
    </div>
  );
}

function Hero({
  onEnter,
  onImport,
}: {
  onEnter: () => void;
  onImport: () => void;
}) {
  return (
    <section className="flex flex-col">
      <header className="flex h-14 shrink-0 items-center gap-1 px-4 sm:px-6">
        <BrandMark />
        <nav className="ml-auto flex items-center gap-1 text-[13px]">
          <Link
            to="/docs/{-$section}"
            className="rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
          >
            Docs
          </Link>
          <Link
            to="/community"
            className="rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
          >
            Community
          </Link>
          <a
            href={GITHUB_REPO}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
          >
            GitHub
            <ArrowUpRight className="size-3.5" />
          </a>
        </nav>
      </header>

      <div className="mx-auto flex w-full max-w-5xl flex-col items-start px-4 pt-[5svh] pb-[2svh] sm:px-6">
        <h1 className="max-w-3xl text-balance text-4xl font-semibold leading-[1.06] tracking-[-0.03em] sm:text-6xl">
          Make and edit Lottie animations with your AI agent.
        </h1>
        <p className="mt-5 max-w-2xl text-pretty text-[15px] leading-relaxed text-muted-foreground sm:text-base">
          Connect Claude Code, Codex, or any MCP client to describe a new vector
          animation, or drop in an existing Lottie file and prompt changes.
          Tweak the result on the canvas and timeline, then export Lottie JSON,
          MP4, or GIF.
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <Button onClick={onEnter} className="h-10 px-4">
            Open workspace
            <ArrowDown className="size-4" />
          </Button>
          <Button
            variant="secondary"
            onClick={onImport}
            className="h-10 gap-1.5 px-4"
          >
            <Upload className="size-3.5" />
            Edit an existing Lottie
          </Button>
          <a
            href={GITHUB_REPO}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({
              variant: "ghost",
              className: "h-10 gap-1 px-3 text-muted-foreground",
            })}
          >
            Free &amp; open source (MIT)
            <ArrowUpRight className="size-3.5" />
          </a>
        </div>
      </div>
    </section>
  );
}

function LandingSections({
  onEnter,
  onImport,
}: {
  onEnter: () => void;
  onImport: () => void;
}) {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-24 px-4 py-20 sm:px-6">
      {/* 1. How it works */}
      <section className="space-y-8">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium tracking-wider text-primary uppercase">
            How it works
          </p>
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            AI writes a short readable file. Popkorn turns it into a Lottie.
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Models struggle to write or edit thousands of lines of raw Lottie
            JSON directly. They already know CSS, so Popkorn gives your agent a
            short CSS-shaped source file it can write, inspect, and change
            cleanly.
          </p>
        </div>

        {/* Live Popkorn pipeline diagram */}
        <div className="overflow-hidden rounded-xl border border-border bg-card/30 px-3 py-2">
          <ScenePreview source={howItWorksScene} aspect={880 / 176} />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          {[
            {
              step: "1",
              title: "Your AI writes Popkorn",
              body: "Connect your own agent over MCP in one command. No account, API key, or hosted prompt box required.",
            },
            {
              step: "2",
              title: "The workspace plays it live",
              body: "Popkorn renders the animation in real time and hands rendered frames back to your agent so it can spot layout and timing flaws.",
            },
            {
              step: "3",
              title: "Export what you ship",
              body: "Download standard Lottie JSON, MP4, or GIF. Eight AI-generated scenes tested against ThorVG matched within 1.5% pixel delta.",
            },
          ].map((item) => (
            <div
              key={item.step}
              className="rounded-xl border border-border bg-card/40 p-5"
            >
              <div className="flex size-6 items-center justify-center rounded-full border border-border font-mono text-xs text-muted-foreground">
                {item.step}
              </div>
              <h3 className="mt-3 text-sm font-semibold text-foreground">
                {item.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {item.body}
              </p>
            </div>
          ))}
        </div>

        {/* 12 lines of Popkorn next to the Lottie JSON it exports to */}
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl border border-border bg-card/50">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                What your AI writes (12 lines)
              </span>
              <span className="font-mono text-[11px]">371 B</span>
            </div>
            <pre
              className="hl overflow-x-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-foreground"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: Prism output of a constant
              dangerouslySetInnerHTML={{ __html: highlightCss(SAMPLE_POPKORN) }}
            />
          </div>
          <div className="overflow-hidden rounded-xl border border-border bg-card/50">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                Lottie JSON Popkorn exports
              </span>
              <span className="font-mono text-[11px]">1.2 KB</span>
            </div>
            <pre
              className="hl overflow-x-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-muted-foreground"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: Prism output of a constant
              dangerouslySetInnerHTML={{
                __html: highlightJson(SAMPLE_LOTTIE_SNIPPET),
              }}
            />
          </div>
        </div>
      </section>

      {/* 2. Equal workflow: Edit an existing Lottie */}
      <section className="space-y-8 border-t border-border pt-16">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium tracking-wider text-primary uppercase">
            Already have a Lottie?
          </p>
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Drop in a Lottie, prompt the change, export it back.
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Importing turns an opaque Lottie JSON into readable source so your
            agent can recolor a palette, change timing, or swap a shape in a few
            lines instead of breaking raw keyframe arrays. In a visual check of
            71 LottieFiles conformance files, 69 round-trip intact.
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card/40 p-5">
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background/80 px-3.5 py-2 text-xs">
            <Sparkles className="size-3.5 shrink-0 text-primary" />
            <span className="text-muted-foreground">Prompt:</span>
            <span className="font-medium text-foreground">
              "Warm up the ball to an amber gradient, double the bounce speed,
              and add more squash on impact."
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="overflow-hidden rounded-lg border border-border bg-background/60">
              <div className="border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                Before (imported Lottie)
              </div>
              <div className="p-2">
                <ScenePreview source={EDIT_BEFORE} aspect={200 / 180} />
              </div>
            </div>
            <div className="overflow-hidden rounded-lg border border-border bg-background/60">
              <div className="border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                After (exported back to Lottie)
              </div>
              <div className="p-2">
                <ScenePreview source={EDIT_AFTER} aspect={200 / 180} />
              </div>
            </div>
            <div className="flex flex-col justify-between overflow-hidden rounded-lg border border-border bg-background/60">
              <div className="border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                The 3-line edit your AI makes
              </div>
              <pre className="flex-1 overflow-x-auto p-3 font-mono text-[11px] leading-relaxed">
                <span className="block text-destructive">- fill: #64748b;</span>
                <span className="block text-emerald-400">
                  + fill: linear-gradient(135deg, #fde68a, #f97316);
                </span>
                <span className="block text-destructive">
                  - animation: bounce 1.8s linear infinite;
                </span>
                <span className="block text-emerald-400">
                  + animation: bounce 0.9s linear infinite;
                </span>
                <span className="block text-destructive">
                  - scale(1.12, 0.88)
                </span>
                <span className="block text-emerald-400">
                  + scale(1.18, 0.82)
                </span>
              </pre>
              <div className="border-t border-border px-3 py-2">
                <button
                  type="button"
                  onClick={onImport}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Import a Lottie to edit →
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Edit mode: tweak what the agent made */}
      <section className="space-y-8 border-t border-border pt-16">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium tracking-wider text-primary uppercase">
            Edit by hand
          </p>
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Tweak what your agent made, right on the canvas.
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Switch the workspace from Prompt to Edit to finish the details
            yourself. Every change rewrites the same short source file your
            agent works on, so you can go back to prompting at any point, and
            undo covers both.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          {[
            {
              title: "Select and drag",
              body: "Click an element to move, resize, or rotate it. Draw rectangles, ellipses, paths, and text from the tool dock.",
            },
            {
              title: "Inspect and adjust",
              body: "Pick colours from the scene's own palette, type or scrub any number, and shape easing with a curve editor.",
            },
            {
              title: "Keyframes on the timeline",
              body: "Drag keyframes to retime them, edit their values and easing, or turn on auto-key so your changes become keyframes at the playhead.",
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-border bg-card/40 p-5"
            >
              <h3 className="text-sm font-semibold text-foreground">
                {item.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {item.body}
              </p>
            </div>
          ))}
        </div>

        <Link
          to="/docs/{-$section}"
          params={{ section: "edit-mode" }}
          className="inline-block text-xs font-medium text-primary hover:underline"
        >
          Edit mode guide →
        </Link>
      </section>

      {/* 4. Low gentle nudge: Beyond Lottie */}
      <section className="space-y-6 border-t border-border pt-16">
        <div className="grid items-center gap-8 md:grid-cols-5">
          <div className="space-y-3 md:col-span-3">
            <p className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
              Beyond Lottie
            </p>
            <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
              Need hover states or state machines? Ship the Popkorn player.
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Lottie exports cover timeline animations cleanly. When you want
              pointer reactivity, click states, or multi-state machines without
              handing off to a separate tool, you can embed the scene directly
              with{" "}
              <code className="font-mono text-foreground">@popkorn/player</code>{" "}
              (zero dependencies, 69 KB gzipped, web and React Native).
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Converted Lottie files are 51% smaller raw and 36% smaller gzipped
              at the median on the LottieFiles corpus (42% smaller raw on
              complex real-world files, where gzipped sizes are close).
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
              <Link
                to="/docs/{-$section}"
                params={{ section: "exporting-to-lottie" }}
                className="font-medium text-primary hover:underline"
              >
                Lottie vs Popkorn player
              </Link>
              <span className="text-border">·</span>
              <Link
                to="/docs/{-$section}"
                params={{ section: "player-api" }}
                className="text-muted-foreground hover:text-foreground hover:underline"
              >
                Player API
              </Link>
              <span className="text-border">·</span>
              <Link
                to="/lottie-mcp"
                className="text-muted-foreground hover:text-foreground hover:underline"
              >
                MCP server docs
              </Link>
            </div>
          </div>
          <div className="overflow-hidden rounded-xl border border-border bg-card/50 md:col-span-2">
            <div className="border-b border-border px-3.5 py-2 text-[11px] text-muted-foreground">
              Click the switch (live Popkorn{" "}
              <code className="font-mono">@machine</code>)
            </div>
            <div className="p-3">
              <ScenePreview source={INTERACTIVE_TOGGLE} aspect={2} />
            </div>
          </div>
        </div>
      </section>

      <div className="max-w-2xl border-t border-border pt-16">
        <FaqSection faq={HOME_FAQ} />
      </div>

      {/* Footer CTA */}
      <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-10 text-xs text-muted-foreground">
        <div className="space-y-2">
          <div>Popkorn is free and open source under the MIT license.</div>
          <nav className="flex flex-wrap gap-x-3 gap-y-1">
            {FOOTER_LINKS.map(([to, label]) => (
              <Link key={to} to={to} className="hover:text-foreground">
                {label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-3">
          <Button onClick={onEnter} size="sm">
            Open workspace
          </Button>
          <a
            href={GITHUB_REPO}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground"
          >
            GitHub
            <ArrowUpRight className="size-3.5" />
          </a>
        </div>
      </footer>
    </div>
  );
}
