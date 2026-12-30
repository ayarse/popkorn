import { createFileRoute, Link } from "@tanstack/react-router";
import { VIEWER_FAQ } from "@/routes/-faq";
import { Landing, LottieDropZone, landingHead } from "@/routes/-landing";

export const Route = createFileRoute("/lottie-viewer")({
  head: () =>
    landingHead(
      "/lottie-viewer",
      "Lottie Viewer: Open and Inspect Lottie JSON Online, Free | Popkorn",
      "Open a Lottie JSON file in your browser. Play it, scrub the timeline, inspect every layer, color and keyframe, and fix what you find. Free, nothing uploaded.",
      VIEWER_FAQ,
    ),
  component: LottieViewer,
});

function LottieViewer() {
  return (
    <Landing
      heading="Lottie viewer"
      lede="Open a Lottie JSON file and see how it is built. Play it, scrub through it, and inspect its layers, colors and keyframes. The file stays in your browser."
      faq={VIEWER_FAQ}
    >
      <LottieDropZone />

      <section className="mt-10 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          What you can check
        </h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="text-foreground">Playback.</strong> Play, pause,
            and drag the playhead to any moment.
          </li>
          <li>
            <strong className="text-foreground">Layers.</strong> In Edit mode,
            the Layers panel lists every element. Select one to see its
            position, size, colors and easing.
          </li>
          <li>
            <strong className="text-foreground">Keyframes.</strong> The timeline
            shows what is animated on each layer, and when.
          </li>
          <li>
            <strong className="text-foreground">Problems.</strong> The import
            summary lists anything in the file that Popkorn can't draw.
          </li>
          <li>
            <strong className="text-foreground">Source.</strong> Scene code
            shows the whole animation as a short, readable file instead of raw
            JSON.
          </li>
        </ul>

        <h2 className="pt-4 text-lg font-semibold text-foreground">
          Found something to fix?
        </h2>
        <p>
          You are already in an editor. Change a color or drag a keyframe by
          hand, or{" "}
          <Link to="/ai-lottie-editor" className="underline">
            ask your AI agent to edit the Lottie
          </Link>
          . Then export it back to Lottie JSON, or convert it to{" "}
          <Link to="/lottie-to-mp4" className="underline">
            MP4
          </Link>{" "}
          or{" "}
          <Link to="/lottie-to-gif" className="underline">
            GIF
          </Link>
          .
        </p>
      </section>
    </Landing>
  );
}
