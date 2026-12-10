export type ToolEvent = {
  name: string;
  args: Record<string, unknown>;
  result: string;
};

// A compact human label for a tool call, shown as a row in the activity log.
export function toolLabel(ev: ToolEvent): string {
  switch (ev.name) {
    case "get_outline":
      return "outline";
    case "read_rules": {
      const sel = ev.args.selectors;
      return Array.isArray(sel) ? `read ${sel.join(", ")}` : "read rules";
    }
    case "read_lines":
      return `read lines ${ev.args.start}–${ev.args.end}`;
    case "search":
      return `searched ${JSON.stringify(ev.args.query)}`;
    case "read_docs": {
      const sec = ev.args.sections;
      return Array.isArray(sec) && sec.length
        ? `read docs §${sec.map((s) => String(s).replace(/^§/, "")).join(", §")}`
        : "read guide";
    }
    case "read_example":
      return ev.args.name ? `read example ${ev.args.name}` : "listed examples";
    case "apply_edit":
      return "edited scene";
    case "rewrite_scene":
      return "rewrote scene";
    case "render_frames": {
      const t = ev.args.times;
      return Array.isArray(t)
        ? `rendered ${t.length} frames`
        : "rendered frames";
    }
    default:
      return ev.name;
  }
}
