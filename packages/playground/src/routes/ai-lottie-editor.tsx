import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Landing, landingHead } from "@/routes/-landing";

/** sessionStorage handoff: this page writes the Lottie JSON, the workspace imports it on load. */
export const PENDING_LOTTIE_KEY = "popkorn:pending-lottie";

export const Route = createFileRoute("/ai-lottie-editor")({
  head: () =>
    landingHead(
      "/ai-lottie-editor",
      "AI Lottie Editor, Free and Open Source | Popkorn",
      "Drop in a Lottie JSON file, edit colors, timing, or shapes by prompting your AI agent over MCP, and export back to Lottie. Free, open source, runs in your browser.",
    ),
  component: AiLottieEditor,
});

function AiLottieEditor() {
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
    <Landing
      heading="Edit a Lottie animation with AI"
      lede="Drop in an existing Lottie JSON file. Popkorn converts it into short, readable source in your browser so your own AI agent can recolor, retime, or swap elements, then export straight back to Lottie. Nothing is uploaded."
    >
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
