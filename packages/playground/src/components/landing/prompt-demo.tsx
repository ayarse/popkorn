import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import poster from "@/assets/solar-system.webp";
import {
  diffLines,
  SOLAR_KEY,
  SOLAR_LINES,
  SOLAR_STEPS,
  SUN_SOURCE,
  type Swap,
} from "@/components/landing/demo-steps";
import { ScenePreview } from "@/components/scene-preview";
import { useMediaQuery } from "@/hooks/use-is-mobile";
import { highlightCss } from "@/lib/docs-highlight";
import { cn } from "@/lib/utils";

const STEP_MS = 5000;

/** What an edit changed, as removed and added lines under the rule they belong to. */
export function SwapDiff({ swaps }: { swaps: Swap[] }) {
  return swaps.map((swap) => {
    const { removed, added } = diffLines(swap);
    return (
      <div key={swap.rule} className="mb-3 last:mb-0">
        <div className="text-muted-foreground">{swap.rule}</div>
        {removed.map((l) => (
          <div key={l} className="flex gap-2 text-red-300">
            <span className="select-none">-</span>
            <span className="min-w-0 break-words">{l}</span>
          </div>
        ))}
        {added.map((l) => (
          <div key={l} className="flex gap-2 text-emerald-300">
            <span className="select-none">+</span>
            <span className="min-w-0 break-words">{l}</span>
          </div>
        ))}
      </div>
    );
  });
}

/** A prompt, the lines it changed, and the scene playing the result. Plays through once until clicked. */
export function PromptDemo() {
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(true);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  useEffect(() => {
    if (!auto || still || step === SOLAR_STEPS.length - 1) return;
    const t = setTimeout(() => setStep(step + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [auto, still, step]);

  const { swaps, edit } = SOLAR_STEPS[step];
  const lines = swaps.length;

  return (
    <div className="grid overflow-hidden rounded-xl border border-border bg-card lg:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
      <div className="flex flex-col max-lg:order-2 max-lg:border-t lg:border-r">
        <ol className="p-2">
          {SOLAR_STEPS.map(({ prompt }, i) => (
            <li key={prompt}>
              <button
                type="button"
                aria-pressed={i === step}
                onClick={() => {
                  setAuto(false);
                  setStep(i);
                }}
                className={cn(
                  "flex w-full cursor-pointer items-start gap-2 rounded-lg px-3 py-2.5 text-left text-sm leading-5 transition-colors",
                  i === step
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ChevronRight className="mt-0.5 size-4 shrink-0" />
                {prompt}
              </button>
            </li>
          ))}
        </ol>
        <div className="flex items-baseline justify-between gap-3 border-t px-5 pt-4 text-[13px]">
          <span className="text-foreground">
            {lines === 0
              ? `Your agent writes ${SOLAR_LINES} lines`
              : `Your agent changes ${lines} ${lines === 1 ? "line" : "lines"}`}
          </span>
          <Link
            to="/examples/$key"
            params={{ key: SOLAR_KEY }}
            className="inline-flex shrink-0 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            Full source
            <ArrowUpRight className="size-3.5" />
          </Link>
        </div>
        <div
          key={step}
          className="hl h-60 overflow-y-auto px-5 py-4 font-mono text-xs leading-relaxed animate-in fade-in-0 duration-300 lg:h-auto lg:min-h-0 lg:grow lg:basis-0"
        >
          {lines === 0 ? (
            <pre
              className="whitespace-pre-wrap"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: Prism output of a constant
              dangerouslySetInnerHTML={{ __html: highlightCss(SUN_SOURCE) }}
            />
          ) : (
            <SwapDiff swaps={swaps} />
          )}
        </div>
      </div>
      <div
        className="bg-[#0b0a1c] bg-cover [&_.animate-pulse]:bg-transparent"
        style={{ backgroundImage: `url(${poster})` }}
      >
        <ScenePreview exampleKey={SOLAR_KEY} aspect={5 / 3} edit={edit} />
      </div>
    </div>
  );
}
