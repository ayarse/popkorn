import { convertPopkorn } from "@popkorn/converters";
import { parse } from "@popkorn/parser";
import {
  buildSceneGraph,
  computeSceneDuration,
  sceneExportLength,
} from "@popkorn/player";

/** Replies with the scene's size as Lottie JSON, or null when it can't be worked out. */
self.onmessage = (e: MessageEvent<string>) => {
  let size: number | null = null;
  try {
    const ast = parse(e.data);
    const scene = buildSceneGraph(ast);
    const length = sceneExportLength(scene, ast.variables);
    // A scene driven only by input(time) is exported at a chosen length.
    const durationMs =
      length && !length.fixed && computeSceneDuration(scene) === 0
        ? length.suggestedMs
        : undefined;
    const { lottie } = convertPopkorn(e.data, { check: true, durationMs });
    size = new TextEncoder().encode(JSON.stringify(lottie)).length;
  } catch {}
  self.postMessage(size);
};
