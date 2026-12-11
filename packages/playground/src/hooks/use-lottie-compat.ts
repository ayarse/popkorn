import { useEffect, useRef, useState } from "react";
import { bytes } from "@/lib/import-size";
import type { CompatReply, CompatRequest } from "@/lib/lottie-compat.worker";

export interface LottieCompat {
  warnings: string[];
  lottieBytes: number | null;
  popkornBytes: number;
}

const DEBOUNCE_MS = 350;

/** Live Lottie export check + side-by-side byte sizes, run in a worker. */
export function useLottieCompat(source: string): LottieCompat {
  const popkornBytes = bytes(source);
  const [state, setState] = useState<{
    warnings: string[];
    lottieBytes: number | null;
  }>({ warnings: [], lottieBytes: null });
  const workerRef = useRef<Worker | null>(null);
  const latestId = useRef(0);

  useEffect(() => {
    const worker = new Worker(
      new URL("../lib/lottie-compat.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = (e: MessageEvent<CompatReply>) => {
      if (e.data.id !== latestId.current) return;
      setState({ warnings: e.data.warnings, lottieBytes: e.data.lottieBytes });
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const id = ++latestId.current;
      workerRef.current?.postMessage({ id, source } satisfies CompatRequest);
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [source]);

  return {
    warnings: state.warnings,
    lottieBytes: state.lottieBytes,
    popkornBytes,
  };
}
