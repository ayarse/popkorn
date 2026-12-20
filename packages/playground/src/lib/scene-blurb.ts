/** A scene's first non-author comment as one plain sentence-run, for page copy and meta descriptions. */
export function sceneBlurb(source: string): string {
  for (const [, body] of source.matchAll(/\/\*([\s\S]*?)\*\//g)) {
    const text = body
      .replace(/\s+/g, " ")
      .replace(/`/g, "")
      .replace(/ [—–] /g, ": ")
      .trim();
    if (text && !/^Author:/i.test(text))
      return /[.!?]$/.test(text) ? text : `${text}.`;
  }
  return "";
}

/** Clip to a meta-description length at a word boundary. */
export function clip(text: string, max = 155): string {
  if (text.length <= max) return text;
  return `${text.slice(0, text.lastIndexOf(" ", max - 1))}…`;
}
