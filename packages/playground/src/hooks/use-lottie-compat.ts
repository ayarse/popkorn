import { useEffect, useState } from "react";
import { bytes } from "@/lib/import-size";

export interface LottieCompat {
  lottieBytes: number | null;
  /** `lottieBytes` is still being worked out. */
  checking: boolean;
  popkornBytes: number;
}

/** Side-by-side byte sizes; the Lottie one is worked out in a worker, only while `active`. */
export function useLottieCompat(source: string, active: boolean): LottieCompat {
  const [state, setState] = useState<{
    checked: string;
    lottieBytes: number | null;
  } | null>(null);
  const fresh = state?.checked === source;

  useEffect(() => {
    if (!active || fresh) return;
    const worker = new Worker(
      new URL("../lib/lottie-compat.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = (e: MessageEvent<number | null>) =>
      setState({ checked: source, lottieBytes: e.data });
    worker.onerror = () => setState({ checked: source, lottieBytes: null });
    worker.postMessage(source);
    return () => worker.terminate();
  }, [source, active, fresh]);

  return {
    lottieBytes: fresh ? state.lottieBytes : null,
    checking: active && !fresh,
    popkornBytes: bytes(source),
  };
}
