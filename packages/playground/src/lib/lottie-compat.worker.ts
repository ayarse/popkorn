import { convertPopkorn } from "@popkorn/converters";
import { parse } from "@popkorn/parser";
import {
  buildSceneGraph,
  computeSceneDuration,
  sceneExportLength,
} from "@popkorn/player";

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
    const ast = parse(source);
    const scene = buildSceneGraph(ast);
    const length = sceneExportLength(scene, ast.variables);
    // A scene driven only by input(time) is exported at a chosen length.
    const durationMs =
      length && !length.fixed && computeSceneDuration(scene) === 0
        ? length.suggestedMs
        : undefined;
    const { lottie, warnings } = convertPopkorn(source, { durationMs });
    reply = {
      id,
      warnings,
      lottieBytes: new TextEncoder().encode(JSON.stringify(lottie)).length,
    };
  } catch {}
  self.postMessage(reply);
};
