import { createFileRoute, Link } from "@tanstack/react-router";
import { CLIENTS } from "@/components/agent/connect-agent";
import { ClaudeAppSteps } from "@/components/landing/connect-steps";
import { MADE_LARGE } from "@/components/landing/made";
import { MadeScene } from "@/components/landing/made-scene";
import { buttonVariants } from "@/components/ui/button";
import { SITE } from "@/routes/__root";
import { CLAUDE_FAQ } from "@/routes/-faq";
import { Landing, landingHead } from "@/routes/-landing";

export const Route = createFileRoute("/claude-lottie")({
  head: () =>
    landingHead(
      "/claude-lottie",
      "Make Lottie Animations with Claude and Claude Code | Popkorn",
      "Connect Claude Code or the Claude app to a free animation workspace. Describe the animation, watch Claude build it live, and export Lottie JSON, MP4 or GIF.",
      CLAUDE_FAQ,
    ),
  component: ClaudeLottie,
});

function ClaudeLottie() {
  return (
    <Landing
      heading="Make Lottie animations with Claude"
      lede="Connect Claude Code or the Claude app to your Popkorn workspace. Describe what you want, watch it appear on the canvas as Claude works, and export a Lottie."
      faq={CLAUDE_FAQ}
    >
      <Link to="/workspace" className={buttonVariants()}>
        Open the workspace
      </Link>

      <section className="mt-10 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          Connect Claude Code
        </h2>
        <p>
          Open the workspace and run the command shown in the Copilot panel:
        </p>
        <pre className="overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs text-foreground">
          {CLIENTS[0].snippet(`${SITE}/mcp/<your-link>`)}
        </pre>
        <p>
          Start Claude Code and type <code>/mcp</code> to check that Popkorn is
          connected. Then ask for an animation.
        </p>

        <h2 className="pt-4 text-lg font-semibold text-foreground">
          Connect the Claude app
        </h2>
        <ClaudeAppSteps />
      </section>

      <section className="mt-12">
        <h2 className="text-lg font-semibold">
          Two animations Claude wrote, and the prompts behind them
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Both prompts say what moves, in what order, and which colors to use.
          Open either scene to read its source or change it.
        </p>
        <ul className="mt-6 grid gap-8">
          {MADE_LARGE.map((m) => (
            <MadeScene key={m.id} {...m} full />
          ))}
        </ul>
      </section>

      <section className="mt-12 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          What happens when you prompt
        </h2>
        <p>
          Claude writes the animation as a short file in a close dialect of CSS,
          which it already knows well. The workspace plays each edit straight
          away and sends rendered frames back, so Claude can look at its own
          work and correct it. A follow-up such as "make the sun burn blue"
          changes a few lines, and everything else stays as it was.
        </p>
        <p>
          Already have a Lottie file? Import it and{" "}
          <Link to="/ai-lottie-editor" className="underline">
            ask Claude to edit it
          </Link>
          . For better results, read the{" "}
          <Link
            to="/docs/{-$section}"
            params={{ section: "prompting" }}
            className="underline"
          >
            prompting guide
          </Link>
          .
        </p>
      </section>
    </Landing>
  );
}
