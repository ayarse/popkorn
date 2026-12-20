import { createFileRoute, Link } from "@tanstack/react-router";
import { EDITOR_FAQ } from "@/routes/-faq";
import { Landing, LottieDropZone, landingHead } from "@/routes/-landing";

export const Route = createFileRoute("/ai-lottie-editor")({
  head: () =>
    landingHead(
      "/ai-lottie-editor",
      "AI Lottie Editor: Edit Lottie Files Online, Free | Popkorn",
      "Drop in a Lottie JSON file, edit colors, timing, or shapes by prompting your AI agent over MCP, and export back to Lottie. Free, open source, runs in your browser.",
      EDITOR_FAQ,
    ),
  component: AiLottieEditor,
});

function AiLottieEditor() {
  return (
    <Landing
      heading="Edit a Lottie animation with AI"
      lede="Drop in an existing Lottie JSON file. Popkorn converts it into short, readable source in your browser so your own AI agent can recolor, retime, or swap elements, then export straight back to Lottie. Nothing is uploaded."
      faq={EDITOR_FAQ}
    >
      <LottieDropZone />

      <section className="mt-10 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          How editing a Lottie works
        </h2>
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            Your Lottie opens in the Popkorn workspace, converted into short
            CSS-shaped source with named shapes, palette colors, and{" "}
            <code>@keyframes</code>.
          </li>
          <li>
            Connect Claude Code, Codex, Antigravity, or any MCP client from the
            Copilot panel and ask for changes: recolor the palette, change
            speed, remove a layer, or swap an icon.
          </li>
          <li>
            Watch your edits play live on the canvas and timeline. Popkorn
            checks Lottie compatibility automatically as your agent works.
          </li>
          <li>
            Open Export → Lottie (.json) to download the updated file. In a
            visual check of 71 LottieFiles conformance files, 69 round-trip
            intact.
          </li>
        </ol>
        <p className="pt-2">
          <Link
            to="/docs/{-$section}"
            params={{ section: "importing" }}
            className="underline"
          >
            Read the Lottie editing walkthrough
          </Link>
        </p>
      </section>
    </Landing>
  );
}
