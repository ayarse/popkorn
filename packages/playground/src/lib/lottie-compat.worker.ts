import { convertPopkorn } from "@popkorn/converters";

export type CompatRequest = { id: number; source: string };
export type CompatReply = {
  id: number;
  warnings: string[];
  lottieBytes: number | null;
};

self.onmessage = (e: MessageEvent<CompatRequest>) => {
  const { id, source } = e.data;
  let reply: CompatReply = { id, warnings: [], lottieBytes: null };
  try {
    const { lottie, warnings } = convertPopkorn(source);
    reply = {
      id,
      warnings,
      lottieBytes: new TextEncoder().encode(JSON.stringify(lottie)).length,
    };
  } catch {}
  self.postMessage(reply);
};
