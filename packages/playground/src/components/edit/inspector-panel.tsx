import type { PopkornPlayer, SceneNode } from "@popkorn/player";
import {
  ArrowDown,
  ArrowUp,
  BringToFront,
  ChevronRight,
  Group,
  type LucideIcon,
  Pencil,
  SendToBack,
  Trash2,
  Users,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { commitEdit } from "@/components/edit/commit";
import { type LayerAction, runLayerAction } from "@/components/edit/layer-ops";
import {
  ancestorKeys,
  countBySelector,
  findKey,
  nodeAtKey,
  ruleSelector,
  type Selection,
  selectionAt,
} from "@/components/edit/scene-keys";
import {
  cssString,
  GEOMETRY,
  keepUnit,
  lastValue,
  pickerColor,
  SHORTHAND_OF,
  stepNumber,
  varName,
} from "@/components/edit/values";
import { labelClass } from "@/components/ui/label";
import {
  describeRule,
  getDeclarations,
  type SourceEditResult,
  setDeclaration,
} from "@/lib/source-edits";
import { retimeAnimation } from "@/lib/timeline-edits";
import { cn } from "@/lib/utils";

type Decl = { property: string; value: string };
type Commit = (value: string | null, coalesceKey?: string) => void;

/** Reads and writes the selected rule's declarations; every write goes through `onEdit`. */
export function InspectorPanel({
  tabs,
  source,
  onEdit,
  player,
  sceneRoot,
  selection,
  onSelect,
}: {
  tabs: ReactNode;
  source: string;
  onEdit: (next: string, coalesceKey?: string) => void;
  player: PopkornPlayer | null;
  sceneRoot: SceneNode | null;
  selection: Selection | null;
  onSelect: (selection: Selection | null) => void;
}) {
  return (
    <div className="flex w-[360px] shrink-0 flex-col border-l border-border bg-popover text-popover-foreground">
      {tabs}
      {selection ? (
        <RuleInspector
          key={selection.selector}
          source={source}
          onEdit={onEdit}
          player={player}
          sceneRoot={sceneRoot}
          selection={selection}
          onSelect={onSelect}
        />
      ) : (
        <p className="p-4 text-[12px] text-muted-foreground">
          Click an element on the canvas to inspect it.
        </p>
      )}
    </div>
  );
}

function RuleInspector({
  source,
  onEdit,
  player,
  sceneRoot,
  selection,
  onSelect,
}: {
  source: string;
  onEdit: (next: string, coalesceKey?: string) => void;
  player: PopkornPlayer | null;
  sceneRoot: SceneNode | null;
  selection: Selection;
  onSelect: (selection: Selection | null) => void;
}) {
  const { selector } = selection;
  const base = selector.replace(/:state\(.*$/, "");
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const key =
    selection.key ??
    (sceneRoot && findKey(sceneRoot, (n) => n.id === selection.id));
  const node = sceneRoot && key ? nodeAtKey(sceneRoot, key) : null;
  const type = node?.shapeData?.type ?? "group";

  const decls: Decl[] = useMemo(
    () => getDeclarations(source, selector) ?? [],
    [source, selector],
  );
  const rootDecls: Decl[] = useMemo(
    () => getDeclarations(source, "root") ?? [],
    [source],
  );
  const info = useMemo(
    () => describeRule(source, selector),
    [source, selector],
  );
  const count = sceneRoot ? countBySelector(sceneRoot, base) : 1;
  const shared = count > 1 || info?.isSymbol || info?.hasRepeat;

  const animations = useMemo(
    () =>
      // sceneRoot marks a rebuild, after which the tracks are fresh.
      sceneRoot && player
        ? (player.getTimelineTracks().find((t) => t.nodeName === base)
            ?.animations ?? [])
        : [],
    [player, sceneRoot, base],
  );

  const apply = (r: SourceEditResult, what: string, coalesceKey?: string) =>
    commitEdit(r, {
      current: sourceRef.current,
      what,
      player,
      onEdit,
      coalesceKey,
    });

  // A field bound to `var(--x)` defined on root edits that custom property instead.
  const field = (property: string, opts: { color?: boolean } = {}) => {
    const raw = lastValue(decls, property);
    const v = raw && varName(raw);
    const rootValue = v ? lastValue(rootDecls, v) : undefined;
    const bound = v && rootValue !== undefined ? v : null;
    const sh = SHORTHAND_OF[property];
    const shValue = raw === undefined && sh ? lastValue(decls, sh) : undefined;
    const commit: Commit = (value, coalesceKey) =>
      apply(
        // Clearing a bound field unbinds this rule; the variable stays for its other users.
        bound && value !== null
          ? setDeclaration(sourceRef.current, "root", bound, value)
          : setDeclaration(sourceRef.current, selector, property, value),
        bound ?? property,
        coalesceKey && `${selector}:${property}:${coalesceKey}`,
      );
    return (
      <Field
        key={property}
        label={property}
        value={bound ? rootValue : raw}
        tag={bound ?? undefined}
        hint={shValue !== undefined ? `from ${sh}: ${shValue}` : undefined}
        color={opts.color}
        onCommit={commit}
      />
    );
  };

  const retime =
    (name: string, ruleSelector: string, which: "duration" | "delay") =>
    (value: string | null) => {
      const m = value && /^(-?[\d.]+)\s*(ms|s)?$/.exec(value.trim());
      if (!m) {
        toast.error(`Couldn't change ${which}`, {
          description: "Enter a time such as 300ms or 1.2s",
        });
        return;
      }
      const ms = Number(m[1]) * (m[2] === "s" ? 1000 : 1);
      apply(
        retimeAnimation(sourceRef.current, ruleSelector, name, {
          [which]: ms,
        }),
        which,
      );
    };

  const d = lastValue(decls, "d");
  const isText = type === "text" || lastValue(decls, "type") === "text";
  const content = lastValue(decls, "content");
  const quoted = content !== undefined && /^(["'])[\s\S]*\1$/.test(content);

  const [renaming, setRenaming] = useState<string | null>(null);
  const layer = (action: LayerAction) =>
    runLayerAction(
      { source: sourceRef.current, player, onEdit, onSelect },
      selection,
      action,
    );
  const isRoot = base === "root";
  const what = shared
    ? `${base}, used by ${count} element${count === 1 ? "" : "s"}`
    : base;

  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <header className="space-y-2 border-b border-border p-3">
        {key && sceneRoot && (
          <nav aria-label="Ancestors" className="flex flex-wrap items-center">
            {ancestorKeys(key).map((k, i, all) => {
              const n = nodeAtKey(sceneRoot, k);
              if (!n) return null;
              const last = i === all.length - 1;
              return (
                <span key={k} className="flex items-center">
                  {i > 0 && (
                    <ChevronRight className="size-3 text-muted-foreground/60" />
                  )}
                  <button
                    type="button"
                    aria-current={last ? "true" : undefined}
                    onClick={() => onSelect(selectionAt(sceneRoot, k))}
                    className={cn(
                      "rounded px-1 font-mono text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      last
                        ? "text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {ruleSelector(n)}
                  </button>
                </span>
              );
            })}
          </nav>
        )}
        <div className="flex items-baseline justify-between gap-2">
          {renaming !== null ? (
            <input
              // biome-ignore lint/a11y/noAutofocus: opened by the Rename button
              autoFocus
              aria-label={`New id for ${base}`}
              title="Enter renames, Escape cancels"
              value={renaming}
              spellCheck={false}
              onChange={(e) => setRenaming(e.target.value)}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (layer({ kind: "rename", id: renaming })) return;
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setRenaming(null);
                }
              }}
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background/60 px-2 font-mono text-[12px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          ) : (
            <h2 className="truncate font-mono text-[13px] font-semibold">
              {selector}
            </h2>
          )}
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {type}
          </span>
        </div>
        {shared && (
          <p className="flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1.5 text-[11px] text-amber-500">
            <Users className="size-3.5 shrink-0" />
            Editing {base}, used by {count} element{count === 1 ? "" : "s"}
          </p>
        )}
        {!isRoot && (
          <div role="toolbar" aria-label="Layer" className="flex gap-0.5">
            {base.startsWith("#") && (
              <LayerButton
                icon={Pencil}
                label={`Rename ${base}`}
                onClick={() => setRenaming(base.slice(1))}
              />
            )}
            <LayerButton
              icon={BringToFront}
              label="Bring to front"
              onClick={() => layer({ kind: "reorder", direction: "front" })}
            />
            <LayerButton
              icon={ArrowUp}
              label="Bring forward"
              keys="Meta+]"
              hint="⌘]"
              onClick={() => layer({ kind: "reorder", direction: "forward" })}
            />
            <LayerButton
              icon={ArrowDown}
              label="Send backward"
              keys="Meta+["
              hint="⌘["
              onClick={() => layer({ kind: "reorder", direction: "backward" })}
            />
            <LayerButton
              icon={SendToBack}
              label="Send to back"
              onClick={() => layer({ kind: "reorder", direction: "back" })}
            />
            <LayerButton
              icon={Group}
              label={`Group ${base}`}
              keys="Meta+G"
              hint="⌘G"
              onClick={() => layer({ kind: "group" })}
            />
            <LayerButton
              icon={Trash2}
              label={`Delete ${what}`}
              keys="Delete"
              hint="Delete"
              onClick={() => layer({ kind: "delete" })}
              className="ml-auto hover:text-destructive"
            />
          </div>
        )}
      </header>

      {isText && (
        <Section title="Text">
          <Field
            label="content"
            value={quoted ? content?.slice(1, -1) : content}
            plain
            autoFocus={selection.focus === "content"}
            // The focus request is spent once the field has taken it.
            onAutoFocus={() => onSelect({ ...selection, focus: undefined })}
            onCommit={(v) =>
              apply(
                setDeclaration(
                  sourceRef.current,
                  selector,
                  "content",
                  v !== null && (quoted || content === undefined)
                    ? cssString(v)
                    : v,
                ),
                "content",
              )
            }
          />
        </Section>
      )}

      <Section title="Paint">
        {field("fill", { color: true })}
        {field("stroke", { color: true })}
        {field("stroke-width")}
        {field("opacity")}
      </Section>

      {(GEOMETRY[type] || d !== undefined) && (
        <Section title="Geometry">
          {GEOMETRY[type]?.map((p) => field(p))}
          {d !== undefined && (
            <div className="grid grid-cols-[88px_1fr] items-center gap-2">
              <span className="text-[11px] text-muted-foreground">d</span>
              <span
                className="truncate font-mono text-[11px] text-muted-foreground"
                title={d}
              >
                {d}
              </span>
            </div>
          )}
        </Section>
      )}

      <Section title="Transform">
        {field("transform")}
        {field("transform-origin")}
      </Section>

      {animations.length > 0 && (
        <Section title="Animations">
          {animations.map((a) => (
            <div
              key={`${a.ruleSelector}/${a.name}`}
              className="space-y-1.5 rounded-md border border-border p-2"
            >
              <div className="truncate font-mono text-[12px]">
                {a.name}
                {a.state && (
                  <span className="text-muted-foreground">
                    {" "}
                    :state({a.state.state})
                  </span>
                )}
              </div>
              <Field
                label="duration"
                value={`${a.duration}ms`}
                onCommit={retime(a.name, a.ruleSelector, "duration")}
              />
              <Field
                label="delay"
                value={`${a.delay}ms`}
                onCommit={retime(a.name, a.ruleSelector, "delay")}
              />
            </div>
          ))}
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-b border-border p-3">
      <h3 className={labelClass}>{title}</h3>
      {children}
    </section>
  );
}

/** Commits on Enter or blur; Arrow keys step numbers (Shift ×10) keeping the unit. Empty removes. */
function Field({
  label,
  value,
  tag,
  hint,
  color,
  plain,
  autoFocus,
  onAutoFocus,
  onCommit,
}: {
  label: string;
  value: string | undefined;
  /** Free text: no unit carry-over, no arrow stepping. */
  plain?: boolean;
  /** Focus and select the text on mount. */
  autoFocus?: boolean;
  onAutoFocus?: () => void;
  /** The custom property this field edits through `var()`. */
  tag?: string;
  hint?: string;
  color?: boolean;
  onCommit: Commit;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    onAutoFocus?.();
  }, []);
  const [draft, setDraft] = useState<string | null>(null);
  const session = useRef(0);
  const shown = draft ?? value ?? "";
  const swatch = color && (value === undefined || pickerColor(value) !== null);

  const commit = (text: string) => {
    const v = text.trim();
    if (v === (value ?? "")) return;
    onCommit(v === "" ? null : plain ? v : keepUnit(v, value));
  };

  return (
    <div className="grid grid-cols-[88px_1fr] items-center gap-2">
      <label
        htmlFor={id}
        className="truncate text-[11px] text-muted-foreground"
        title={tag ? `${label} → ${tag}` : label}
      >
        {label}
      </label>
      <div className="flex min-w-0 items-center gap-1.5">
        {swatch && (
          <input
            type="color"
            aria-label={`${label} colour`}
            value={pickerColor(shown) ?? "#000000"}
            onFocus={() => session.current++}
            onChange={(e) => {
              setDraft(null);
              onCommit(e.target.value, `pick${session.current}`);
            }}
            className="size-6 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
        <input
          ref={inputRef}
          id={id}
          value={shown}
          placeholder={hint ?? "—"}
          title={hint}
          spellCheck={false}
          onFocus={() => {
            session.current++;
            setDraft(value ?? "");
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft !== null) commit(draft);
            setDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit(shown);
              setDraft(null);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft(value ?? "");
            } else if (
              !plain &&
              (e.key === "ArrowUp" || e.key === "ArrowDown")
            ) {
              const step =
                (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
              const next = stepNumber(shown, step);
              if (!next) return;
              e.preventDefault();
              setDraft(null);
              onCommit(next, `step${session.current}`);
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background/60 px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {tag && (
          <span
            className="shrink-0 rounded bg-secondary px-1 font-mono text-[10px] text-muted-foreground"
            title={`Edits ${tag} on root`}
          >
            {tag}
          </span>
        )}
      </div>
    </div>
  );
}

function LayerButton({
  icon: Icon,
  label,
  keys,
  hint,
  onClick,
  className,
}: {
  icon: LucideIcon;
  label: string;
  keys?: string;
  hint?: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-keyshortcuts={keys}
      title={hint ? `${label} (${hint})` : label}
      onClick={onClick}
      className={cn(
        "flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <Icon className="size-3.5" />
    </button>
  );
}
