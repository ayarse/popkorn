import { convertPopkorn } from "@popkorn/converters";

/** Replies with the scene's size as Lottie JSON, or null when it can't be worked out. */
self.onmessage = (e: MessageEvent<string>) => {
  let size: number | null = null;
  try {
    const { lottie } = convertPopkorn(e.data, { check: true });
    size = new TextEncoder().encode(JSON.stringify(lottie)).length;
  } catch {}
  self.postMessage(size);
};
