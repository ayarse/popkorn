import { createFileRoute, Link } from "@tanstack/react-router";
import { GIF_FAQ } from "@/routes/-faq";
import { Landing, LottieDropZone, landingHead } from "@/routes/-landing";

export const Route = createFileRoute("/lottie-to-gif")({
  head: () =>
    landingHead(
      "/lottie-to-gif",
      "Lottie to GIF Converter with Transparent Background, Free | Popkorn",
      "Convert a Lottie JSON animation to a GIF in your browser. Keeps the transparent background, up to 50 fps and 3x size. Free, no sign-up, nothing uploaded.",
      GIF_FAQ,
    ),
  component: LottieToGif,
});

function LottieToGif() {
  return (
    <Landing
      heading="Lottie to GIF converter"
      lede="Turn a Lottie JSON file into an animated GIF for email, chat, slides or a README. It keeps a transparent background, runs in your browser, and uploads nothing."
      faq={GIF_FAQ}
    >
      <LottieDropZone />

      <section className="mt-10 space-y-3 text-sm text-muted-foreground">
        <h2 className="text-lg font-semibold text-foreground">
          How to convert a Lottie to a GIF
        </h2>
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            Drop your Lottie .json above. It opens in the Popkorn workspace and
            plays on the canvas.
          </li>
          <li>
            Change anything you need to first: colors, speed, or a background if
            you don't want transparency.
          </li>
          <li>
            Open Export, choose GIF, pick 1x, 2x or 3x size, and download the
            file.
          </li>
        </ol>

        <h2 className="pt-4 text-lg font-semibold text-foreground">
          What you get
        </h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            Up to 50 frames per second, the fastest speed browsers play GIFs at.
          </li>
          <li>
            Up to 256 colors chosen separately for every frame, with dithering
            to keep gradients smooth.
          </li>
          <li>A GIF that loops forever, with no watermark.</li>
        </ul>
        <p>
          GIF files get large quickly. If you are posting somewhere that plays
          video, use the{" "}
          <Link to="/lottie-to-mp4" className="underline">
            Lottie to MP4 converter
          </Link>{" "}
          instead.
        </p>
      </section>
    </Landing>
  );
}
