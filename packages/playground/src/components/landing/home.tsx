import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Upload } from "lucide-react";
import type { ComponentProps } from "react";
import { CLIENTS } from "@/components/agent/connect-agent";
import { BrandMark } from "@/components/brand-mark";
import {
  EYE_KEY,
  EYE_LINES,
  EYE_PROMPT,
  EYE_SWAPS,
  editEye,
  SOLAR_LINES,
  SOLAR_LOTTIE_SIZE,
  SOLAR_SOURCE_SIZE,
  SUN_LOTTIE,
  SUN_SOURCE,
} from "@/components/landing/demo-steps";
import { MADE_LARGE, MADE_SMALL } from "@/components/landing/made";
import { MadeScene } from "@/components/landing/made-scene";
import { PromptDemo, SwapDiff } from "@/components/landing/prompt-demo";
import { ScenePreview } from "@/components/scene-preview";
import { Button } from "@/components/ui/button";
import { GITHUB_REPO } from "@/lib/docs";
import { highlightCss, highlightJson } from "@/lib/docs-highlight";
import { GUIDES } from "@/lib/guides";
import { cn } from "@/lib/utils";
import { SITE } from "@/routes/__root";
import { HOME_FAQ } from "@/routes/-faq";
import { LottieDropZone } from "@/routes/-landing";

/** The page's one column; every section and the workspace window sit on its edges. */
export const PAGE = "mx-auto w-full max-w-7xl px-5 sm:px-8";
const H2 =
  "text-balance text-3xl font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[40px]";
const BODY = "text-pretty text-base leading-relaxed text-muted-foreground";
const CTA = "h-11 rounded-lg px-5 text-[15px]";
const LINK =
  "inline-flex items-center gap-1 text-[15px] font-medium text-foreground underline decoration-foreground/30 underline-offset-4 transition-colors hover:decoration-foreground";
const NAV =
  "rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground";

type Actions = { onEnter: () => void; onImport: () => void };

const COMMANDS = CLIENTS.map((c) => {
  const command = c.snippet(`${SITE}/mcp/<your-link>`);
  if (c.key === "antigravity")
    return {
      label: c.label,
      note: "In ~/.gemini/config/mcp_config.json",
      command: JSON.stringify(JSON.parse(command)),
    };
  return { label: c.key === "other" ? "Any MCP client" : c.label, command };
});

const HAND_EDITS = [
  [
    "Select and drag",
    "Move, resize, or rotate any element. Draw rectangles, ellipses, paths, and text from the tool dock.",
  ],
  [
    "Adjust values",
    "Pick colors from the scene's own palette, scrub any number, and shape easing with a curve editor.",
  ],
  [
    "Retime keyframes",
    "Drag keyframes on the timeline, or turn on auto-key so a change becomes a keyframe at the playhead.",
  ],
] as const;

function Section({ className, ...props }: ComponentProps<"section">) {
  return (
    <section className={cn(PAGE, "pt-24 sm:pt-32", className)} {...props} />
  );
}

/** Everything above the workspace window. */
export function HomeTop({ onEnter, onImport }: Actions) {
  return (
    <>
      <header className="sticky top-0 z-20 border-b bg-background">
        <div className={cn(PAGE, "flex h-14 items-center gap-1")}>
          <BrandMark />
          <nav className="ml-auto flex items-center sm:mr-2">
            <Link to="/docs/{-$section}" className={NAV}>
              Docs
            </Link>
            <Link to="/community" className={cn(NAV, "max-sm:hidden")}>
              Community
            </Link>
            <a href={GITHUB_REPO} className={cn(NAV, "max-sm:hidden")}>
              GitHub
            </a>
          </nav>
          <Button onClick={onEnter} className="h-8 px-3">
            Open workspace
          </Button>
        </div>
      </header>

      <div
        className={cn(
          PAGE,
          "grid gap-x-12 gap-y-6 pt-12 pb-10 sm:pt-20 sm:pb-14 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end",
        )}
      >
        <h1 className="text-balance text-[40px] font-semibold leading-[1.04] tracking-[-0.035em] sm:text-6xl xl:text-[68px]">
          Make and edit Lottie animations with your AI agent.
        </h1>
        <div>
          <p className="text-pretty text-[17px] leading-relaxed text-foreground/75">
            Popkorn is a free, open-source workspace. Connect Claude Code,
            Codex, or any MCP client, ask for a new animation or a change to one
            you have, then export Lottie JSON, MP4, or GIF.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button onClick={onEnter} className={CTA}>
              Open workspace
              <ArrowRight />
            </Button>
            <Button variant="secondary" onClick={onImport} className={CTA}>
              <Upload />
              Edit a Lottie
            </Button>
          </div>
        </div>
      </div>
      <div className={PAGE}>
        <PromptDemo />
      </div>

      <Section className="grid grid-cols-1 gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <h2 className={H2}>Connect the agent you already use.</h2>
          <p className={cn(BODY, "mt-4")}>
            Popkorn doesn't host a model or sell credits. Your workspace tab
            gets a private MCP link, and your agent uses it to read the scene,
            edit it, and look at rendered frames to check its own work. No
            account or API key.
          </p>
        </div>
        <div className="self-end">
          <dl className="divide-y divide-border border-y">
            {COMMANDS.map(({ label, note, command }) => (
              <div
                key={label}
                className="grid grid-cols-1 gap-x-6 gap-y-1.5 py-4 sm:grid-cols-[8.5rem_minmax(0,1fr)]"
              >
                <dt className="text-sm font-medium">{label}</dt>
                <dd className="break-words font-mono text-[13px] leading-5 text-muted-foreground">
                  {note && <p className="mb-1 font-sans">{note}</p>}
                  {command}
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
            <button
              type="button"
              onClick={onEnter}
              className={cn(LINK, "cursor-pointer")}
            >
              Get your link in the workspace
            </button>
            <Link to="/lottie-mcp" hash="apps" className={LINK}>
              Using the Claude or ChatGPT app?
            </Link>
          </div>
        </div>
      </Section>

      <Section className="grid grid-cols-1 items-center gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <figure className="overflow-hidden rounded-xl border bg-card max-lg:order-2">
          <div className="grid grid-cols-2 gap-px bg-border">
            <ScenePreview exampleKey={EYE_KEY} aspect={1} />
            <ScenePreview exampleKey={EYE_KEY} aspect={1} edit={editEye} />
          </div>
          <figcaption className="grid grid-cols-2 gap-px text-sm">
            <div className="p-4 sm:p-5">
              <p>Imported Lottie</p>
              <p className="mt-1.5 text-muted-foreground">
                By LanaNguyen on LottieFiles.
              </p>
            </div>
            <div className="p-4 sm:p-5">
              <p>{EYE_PROMPT}</p>
              <p className="mt-1.5 text-muted-foreground">
                Two values swapped across {EYE_LINES} lines.
              </p>
              <div className="mt-4 font-mono text-xs leading-relaxed max-sm:hidden">
                <SwapDiff swaps={EYE_SWAPS} />
              </div>
            </div>
          </figcaption>
        </figure>
        <div>
          <h2 className={H2}>Already have a Lottie? Drop it in.</h2>
          <p className={cn(BODY, "mt-4 mb-6")}>
            Popkorn converts the JSON into readable source in your browser, so
            your agent can change a palette or retime a layer and leave the rest
            alone. In a visual check of 73 LottieFiles conformance files, 69
            made the round trip intact.
          </p>
          <LottieDropZone />
          <button
            type="button"
            onClick={onImport}
            className={cn(LINK, "mt-5 cursor-pointer")}
          >
            Paste JSON or import an SVG
          </button>
        </div>
      </Section>

      <Section className="grid grid-cols-1 gap-x-12 gap-y-4 pb-10 sm:pb-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end">
        <h2 className={H2}>Finish the details by hand.</h2>
        <p className={BODY}>
          Switch from Prompt to Edit and work on the canvas. Every change
          rewrites the file your agent works on, so you can go back to prompting
          at any point, and undo covers both.
        </p>
      </Section>
    </>
  );
}

/** Everything below the workspace window. */
export function HomeBottom({ onEnter }: Pick<Actions, "onEnter">) {
  return (
    <>
      <div className={PAGE}>
        <dl className="grid gap-x-12 gap-y-6 pt-10 md:grid-cols-3">
          {HAND_EDITS.map(([title, body]) => (
            <div key={title}>
              <dt className="text-base font-medium">{title}</dt>
              <dd className="mt-1.5 text-pretty text-[15px] leading-relaxed text-muted-foreground">
                {body}
              </dd>
            </div>
          ))}
        </dl>
        <Link
          to="/docs/{-$section}"
          params={{ section: "edit-mode" }}
          className={cn(LINK, "mt-8")}
        >
          Read the Edit mode guide
        </Link>
      </div>

      <Section>
        <div className="max-w-3xl">
          <h2 className={H2}>
            Your agent edits {SOLAR_LINES} lines, not {SOLAR_LOTTIE_SIZE} of
            JSON.
          </h2>
          <p className={cn(BODY, "mt-4")}>
            Both files below are the solar system from the top of this page.
            Models lose track of nested keyframe arrays, but they already write
            CSS well. So your agent works on a short file in a close dialect of
            CSS, and Popkorn turns it into the Lottie.
          </p>
        </div>
        <div className="mt-10 grid overflow-hidden rounded-xl border bg-card lg:grid-cols-2">
          <CodePane
            title="The sun, as your agent sees it"
            size={SOLAR_SOURCE_SIZE}
            html={highlightCss(SUN_SOURCE)}
          />
          <CodePane
            title="The same sun in the exported Lottie"
            size={SOLAR_LOTTIE_SIZE}
            html={highlightJson(SUN_LOTTIE)}
            className="border-border max-lg:border-t lg:border-l"
          />
        </div>
      </Section>

      <Section>
        <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-4">
          <h2 className={H2}>These all started as a prompt.</h2>
          <Link to="/community" className={LINK}>
            See the community gallery
          </Link>
        </div>
        {/* Columns are proportional to each scene's aspect, so a row shares one height. */}
        <ul className="mt-10 grid gap-x-4 gap-y-8 md:grid-cols-[1.5fr_1.58fr]">
          {MADE_LARGE.map((m) => (
            <MadeScene key={m.id} {...m} />
          ))}
        </ul>
        <ul className="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 lg:grid-cols-[1fr_1fr_1.6fr_1.714fr]">
          {MADE_SMALL.map((m) => (
            <MadeScene key={m.id} {...m} />
          ))}
        </ul>
      </Section>

      <Section className="grid grid-cols-1 items-center gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <h2 className={H2}>Need hover and clicks? Ship the scene itself.</h2>
          <p className={cn(BODY, "mt-4")}>
            Lottie exports cover timeline animation. For pointer reactions,
            click states, and state machines, embed the scene with{" "}
            <code className="font-mono text-[15px] text-foreground">
              @popkorn/player
            </code>
            : zero dependencies, 69 KB gzipped, on the web and in React Native.
          </p>
          <div className="mt-8 max-w-sm">
            <ScenePreview
              exampleKey="interactive--reaction-bar"
              aspect={418 / 94}
            />
          </div>
          <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2">
            <Link
              to="/docs/{-$section}"
              params={{ section: "exporting-to-lottie" }}
              className={LINK}
            >
              Lottie or Popkorn player?
            </Link>
            <Link
              to="/docs/{-$section}"
              params={{ section: "player-api" }}
              className={LINK}
            >
              Player API
            </Link>
          </div>
        </div>
        <figure>
          <div className="overflow-hidden rounded-xl border">
            <ScenePreview exampleKey="interactive--cursor" aspect={4 / 3} />
          </div>
          <figcaption className="mt-3 text-sm text-muted-foreground">
            Live scene: move your cursor, then click.
          </figcaption>
        </figure>
      </Section>

      <Section className="grid grid-cols-1 gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <h2 className={H2}>Questions</h2>
        <dl className="divide-y divide-border border-y">
          {HOME_FAQ.map(({ q, a }) => (
            <div key={q} className="py-6">
              <dt className="text-base font-medium">{q}</dt>
              <dd className="mt-2 max-w-[68ch] text-pretty text-[15px] leading-relaxed text-muted-foreground">
                {a}
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      <footer className="mt-24 border-t sm:mt-32">
        <div
          className={cn(
            PAGE,
            "flex flex-wrap items-center justify-between gap-x-12 gap-y-6 py-16",
          )}
        >
          <h2 className={H2}>Open a tab and ask for an animation.</h2>
          <Button onClick={onEnter} className={CTA}>
            Open workspace
            <ArrowRight />
          </Button>
        </div>
        <div
          className={cn(
            PAGE,
            "flex flex-wrap justify-between gap-x-12 gap-y-8 pb-16 text-sm text-muted-foreground",
          )}
        >
          <p>Popkorn is free and open source under the MIT license.</p>
          <nav className="grid gap-x-12 gap-y-2.5 sm:grid-flow-col sm:grid-rows-3">
            {GUIDES.map(([to, label]) => (
              <Link
                key={to}
                to={to}
                className="transition-colors hover:text-foreground"
              >
                {label}
              </Link>
            ))}
            <Link
              to="/docs/{-$section}"
              className="transition-colors hover:text-foreground"
            >
              Docs
            </Link>
            <Link
              to="/community"
              className="transition-colors hover:text-foreground"
            >
              Community
            </Link>
            <a
              href={GITHUB_REPO}
              className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
            >
              GitHub
              <ArrowUpRight className="size-3.5" />
            </a>
          </nav>
        </div>
      </footer>
    </>
  );
}

function CodePane({
  title,
  size,
  html,
  className,
}: {
  title: string;
  size: string;
  html: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-baseline justify-between gap-4 border-b px-5 py-3.5 text-sm">
        <span>{title}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {size} total
        </span>
      </div>
      <pre
        className="hl whitespace-pre-wrap break-all p-5 font-mono text-[13px] leading-relaxed"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: Prism output of a constant
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
