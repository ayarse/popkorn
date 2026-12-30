import {
  ClientOnly,
  useLocation,
  useMatch,
  useNavigate,
} from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { HomeBottom, HomeTop, PAGE } from "@/components/landing/home";
import { buttonVariants } from "@/components/ui/button";
import { loadChunk } from "@/lib/stale";
import { cn } from "@/lib/utils";

// The workspace is a canvas/worker/custom-element app end to end. Loading it
// lazily inside ClientOnly keeps HTMLElement off the server entirely.
const App = lazy(() => loadChunk(import("@/app")));

/** Shared by `/`, `/workspace`, `/examples/$key` and `/s/$id`; which scene
 *  loads comes from the route params. On `/` it opens as a landing page with
 *  the live workspace framed partway down. */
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
      {intro && <HomeTop onEnter={enter} onImport={openImport} />}
      <div className={intro ? PAGE : "h-full"}>
        <div
          className={cn(
            "relative",
            intro
              ? "h-[min(80svh,720px)] overflow-hidden rounded-xl border border-border"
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
              className="group absolute inset-0 flex cursor-pointer items-center justify-center transition-colors hover:bg-background/60"
            >
              <span
                className={buttonVariants({
                  className:
                    "h-11 rounded-lg px-5 text-[15px] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100",
                })}
              >
                Open workspace
              </span>
            </button>
          )}
        </div>
      </div>
      {intro && <HomeBottom onEnter={enter} />}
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
