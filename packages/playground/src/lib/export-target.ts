export type ExportTarget = "lottie" | "popkorn";

const STORAGE_KEY = "popkorn:export-targets";
const MAX_ENTRIES = 64;

function readMap(): Record<string, ExportTarget> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Read a scene's saved export target (defaults to Lottie). */
export function readExportTarget(sceneKey: string): ExportTarget {
  const val = readMap()[sceneKey];
  return val === "popkorn" ? "popkorn" : "lottie";
}

/** Persist a scene's export target in workspace localStorage (never DSL syntax). */
export function writeExportTarget(
  sceneKey: string,
  target: ExportTarget,
): void {
  try {
    const map = readMap();
    delete map[sceneKey];
    map[sceneKey] = target;
    const keys = Object.keys(map);
    while (keys.length > MAX_ENTRIES) {
      const oldest = keys.shift();
      if (oldest) delete map[oldest];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // private mode / storage disabled
  }
}
