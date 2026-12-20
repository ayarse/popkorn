import { createFileRoute, Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import type { Faq } from "@/routes/-landing";
import { Landing, landingHead } from "@/routes/-landing";

const FAQ: Faq = [
  {
    q: "Is Popkorn a free alternative to Lottie AI?",
    a: "Popkorn is free and open source under the MIT license, with no credits or plan. It works differently: instead of a hosted prompt box, you connect your own AI agent, such as Claude Code or Codex, over MCP.",
  },
  {
    q: "Can I edit a Lottie I already have?",
    a: "Yes. Import a Lottie JSON or SVG and Popkorn converts it into short, readable source in your browser. Ask your agent for changes or edit on the canvas and timeline, then export back to Lottie.",
  },
  {
    q: "When is Lottie AI the better fit?",
    a: "When you want a hosted prompt box with no agent to set up, or you need dotLottie, WebM or MOV output, or native SwiftUI or Jetpack Compose code. Popkorn exports Lottie JSON, MP4 and GIF.",
  },
];

const ROWS: [string, string, string][] = [
  [
    "Price",
    "Free, MIT open source",
    "Free starter generations, then paid credits",
  ],
  [
    "Account",
    "None needed to make or export",
    "LottieFiles account to generate",
  ],
  ["AI model", "Your own agent over MCP", "Hosted by LottieFiles"],
  ["Edit an existing Lottie", "Import Lottie JSON or SVG", "Import SVG"],
  [
    "Hand editing",
    "Source, canvas, inspector and timeline",
    "Generated controls, or Lottie Creator",
  ],
  [
    "Exports",
    "Lottie JSON, MP4, GIF",
    "dotLottie, Lottie JSON, GIF, MP4, WebM, MOV, SwiftUI, Compose",
  ],
];

export const Route = createFileRoute("/lottie-ai-alternative")({
  head: () =>
    landingHead(
      "/lottie-ai-alternative",
      "Free, Open-Source Lottie AI Alternative | Popkorn",
      "Popkorn vs Lottie AI: a free, open-source workspace where your own AI agent generates and edits Lottie animations. No account or credits. Export Lottie JSON, MP4 or GIF.",
      FAQ,
    ),
  component: LottieAiAlternative,
});

function LottieAiAlternative() {
  return (
    <Landing
      heading="Popkorn vs Lottie AI"
      lede="Both turn a description into a Lottie animation. Popkorn is free and open source, runs on the AI agent you already use, and also edits Lottie files you already have."
      faq={FAQ}
    >
      <div className="overflow-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/30 text-foreground">
            <tr>
              <th className="p-3 font-semibold" />
              <th className="p-3 font-semibold">Popkorn</th>
              <th className="p-3 font-semibold">Lottie AI</th>
            </tr>
          </thead>
          <tbody className="text-muted-foreground">
            {ROWS.map(([label, ours, theirs]) => (
              <tr key={label} className="border-t border-border">
                <th className="p-3 font-medium text-foreground">{label}</th>
                <td className="p-3">{ours}</td>
                <td className="p-3">{theirs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Lottie AI details are from lottie.ai as of December 2026.
      </p>
      <Link to="/workspace" className={buttonVariants({ className: "mt-6" })}>
        Open the workspace
      </Link>

      <section className="mt-10 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          How Popkorn works
        </h2>
        <p>
          Your agent writes the animation as a short scene in a close dialect of
          CSS, with named shapes, <code>@keyframes</code> and{" "}
          <code>transform</code>. The workspace plays it live and hands rendered
          frames back so the agent can check its own work. You refine it by
          prompt or by hand, and Popkorn compiles it to Lottie JSON when you
          export. Because the source stays readable, a follow-up request like
          "slow the bounce" changes a few lines instead of regenerating the
          whole animation.
        </p>
        <p className="pt-2">
          <Link to="/ai-lottie-generator" className="underline">
            Generate a Lottie from text
          </Link>
          {" · "}
          <Link to="/ai-lottie-editor" className="underline">
            Edit an existing Lottie
          </Link>
        </p>
      </section>
    </Landing>
  );
}
