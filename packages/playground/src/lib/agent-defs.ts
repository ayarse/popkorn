import referenceMd from "../../../../.claude/skills/creating-popkorn-animations/reference.md?raw";
import skillMd from "../../../../.claude/skills/creating-popkorn-animations/SKILL.md?raw";

// The skill docs double as the repo's Claude skill, so they carry repo-only
// asides (source-file pointers, `examples/` paths) fenced in HTML comments.
// Strip those before they reach an agent, which can't open repo files.
const stripRepoOnly = (s: string): string =>
  s.replace(/<!-- repo-only -->[\s\S]*?<!-- \/repo-only -->/g, "");

// reference.md split on its `## N. Title` headings. Only the gotchas section
// rides in the prompt; the rest is fetched per section via read_docs.
type DocSection = { num: string; title: string; body: string };

const REFERENCE_SECTIONS: DocSection[] = stripRepoOnly(referenceMd)
  .split(/^(?=## )/m)
  .flatMap((chunk) => {
    const m = /^## (\d+)\. (.+)$/m.exec(chunk);
    return m && chunk.startsWith("## ")
      ? [{ num: m[1], title: m[2].trim(), body: chunk.trim() }]
      : [];
  });

const GOTCHAS = REFERENCE_SECTIONS.find((s) => /gotchas/i.test(s.title));

// One line per section with its `###` subheads, so the agent can pick the
// section a feature lives in without reading it.
const DOCS_INDEX = REFERENCE_SECTIONS.map((s) => {
  const subs = [...s.body.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim());
  return `§${s.num} ${s.title}${subs.length ? ` — ${subs.join(" · ")}` : ""}`;
}).join("\n");

// The core authoring guide: quick reference, the CSS-divergence gotchas, and
// the reference index.
const SKILL_DOCS = [
  stripRepoOnly(skillMd)
    .replace(/^---[\s\S]*?---\n/, "")
    .trim(),
  "",
  GOTCHAS?.body ?? "",
  "",
  "## Full reference index (read_docs with section numbers)",
  DOCS_INDEX,
].join("\n");

/** read_docs executor: the named reference sections verbatim, or the full
 * agent guide when none are given. Accepts "12", "§12", or a title fragment. */
export function readDocs(args: Record<string, unknown>): string {
  const wanted = Array.isArray(args.sections)
    ? args.sections.map((s) => String(s).trim()).filter(Boolean)
    : [];
  if (wanted.length === 0) return AGENT_GUIDE;
  const out: string[] = [];
  const missing: string[] = [];
  for (const w of wanted) {
    const key = w.replace(/^§\s*/, "").toLowerCase();
    const hit =
      REFERENCE_SECTIONS.find((s) => s.num === key.split(/[.\s]/)[0]) ??
      REFERENCE_SECTIONS.find((s) => s.title.toLowerCase().includes(key));
    if (!hit) missing.push(w);
    else if (!out.includes(hit.body)) out.push(hit.body);
  }
  if (out.length === 0) {
    return `Error: no reference section matches ${missing.join(", ")}. Sections:\n${DOCS_INDEX}`;
  }
  if (missing.length) out.push(`(No section matches ${missing.join(", ")}.)`);
  return out.join("\n\n");
}

// What a no-argument read_docs returns: working rules, then the authoring guide.
const AGENT_GUIDE = [
  "Knowledge:",
  "- Where Popkorn matches CSS, trust your CSS knowledge: @keyframes, the animation shorthand and longhands, easing functions, transform functions, colors, gradients, calc(), var(), :hover/:active, transition, filter, clip-path, offset-path, z-index, box-shadow, border-radius, mix-blend-mode all behave as in CSS.",
  "- Where it diverges, the guide below wins: no box model or layout (literal coordinates only), `type:` picks the shape, SVG-style geometry and paint props, fill/stroke default to none, fill-mode defaults to forwards. Unknown or misplaced properties parse fine and silently do nothing.",
  "- The guide below covers everyday authoring. Before using a feature it only mentions in passing (symbols, repeat, masks, motion paths, text, images, state machines, scrubbing, time scoping), call read_docs with its section numbers — several at once, once per run.",
  "",
  "Working:",
  "- Be fast: issue independent tool calls in parallel in one turn, and don't re-read after a successful edit. Edit results already report parse errors, new diagnostics (unknown properties with did-you-mean, missing @keyframes) and nodes whose placement moved, and render_frames reports Lottie export warnings when targeting Lottie; fix any they report.",
  "- Respect the export target (reported by get_outline; defaults to Lottie). When the target is Lottie, stay within features that export cleanly — avoid :hover/:active/:state()/@machine, transition, input() bindings, images, emoji, conic gradients, box-shadow, and filters beyond blur()/drop-shadow(). Offer interactivity (hover, click states, state machines, cursor bindings) only when the user asks or when the target is the Popkorn player.",
  '- If get_outline includes a Selected line, the user clicked that element on the canvas or in the timeline — requests like "this one" or "make this bigger" refer to that selector.',
  "- The user may edit the scene by hand between your turns (Edit mode or the source editor): ids, values and structure can change, so start each new request from get_outline rather than source you read in an earlier turn.",
  "- New scene from scratch: one rewrite_scene with the complete scene, art and motion. Stage first, palette as custom --props, every shape placed and painted. Structure for motion: anything whose transform animates gets a wrapper group carrying a static translate for placement, with the shape in local coords and its pivot at the origin (keyframes overwrite the whole transform each frame, so placement must not live in the animated channel).",
  "- Design original art for the request: choose your own subject, palette, and composition. Never add captions, labels, or title text unless the user asks for text.",
  "- Animate with craft, not defaults: pick the register from the subject (quiet for logos, icons, loaders, charts and anything serious or unclear; playful for characters, stickers and illustrations), cast one lead with quieter support, leave holds, deform soft shapes with `d` morphs and reveal with masks. Overshoot, squash and per-element variation belong to playful scenes only (see Motion craft in the guide).",
  "- If you have render_frames, look before you finish: after rewrite_scene and after any motion or layout edit, render the key poses and fix what you see. Parsing clean says nothing about how it looks.",
  "- Keep the stage transparent: no `background` on :root and no full-stage backdrop shape, unless the user asks for a background or the subject is inherently a scene (a sky, a room). The gallery examples all have backgrounds; don't copy that. Popkorn animations are embedded on other pages, where a transparent stage composites cleanly.",
  "- read_example is a syntax reference, not a template: consult one only when read_docs doesn't settle how to express a feature, and never carry over its subject, palette, caption text, or structure.",
  "- Changes to an existing scene: surgical apply_edit calls, each an exact, unique search string just long enough to be unique. Put related changes in one call's `edits`: only the combined result has to parse, so a wrapper's opening and closing braces can go in as two short edits. Use replace_all for a repeated literal (a color across a palette swap; the outline's Palette line lists them). rewrite_scene is only for a brand-new scene or a full rewrite.",
  "- Swapping a node's shape type: first find what carries its placement. Geometry props (x/y/cx/cy) are type-gated, so a rect placed by `x` loses it when it becomes a path. If @keyframes animate the node's transform, wrap the replacement: an outer group with a static translate, the inner shape in local coords with its pivot at the origin and a numeric (px) transform-origin.",
  "- Keyword/percent transform-origin resolves to (0,0) on paths and groups (no intrinsic box); use numeric px there. Keep every animation-* property intact.",
  "- Never modify @keyframes unless the request is about motion; the existing pivots and distances depend on the old shape's bounds.",
  "- A rejected edit returns the reason (non-unique match with line numbers, or the closest region to copy verbatim); fix it and retry.",
  "",
  "=== Popkorn authoring guide ===",
  "",
  SKILL_DOCS,
].join("\n");

// NOTE: kept short because MCP clients truncate long server instructions; a no-argument read_docs carries the rest.
export const MCP_INSTRUCTIONS = [
  "Popkorn workspace: these tools read and edit the animation that is live in the user's open usepopkorn.dev workspace tab. There are no local files; every tool acts on that scene.",
  "Popkorn is a CSS-shaped intermediate language for 2D vector animation that compiles to Lottie, MP4, GIF, or runs on the Popkorn player. It diverges from CSS where it matters (no box model or layout, `type:` picks the shape, fill/stroke default to none, unknown properties silently do nothing), so call read_docs with no arguments for the authoring guide before you write or edit a scene.",
  "- Call announce first with the user's request, and again with a one-line summary when you finish; the user sees both in their workspace panel.",
  '- Start with get_outline, then read only what you need with read_rules, search, or read_lines. If get_outline reports a Selected element, "this one" in the user\'s prompt refers to it.',
  "- Change an existing scene (including an imported Lottie or SVG) with apply_edit (several changes at once: its `edits` list); use rewrite_scene only for a new scene or a full rewrite.",
  "- Edit results report parse errors, new diagnostics, and nodes whose placement moved; render_frames reports Lottie export warnings when targeting Lottie. Fix what they report.",
  "- Export target defaults to Lottie (shown in get_outline). Stay within features that export cleanly to Lottie unless the user asks for interactivity or the target is the Popkorn player.",
  "- After rewrite_scene or any motion or layout edit, call render_frames and fix what you see. Parsing clean says nothing about how it looks.",
  "- Keep the stage transparent and add no caption text unless the user asks.",
  "- If a tool says the workspace tab is not connected, ask the user to open usepopkorn.dev and click Connect in the Copilot panel.",
].join("\n");

// Tools that only read the scene; everything else edits the live buffer.
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "announce",
  "get_outline",
  "read_rules",
  "read_lines",
  "search",
  "read_docs",
  "read_example",
  "render_frames",
]);

// ----------------------------------------------------------------------------
// Tool definitions, in the OpenAI function shape.
// ----------------------------------------------------------------------------

export type ToolDef = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};

/** A base64 image a tool hands back alongside its text (render_frames). */
export type ToolImage = { data: string; mimeType: string };

export type ToolOutput = { text: string; images?: ToolImage[] };

// NOTE: tool results are plain strings, so failure is sniffed from known
// error/rejection prefixes rather than a structured status.
const ERROR_PREFIXES = [
  "Error", // Error: …, Error running …
  "Edit rejected", // parse-failed edit/rewrite
  "Edit block", // applyEdits non-unique / no match
  "Search text", // apply_edit near-miss / non-unique diagnostic
  'Rule "', // read_rules: none of the requested rules exist
];

export function isToolError(result: string): boolean {
  return ERROR_PREFIXES.some((p) => result.startsWith(p));
}

export const TOOL_DEFS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "announce",
      description:
        "Show the user, in their workspace panel, what you are working on. Call it at the start of each request with `request` (the user's ask, in their own words, one sentence), and when you finish with `summary` (one line on what changed). Does not touch the scene.",
      parameters: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description: "The user's request, one sentence.",
          },
          summary: {
            type: "string",
            description: "What you changed, one line.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_outline",
      description:
        "Map of the live scene in the user's workspace tab: every top-level rule with its selector/at-rule header, line range, and a one-line summary, plus the active export target and currently selected element (if any). Start here to learn the scene without reading the whole source.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_rules",
      description:
        'Read the verbatim, line-numbered source of named top-level rules. Selectors must match outline headers exactly (e.g. "#ball", "@keyframes spin").',
      parameters: {
        type: "object",
        properties: {
          selectors: {
            type: "array",
            items: { type: "string" },
            description:
              "Top-level rule headers to read, exactly as shown in the outline.",
          },
        },
        required: ["selectors"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_lines",
      description:
        "Read a 1-indexed inclusive line range (line-numbered), clamped to the file and capped at 400 lines.",
      parameters: {
        type: "object",
        properties: {
          start: { type: "number", description: "First line (1-indexed)." },
          end: { type: "number", description: "Last line (inclusive)." },
        },
        required: ["start", "end"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description:
        "Find matching lines (with 2 lines of context each side). Plain substring by default; set isRegex to treat the query as a JS regex.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Text or regex to find." },
          isRegex: { type: "boolean", description: "Treat query as a regex." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_docs",
      description:
        'Read sections of the full Popkorn reference, verbatim. Pass every section you need in one call, by number from the index ("12") or title ("@keyframes"). With no sections, returns the core authoring guide.',
      parameters: {
        type: "object",
        properties: {
          sections: {
            type: "array",
            items: { type: "string" },
            description: 'Section numbers or titles, e.g. ["8", "12"].',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_example",
      description:
        "Read a curated gallery scene demonstrating idiomatic Popkorn. Call with no name to list every example with a one-line summary of the features it demonstrates — pick by that summary, since one scene often covers several features. Use as a syntax/capability reference when unsure how to express a feature — not as a template: never copy an example's subject, palette, or caption text into a new scene.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Example name to read, exactly as listed by a no-argument call. Omit to list.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_edit",
      description:
        "Replace an exact run of text in the scene. By default `search` must match the CURRENT scene verbatim and occur exactly once. Set replace_all to replace EVERY occurrence (needs ≥1 match) — use it for a repeated literal like a color across a palette swap. The result is parse-validated and only committed if it parses; it reports new diagnostics and moved nodes. Copy `search` from source you have seen. To make several changes, or one that only parses once every part is in (wrapping a block means adding its opening and closing brace), pass `edits` instead: they apply in order as one all-or-nothing change, each matching the text the previous ones left.",
      parameters: {
        type: "object",
        properties: {
          search: {
            type: "string",
            description: "Exact text to replace.",
          },
          replace: { type: "string", description: "Replacement text." },
          replace_all: {
            type: "boolean",
            description:
              "Replace every occurrence of `search` instead of requiring a single unique match.",
          },
          edits: {
            type: "array",
            description:
              "Several edits applied as one, instead of the top-level search/replace.",
            items: {
              type: "object",
              properties: {
                search: {
                  type: "string",
                  description: "Exact text to replace.",
                },
                replace: { type: "string", description: "Replacement text." },
                replace_all: {
                  type: "boolean",
                  description: "Replace every occurrence of this `search`.",
                },
              },
              required: ["search", "replace"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "rewrite_scene",
      description:
        "Replace the entire scene with new CSS. Parse-validated; only committed if it parses; reports diagnostics. Use for from-scratch scenes, not small edits.",
      parameters: {
        type: "object",
        properties: {
          css: {
            type: "string",
            description: "The complete new scene source.",
          },
        },
        required: ["css"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "render_frames",
      description:
        "Render the live scene paused at chosen times and return one contact-sheet image: frames left-to-right, top-to-bottom, each labelled with its time, transparent stage areas shown as a checkerboard. Call it after rewrite_scene and after any motion or layout edit, then fix what you see. Pick times at the poses that matter (rest, each motion extreme, a reveal, the loop seam) rather than even spacing; omit `times` for 6 evenly spaced frames over one loop. When targeting Lottie it also lists what the export would drop.",
      parameters: {
        type: "object",
        properties: {
          times: {
            type: "array",
            items: { type: "number" },
            description: "Seconds into the timeline, up to 12 frames.",
          },
          width: {
            type: "number",
            description: "Frame width in px, 160–480 (default 320).",
          },
        },
        additionalProperties: false,
      },
    },
  },
];
