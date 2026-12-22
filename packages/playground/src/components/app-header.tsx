import { Show, SignInButton, UserButton } from "@clerk/tanstack-react-start";
import { Link } from "@tanstack/react-router";
import {
  BookText,
  ChevronDown,
  CircleUser,
  Flag,
  HelpCircle,
  Images,
  Lightbulb,
  Menu,
  Send,
  Sparkles,
  Upload,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { BrandMark } from "@/components/brand-mark";
import { ImportStatusChip } from "@/components/import-status-chip";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { exampleIndex } from "@/examples";
import { useIsMobile, useMediaQuery } from "@/hooks/use-is-mobile";
import type { CommunityScene } from "@/hooks/use-scene";
import { track } from "@/lib/analytics";
import type { ImportResult } from "@/lib/import-size";
import { reportScene } from "@/lib/scenes";
import { startTour } from "@/lib/tour";

function GithubMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.38.97.1-.75.4-1.26.73-1.55-2.56-.29-5.26-1.28-5.26-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.71 5.41-5.29 5.69.42.36.79 1.08.79 2.18 0 1.58-.01 2.85-.01 3.23 0 .31.21.68.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
    </svg>
  );
}

export function AppHeader({
  currentExample,
  onSelectExample,
  community,
  importResult,
  onDismissImport,
  onImport,
  onShare,
  onOpenCopilot,
}: {
  currentExample: string | null;
  onSelectExample: (key: string) => void;
  community: CommunityScene | null;
  importResult: ImportResult | null;
  onDismissImport: () => void;
  onImport: () => void;
  onShare: () => void;
  /** Opens the mobile Copilot drawer. */
  onOpenCopilot: () => void;
}) {
  const isMobile = useIsMobile();
  // The full row needs about 860px, plus the import chip.
  const compact = useMediaQuery("(max-width: 1151px)");
  // Keyed on the scene id so opening another scene re-arms the button.
  const [reportedId, setReportedId] = useState<string | null>(null);
  const reported = community !== null && reportedId === community.id;

  const exampleItems = (
    <>
      <DropdownMenuLabel className="flex items-center justify-between">
        <span>Example scenes</span>
        <span className="text-[10px] font-normal tracking-widest text-muted-foreground">
          {exampleIndex.length}
        </span>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      {exampleIndex.map((ex) => (
        <DropdownMenuCheckboxItem
          key={ex.key}
          checked={currentExample === ex.key}
          onCheckedChange={() => onSelectExample(ex.key)}
        >
          {ex.label}
        </DropdownMenuCheckboxItem>
      ))}
    </>
  );

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 max-sm:gap-1">
      <BrandMark
        suffix={
          <span className="ml-1.5 hidden text-[13px] font-normal text-muted-foreground lg:inline">
            Workspace
          </span>
        }
      />

      {/* When compact the three destinations, the tour and the repo link fold
          into one menu — the scene actions are what people came to press, and
          they're what the row has width for. Swapped by media query rather
          than CSS-hidden twins so `[data-tour]` matches one live element. */}
      {compact ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              data-tour={isMobile ? "menu" : undefined}
              variant="ghost"
              size="icon"
              aria-label="Menu"
            >
              <Menu className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-h-[min(70vh,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
          >
            {isMobile && (
              <>
                <DropdownMenuItem asChild>
                  <Link
                    to="/docs/{-$section}"
                    params={{ section: "getting-started" }}
                  >
                    <Lightbulb className="size-3.5" />
                    How it works
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onOpenCopilot}>
                  <Sparkles className="size-3.5" />
                  Copilot
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onImport}>
                  <Upload className="size-3.5" />
                  Import Lottie/SVG
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem asChild>
              <Link to="/docs/{-$section}">
                <BookText className="size-3.5" />
                Docs
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/community">
                <Images className="size-3.5" />
                Community
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void startTour()}>
              <HelpCircle className="size-3.5" />
              Take a tour
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a
                href="https://github.com/ayarse/popkorn"
                target="_blank"
                rel="noreferrer"
                onClick={() => track("github_click")}
              >
                <GithubMark className="size-3.5" />
                GitHub
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <>
          <Link
            to="/docs/{-$section}"
            className={buttonVariants({
              variant: "ghost",
              size: "sm",
              className: "gap-1.5",
            })}
          >
            <BookText className="size-3.5" />
            Docs
          </Link>

          <Link
            to="/community"
            className={buttonVariants({
              variant: "ghost",
              size: "sm",
              className: "gap-1.5",
            })}
          >
            <Images className="size-3.5" />
            Community
          </Link>
        </>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            data-tour="examples"
            variant="ghost"
            size="sm"
            className="gap-1.5"
          >
            Examples
            <ChevronDown className="size-3.5 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-[min(70vh,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
        >
          {exampleItems}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="ml-auto flex min-w-0 items-center gap-2">
        {importResult && !isMobile && (
          <ImportStatusChip result={importResult} onDismiss={onDismissImport} />
        )}
        {!isMobile && (
          <Button
            data-tour="import"
            variant="secondary"
            size="sm"
            className="beam-border gap-1.5"
            aria-label="Import Lottie/SVG"
            onClick={onImport}
          >
            <Upload className="size-3.5" />
            <span className="hidden md:inline">Import Lottie/SVG</span>
          </Button>
        )}
        {/* Owning a scene means editing it, not republishing it — the save,
            retag and delete controls live in the player toolbar. */}
        {!community?.mine && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                data-tour="publish"
                size="sm"
                className="gap-1.5"
                aria-label="Publish"
                onClick={onShare}
              >
                <Send className="size-3.5" />
                <span className="hidden md:inline">Publish</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Share with the community</TooltipContent>
          </Tooltip>
        )}
        {community && !community.mine && (
          <Show
            when="signed-in"
            fallback={
              <SignInButton mode="modal">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Sign in to report this scene"
                >
                  <Flag className="size-4" />
                </Button>
              </SignInButton>
            }
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={reported}
                  aria-label={reported ? "Reported" : "Report this scene"}
                  onClick={() => {
                    const id = community.id;
                    setReportedId(id);
                    track("scene_report");
                    reportScene({ data: id }).catch(() => {
                      setReportedId((cur) => (cur === id ? null : cur));
                      toast.error("Couldn't report this scene", {
                        description: "Try again in a moment.",
                      });
                    });
                  }}
                >
                  <Flag className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {reported ? "Reported" : "Report this scene"}
              </TooltipContent>
            </Tooltip>
          </Show>
        )}
        {!compact && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => void startTour()}
                  aria-label="Take a tour"
                >
                  <HelpCircle className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Take a tour</TooltipContent>
            </Tooltip>
            <a
              href="https://github.com/ayarse/popkorn"
              target="_blank"
              rel="noreferrer"
              aria-label="GitHub repository"
              onClick={() => track("github_click")}
              className={buttonVariants({ variant: "ghost", size: "icon" })}
            >
              <GithubMark className="size-4" />
              <span className="sr-only">GitHub repository</span>
            </a>
          </>
        )}
        <Show
          when="signed-in"
          fallback={
            <SignInButton mode="modal">
              {isMobile ? (
                <Button variant="ghost" size="icon" aria-label="Sign in">
                  <CircleUser className="size-4" />
                </Button>
              ) : (
                <Button variant="ghost" size="sm">
                  Sign in
                </Button>
              )}
            </SignInButton>
          }
        >
          <UserButton />
        </Show>
      </div>
    </header>
  );
}
