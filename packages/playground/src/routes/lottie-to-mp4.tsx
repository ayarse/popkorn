import { createFileRoute, Link } from "@tanstack/react-router";
import { MP4_FAQ } from "@/routes/-faq";
import { Landing, LottieDropZone, landingHead } from "@/routes/-landing";

export const Route = createFileRoute("/lottie-to-mp4")({
  head: () =>
    landingHead(
      "/lottie-to-mp4",
      "Lottie to MP4 Converter, Free and Online | Popkorn",
      "Convert a Lottie JSON animation to MP4 video in your browser, at any length and up to 3x size. Change colors and timing first if you like. Free, no sign-up, nothing uploaded.",
      MP4_FAQ,
    ),
  component: LottieToMp4,
});

function LottieToMp4() {
  return (
    <Landing
      heading="Lottie to MP4 converter"
      lede="Turn a Lottie JSON file into an MP4 video for social posts, slides or a video editor. It runs in your browser, uploads nothing, and lets you adjust the animation first."
      faq={MP4_FAQ}
    >
      <LottieDropZone />

      <section className="mt-10 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          How to convert a Lottie to video
        </h2>
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            Drop your Lottie .json above. It opens in the Popkorn workspace and
            plays on the canvas.
          </li>
          <li>
            Optionally change it first: recolor, retime or remove layers on the
            canvas and timeline, or connect your AI agent from the Copilot panel
            and describe the change.
          </li>
          <li>
            Open Export, choose MP4, pick 1x, 2x or 3x size, and download the
            file. Export → Lottie (.json) saves the edited animation too.
          </li>
        </ol>
        <p>
          Popkorn renders every frame itself and encodes the video in your
          browser, so the result matches what you see in the workspace. Need a
          transparent background or an image that plays anywhere? Use the{" "}
          <Link to="/lottie-to-gif" className="underline">
            Lottie to GIF converter
          </Link>
          .
        </p>
        <p className="pt-2">
          <Link
            to="/docs/{-$section}"
            params={{ section: "importing" }}
            className="underline"
          >
            Read the Lottie import guide
          </Link>
        </p>
      </section>
    </Landing>
  );
}
