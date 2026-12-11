import { ClientOnly, Link, useLocation } from "@tanstack/react-router";
import { ArrowDown, ArrowUpRight } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { BrandMark } from "@/components/brand-mark";
import { Button, buttonVariants } from "@/components/ui/button";
import { GITHUB_REPO } from "@/lib/docs";
import { cn } from "@/lib/utils";

// The playground is a canvas/worker/custom-element app end to end — it has no
// server-renderable form. Loading it lazily inside ClientOnly keeps the module
// (and `HTMLElement` at class-definition time) off the server entirely.
const App = lazy(() => import("@/app"));

// True once the editor has been shown; lasts until a full page load.
let enteredOnce = false;

/** Shared by `/`, `/examples/$key` and `/s/$id`; which scene loads comes from
 *  the route params. On `/` it opens as a landing page: the playground sits in
 *  a window under the hero and grows to fill the viewport as the page scrolls.
 *  The tree shape is the same in both modes so the app never remounts. */
export function Playground() {
  const isHome = useLocation({ select: (l) => l.pathname === "/" });
  const [entered, setEntered] = useState(enteredOnce);
  const intro = isHome && !entered;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);

  // A full load of `/` shows the intro; in-app navigation back to it doesn't.
  useEffect(() => {
    if (!isHome) setEntered(true);
  }, [isHome]);
  useEffect(() => {
    if (entered) enteredOnce = true;
  }, [entered]);

  // Scroll progress 0..1 across the hero drives the window's growth; reaching
  // 1 locks into the editor so pane scrolling can't shrink it again.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!intro || !scroller) return;
    const onScroll = () => {
      // Fractional layout can leave the last pixel unreachable.
      const max = scroller.scrollHeight - scroller.clientHeight - 1;
      const p = max > 0 ? Math.min(1, scroller.scrollTop / max) : 1;
      scroller.style.setProperty("--p", String(p));
      if (p >= 1) setEntered(true);
    };
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.style.removeProperty("--p");
    };
  }, [intro]);

  const enter = () => {
    const scroller = scrollerRef.current;
    const hero = heroRef.current;
    if (scroller && hero) {
      scroller.scrollTo({ top: hero.offsetHeight, behavior: "smooth" });
    }
  };

  return (
    <div
      ref={scrollerRef}
      className={cn(
        "h-full bg-background text-foreground",
        intro ? "intro overflow-x-hidden overflow-y-auto" : "overflow-hidden",
      )}
    >
      {intro && <Hero ref={heroRef} onEnter={enter} />}
      <div className="sticky top-0 h-[100svh]">
        <div className={cn("relative h-full", intro && "intro-window")}>
          <div className="h-full" inert={intro}>
            <ClientOnly fallback={null}>
              <Suspense fallback={null}>
                <App intro={intro} />
              </Suspense>
            </ClientOnly>
          </div>
          {intro && (
            <button
              type="button"
              aria-label="Open the playground"
              onClick={enter}
              className="absolute inset-0 cursor-pointer"
            />
          )}
        </div>
      </div>
    </div>
  );
}

function Hero({
  ref,
  onEnter,
}: {
  ref: React.Ref<HTMLElement>;
  onEnter: () => void;
}) {
  return (
    <section ref={ref} className="intro-hero flex flex-col">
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

      <div className="mx-auto flex w-full max-w-5xl flex-col items-start px-4 pt-[9svh] pb-[7svh] sm:px-6">
        <p className="text-[13px] font-medium text-primary">
          A format and a runtime for motion graphics
        </p>
        <h2 className="mt-4 max-w-3xl text-balance text-4xl font-semibold leading-[1.05] tracking-[-0.03em] sm:text-6xl">
          What if a CSS animation could leave the browser?
        </h2>
        <p className="mt-5 max-w-xl text-pretty text-[15px] leading-relaxed text-muted-foreground sm:text-base">
          Popkorn scenes are text files in a close dialect of CSS, so you or an
          AI can write them. Its own renderer draws them on web and native
          mobile, and exports to Lottie, GIF or MP4.
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-2">
          <Button onClick={onEnter} className="h-9 px-3.5">
            Open the playground
            <ArrowDown />
          </Button>
          <Link
            to="/docs/{-$section}"
            params={{ section: "introduction" }}
            className={buttonVariants({
              variant: "ghost",
              className: "h-9 px-3.5 text-muted-foreground",
            })}
          >
            What is Popkorn?
          </Link>
        </div>
      </div>
    </section>
  );
}
