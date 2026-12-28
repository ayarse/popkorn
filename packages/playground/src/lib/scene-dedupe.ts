import { parse, serialize } from "@popkorn/parser";

/**
 * Collapses a scene to its rendered meaning: minified, so comments, whitespace
 * and formatting differences all normalize away. Two sources with the same
 * normal form are the same scene.
 */
export function normalize(css: string): string {
  return serialize(parse(css), { minify: true });
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Minified source to its selectors and `property:value` declarations, with how often each occurs. */
const parts = (css: string): Map<string, number> => {
  const out = new Map<string, number>();
  for (const p of css.split(/[{};]/)) out.set(p, (out.get(p) ?? 0) + 1);
  return out;
};

/**
 * How much of two normalized scenes is the same, in [0, 1]: the declarations
 * they share, or everything outside one changed stretch, whichever is more.
 * The second catches a nudge inside one huge `path()`.
 */
export function similarity(a: string, b: string): number {
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length, 1);
  // Length prefilter: nothing near-identical differs in size by more than 10%.
  if (shorter / longer < 0.9) return 0;

  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < shorter - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;

  let shared = 0;
  const B = parts(b);
  for (const [p, n] of parts(a))
    shared += Math.min(n, B.get(p) ?? 0) * (p.length + 1);
  return Math.min(1, Math.max(start + end, shared) / longer);
}
