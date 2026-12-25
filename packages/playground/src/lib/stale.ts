/** Shown when a script file won't load, most often because a deploy replaced it. */
export const STALE_MESSAGE =
  "Part of Popkorn couldn't load, probably because the site was updated. Reload the page to update, then try again.";

/** A dynamic `import()` that fails with {@link STALE_MESSAGE}. */
export function loadChunk<T>(chunk: Promise<T>): Promise<T> {
  return chunk.catch(() => {
    throw new Error(STALE_MESSAGE);
  });
}
