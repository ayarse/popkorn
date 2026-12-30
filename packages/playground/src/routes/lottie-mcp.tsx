import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ChatGptSteps,
  ClaudeAppSteps,
} from "@/components/landing/connect-steps";
import { buttonVariants } from "@/components/ui/button";
import { MCP_FAQ } from "@/routes/-faq";
import { Landing, landingHead } from "@/routes/-landing";

export const Route = createFileRoute("/lottie-mcp")({
  head: () =>
    landingHead(
      "/lottie-mcp",
      "Lottie MCP Server for Claude Code, Codex, and AI Agents | Popkorn",
      "Connect Claude Code, Codex, Antigravity, or any MCP client to Popkorn to generate and edit Lottie animations live, inspect rendered frames, and export Lottie JSON, MP4, or GIF. Free and open source.",
      MCP_FAQ,
    ),
  component: LottieMcp,
});

function LottieMcp() {
  return (
    <Landing
      heading="Lottie MCP server for your AI agent"
      lede="Connect Claude Code, Codex, Antigravity, or any streamable-HTTP MCP client to your open Popkorn workspace tab. Your agent writes and edits vector animations live, inspects rendered frames, and stays within Lottie-compatible features."
      faq={MCP_FAQ}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/workspace" className={buttonVariants()}>
          Open workspace &amp; get your MCP link
        </Link>
        <Link
          to="/docs/{-$section}"
          params={{ section: "prompting" }}
          className={buttonVariants({ variant: "secondary" })}
        >
          Read the prompting guide
        </Link>
      </div>

      <section className="mt-10 space-y-4 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          Connect in one command
        </h2>
        <p>
          Open the Popkorn workspace and reveal the <strong>Copilot</strong>{" "}
          panel. Popkorn mints a private capability URL tied to your browser
          tab, with no account or API key required:
        </p>
        <pre className="overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs text-foreground">{`claude mcp add --scope user --transport http popkorn https://usepopkorn.dev/mcp/<session-id>`}</pre>
        <p>
          Keep the workspace tab open while your agent works. Every edit updates
          the live canvas immediately, and files leave through the Export menu.
        </p>

        <h2
          id="apps"
          className="scroll-mt-4 pt-4 text-lg font-semibold text-foreground"
        >
          Use it in the Claude app
        </h2>
        <ClaudeAppSteps />

        <h2 className="pt-4 text-lg font-semibold text-foreground">
          Use it in ChatGPT
        </h2>
        <ChatGptSteps />

        <h2 className="pt-4 text-lg font-semibold text-foreground">
          What tools your agent gets
        </h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <code>get_outline</code>: scene rule index, color palette summary,
            and the active export target (Lottie or Popkorn player).
          </li>
          <li>
            <code>read_rules</code>, <code>read_lines</code>,{" "}
            <code>search</code>: targeted reads so the agent never burns context
            on large imported Lotties.
          </li>
          <li>
            <code>apply_edit</code> and <code>rewrite_scene</code>:
            parse-validated edits that automatically report diagnostics and
            moved nodes.
          </li>
          <li>
            <code>render_frames</code>: returns a labeled contact sheet of
            rendered poses so the agent can visually verify its own animation,
            plus any Lottie export warnings.
          </li>
          <li>
            <code>read_docs</code> and <code>read_example</code>: on-demand
            reference sections and gallery examples.
          </li>
        </ul>

        <h2 className="pt-4 text-lg font-semibold text-foreground">
          Two ways to use it
        </h2>
        <p>
          Ask your agent to generate a new animation from a description, or{" "}
          <Link to="/ai-lottie-editor" className="underline">
            drop in an existing Lottie file
          </Link>{" "}
          and prompt targeted changes. When it looks right on the canvas and
          timeline, export Lottie JSON, MP4, or GIF.
        </p>
      </section>
    </Landing>
  );
}
