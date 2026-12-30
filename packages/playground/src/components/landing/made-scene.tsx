import { Link } from "@tanstack/react-router";
import type { Made } from "@/components/landing/made";
import { ScenePreview } from "@/components/scene-preview";

/** A bundled community scene over its prompt; `full` shows all of it instead of the opening sentence. */
export function MadeScene({
  id,
  title,
  prompt,
  model,
  aspect,
  load,
  full,
}: Made & { full?: boolean }) {
  return (
    <li>
      <Link
        to="/s/$id"
        params={{ id }}
        aria-label={title}
        className="block overflow-hidden rounded-xl border transition-colors hover:border-foreground/40"
      >
        <ScenePreview load={load} aspect={aspect} />
      </Link>
      <p className="mt-3 max-w-[70ch] text-pretty text-sm leading-relaxed">
        {(full ? prompt : prompt?.split(/(?<=\.) /)[0]) ?? title}
      </p>
      {model && <p className="mt-1 text-sm text-muted-foreground">{model}</p>}
    </li>
  );
}
