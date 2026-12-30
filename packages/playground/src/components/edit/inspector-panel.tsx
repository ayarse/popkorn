import type { PopkornPlayer, SceneNode } from "@popkorn/player";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceBetween,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceBetween,
  ArrowDown,
  ArrowUp,
  Blend,
  BringToFront,
  ChevronDown,
  ChevronRight,
  Component,
  Copy,
  CornerUpLeft,
  Group,
  type LucideIcon,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  SendToBack,
  Timer,
  Trash2,
  Ungroup,
  Users,
} from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { parseColor, sceneColors } from "@/components/edit/color";
import { PaintRow, type Palette } from "@/components/edit/color-field";
import { commitEdit, type OnEdit } from "@/components/edit/commit";
import { EasingField } from "@/components/edit/easing-field";
import {
  claimedProps,
  ENUMS,
  GEOMETRY,
  otherDecls,
} from "@/components/edit/enums";
import {
  boxClass,
  type Commit,
  EnumField,
  type FieldModel,
  NumberField,
  Row,
  Section,
  TextField,
} from "@/components/edit/fields";
import {
  alignSelection,
  type LayerAction,
  runLayerAction,
  runSetAction,
  type SetAction,
} from "@/components/edit/layer-ops";
import { livePose } from "@/components/edit/live-values";
import {
  ancestorKeys,
  countNodes,
  findKey,
  nodeAtKey,
  ruleSelector,
  type Selection,
  selectionAt,
} from "@/components/edit/scene-keys";
import { type Alignment, toggleIn } from "@/components/edit/select-logic";
import {
  cssString,
  lastValue,
  parseNumber,
  SHORTHAND_OF,
  varName,
} from "@/components/edit/values";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatTimingFunction } from "@/lib/easing";
import {
  describeRule,
  type EditView,
  getDeclarations,
  inheritedDeclarations,
  nodeCustomProps,
  overriddenProps,
  parseTransformList,
  resetOverrides,
  ruleResolver,
  type SourceEditResult,
  setDeclarations,
  setTransformChannels,
  symbolDeclarations,
  symbolUsers,
  viewLabel,
  viewSelector,
} from "@/lib/source-edits";
import {
  declarationsAt,
  readAnimationTimingFunction,
  retimeAnimation,
  setAnimationTimingFunction,
} from "@/lib/timeline-edits";
import { cn } from "@/lib/utils";

type Decl = { property: string; value: string };
type Machine = { machine: string; states: string[]; initial: string };

const DEFAULT_VIEW: EditView = { kind: "default" };
type Model = FieldModel & { bound: string | null; commitRule: Commit };

const STAGE: Selection = { selector: "root", id: "root", key: null };

/** In-field labels for geometry and text numbers. */
const SHORT: Record<string, ReactNode> = {
  x: "X",
  y: "Y",
  width: "W",
  height: "H",
  cx: "X",
  cy: "Y",
  r: "R",
  rx: "RX",
  ry: "RY",
  "outer-radius": "R",
  "inner-radius": "r",
  sides: "#",
  rotation: <RotateCw className="size-3" />,
  "font-size": "Sz",
  "line-height": "LH",
  "z-index": "Z",
};

/** Unit for a value typed into an empty geometry field (px otherwise). */
const UNIT_OF: Record<string, string> = { sides: "", rotation: "deg" };

/** Paint types whose fill-rule matters (docs: Fill Rule). */
const WINDING = new Set(["path", "star", "polygon"]);

/** Reads and writes the selected rule's declarations (`:root` when nothing is selected); every write goes through `onEdit`. */
export function InspectorPanel({
  tabs,
  source,
  onEdit,
  keyTime = null,
  player,
  sceneRoot,
  selection,
  selected = selection ? [selection] : [],
  onSelect,
  onSelectMany = () => {},
  view = DEFAULT_VIEW,
  onView = () => {},
  machines = [],
}: {
  tabs: ReactNode;
  source: string;
  onEdit: OnEdit;
  /** Playhead time (ms) whose keyed values show, with auto-key on. */
  keyTime?: number | null;
  player: PopkornPlayer | null;
  sceneRoot: SceneNode | null;
  selection: Selection | null;
  /** The whole selection, primary last; more than one shows the set panel. */
  selected?: Selection[];
  onSelect: (selection: Selection | null) => void;
  onSelectMany?: (selected: Selection[]) => void;
  /** Which state edits go to and the canvas shows. */
  view?: EditView;
  onView?: (view: EditView) => void;
  machines?: Machine[];
}) {
  const sel = selection ?? STAGE;
  return (
    <div
      data-tour="inspector"
      className="flex w-[360px] shrink-0 flex-col border-l border-border bg-popover text-popover-foreground"
    >
      {tabs}
      {selected.length > 1 ? (
        <SetInspector
          source={source}
          onEdit={onEdit}
          player={player}
          sceneRoot={sceneRoot}
          selected={selected}
          onSelect={onSelect}
          onSelectMany={onSelectMany}
          lockedState={view.kind === "default" ? null : viewLabel(view)}
        />
      ) : (
        <RuleInspector
          key={selection ? `${sel.selector}|${sel.symbol ?? ""}` : ""}
          source={source}
          onEdit={onEdit}
          keyTime={keyTime}
          player={player}
          sceneRoot={sceneRoot}
          selection={sel}
          isStageView={!selection}
          onSelect={onSelect}
          onSelectMany={onSelectMany}
          view={view}
          onView={onView}
          machines={machines}
        />
      )}
    </div>
  );
}

const ALIGN: { how: Alignment; icon: LucideIcon; label: string }[] = [
  { how: "left", icon: AlignStartVertical, label: "Align left edges" },
  { how: "center", icon: AlignCenterVertical, label: "Align centres across" },
  { how: "right", icon: AlignEndVertical, label: "Align right edges" },
  { how: "top", icon: AlignStartHorizontal, label: "Align top edges" },
  { how: "middle", icon: AlignCenterHorizontal, label: "Align centres down" },
  { how: "bottom", icon: AlignEndHorizontal, label: "Align bottom edges" },
  {
    how: "distribute-x",
    icon: AlignHorizontalSpaceBetween,
    label: "Equal gaps across",
  },
  {
    how: "distribute-y",
    icon: AlignVerticalSpaceBetween,
    label: "Equal gaps down",
  },
];

// NOTE: no field editing for a set; mixed-value fields (one value shown as "mixed", written to every rule) would go here.
/** Several selected layers: their ids and the layer actions that work on a set. */
function SetInspector({
  source,
  onEdit,
  player,
  sceneRoot,
  selected,
  onSelect,
  onSelectMany,
  lockedState,
}: {
  source: string;
  onEdit: OnEdit;
  player: PopkornPlayer | null;
  sceneRoot: SceneNode | null;
  selected: Selection[];
  onSelect: (selection: Selection | null) => void;
  onSelectMany: (selected: Selection[]) => void;
  /** The picked non-default state, in which nothing moves. */
  lockedState: string | null;
}) {
  const run = (kind: SetAction) =>
    runSetAction(
      { source, player, onEdit, onSelect, onSelectMany },
      selected,
      kind,
    );
  const single = "Works on one layer at a time; select one";
  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <header className="space-y-2 border-b border-border p-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[13px] font-semibold">
            {selected.length} layers
          </h2>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            selection
          </span>
        </div>
        <div role="toolbar" aria-label="Layers" className="flex gap-0.5">
          <IconButton
            icon={BringToFront}
            label="Bring to front"
            disabled={single}
            onClick={() => {}}
          />
          <IconButton
            icon={ArrowUp}
            label="Bring forward"
            disabled={single}
            onClick={() => {}}
          />
          <IconButton
            icon={ArrowDown}
            label="Send backward"
            disabled={single}
            onClick={() => {}}
          />
          <IconButton
            icon={SendToBack}
            label="Send to back"
            disabled={single}
            onClick={() => {}}
          />
          <IconButton
            icon={Group}
            label="Group the selection"
            keys="Meta+G"
            hint="⌘G"
            onClick={() => run("group")}
          />
          <IconButton
            icon={Copy}
            label="Duplicate the selection"
            onClick={() => run("duplicate")}
          />
          <IconButton
            icon={Trash2}
            label={`Delete ${selected.length} layers`}
            keys="Delete"
            hint="Delete"
            onClick={() => run("delete")}
            className="ml-auto hover:text-destructive"
          />
        </div>
        <div role="toolbar" aria-label="Align" className="flex gap-0.5">
          {ALIGN.map(({ how, icon, label }) => (
            <IconButton
              key={how}
              icon={icon}
              label={label}
              disabled={
                lockedState
                  ? `State is ${lockedState}; set it to Default to move layers`
                  : how.startsWith("distribute") && selected.length < 3
                    ? "Select three or more layers"
                    : undefined
              }
              onClick={() => {
                if (sceneRoot)
                  alignSelection(
                    { source, player, onEdit, onSelect },
                    sceneRoot,
                    selected,
                    how,
                  );
              }}
            />
          ))}
        </div>
      </header>
      <Section title="Selected">
        <ul className="space-y-0.5">
          {selected.map((s, i) => (
            <li key={s.key ?? `${s.selector}:${i}`}>
              <button
                type="button"
                title="Click to select only this layer; Shift or Cmd/Ctrl-click removes it from the selection"
                aria-current={i === selected.length - 1 ? "true" : undefined}
                onClick={(e) =>
                  e.shiftKey || e.metaKey || e.ctrlKey
                    ? onSelectMany(toggleIn(selected, s))
                    : onSelect(s)
                }
                className="w-full truncate rounded px-1.5 py-1 text-left font-mono text-[12px] text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current]:text-foreground"
              >
                {s.selector}
              </button>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

/** `source` with an empty `:root` rule in front, for a first stage edit. */
const withRoot = (source: string) =>
  `:root {\n}\n${source.trim() ? `\n${source}` : ""}`;

/** The rotate channel of a plain transform list; null when it can't be edited as a number. */
function rotationOf(transform: string | undefined): number | null {
  if (transform === undefined) return 0;
  const fns = parseTransformList(transform);
  if (!fns) return null;
  const f = [...fns]
    .reverse()
    .find((f) => f.name === "rotate" || f.name === "matrix");
  if (!f) return 0;
  const p = f.name === "rotate" ? parseNumber(f.args[0]) : null;
  return p && (p.unit === "" || p.unit === "deg") ? p.n : null;
}

function RuleInspector({
  source,
  onEdit,
  keyTime,
  player,
  sceneRoot,
  selection,
  isStageView,
  onSelect,
  onSelectMany,
  view,
  onView,
  machines,
}: {
  source: string;
  onEdit: OnEdit;
  keyTime: number | null;
  player: PopkornPlayer | null;
  sceneRoot: SceneNode | null;
  selection: Selection;
  isStageView: boolean;
  onSelect: (selection: Selection | null) => void;
  onSelectMany: (selected: Selection[]) => void;
  view: EditView;
  onView: (view: EditView) => void;
  machines: Machine[];
}) {
  const { selector, symbol } = selection;
  // The node's label, its rule (a repeat copy or symbol part maps to the rule that draws it), and the block edits go to.
  const nodeBase = selector.replace(/:state\(.*$/, "");
  const resolve = useMemo(() => ruleResolver(source), [source]);
  const base = resolve(nodeBase);
  const isStage = base === "root";
  const editBase = symbol ? `@${symbol}` : base;
  const target = isStage
    ? selector
    : view.kind !== "default"
      ? viewSelector(editBase, view)
      : editBase + selector.slice(nodeBase.length);
  const inState = target !== editBase;
  const sourceRef = useRef(source);
  sourceRef.current = source;

  const key =
    selection.key ??
    (sceneRoot && findKey(sceneRoot, (n) => n.id === selection.id));
  const node = sceneRoot && key ? nodeAtKey(sceneRoot, key) : null;
  const type = node?.shapeData?.type ?? "group";

  const ruleDecls = useMemo(
    () =>
      // NOTE: a repeat copy or symbol part shows static values: auto-key keys only a node's own rule.
      keyTime === null || target !== base || nodeBase !== base
        ? getDeclarations(source, target)
        : declarationsAt(
            source,
            target,
            keyTime,
            node ? livePose(node as SceneNode) : undefined,
          ),
    [source, target, base, nodeBase, keyTime, node],
  );
  const hasRule = ruleDecls !== null;
  const own: Decl[] = ruleDecls ?? [];
  const baseDecls = useMemo(
    () => (isStage ? [] : (getDeclarations(source, editBase) ?? [])),
    [source, editBase, isStage],
  );
  const useName = lastValue(baseDecls, "use")?.trim();
  // What shows through where this block sets nothing: the symbol chain, then (in a state) the default rule and the symbol's own block for it.
  const below = useMemo(() => {
    const sym = useName ? symbolDeclarations(source, useName) : [];
    // `use` and `repeat` describe the element, not a look, so a state block never takes them.
    return inState
      ? [
          ...sym,
          ...baseDecls,
          ...inheritedDeclarations(source, target).map((d) => ({
            property: d.property,
            value: source.slice(d.valueSpan.start, d.valueSpan.end),
          })),
        ].filter((d) => d.property !== "use" && d.property !== "repeat")
      : sym;
  }, [source, useName, inState, baseDecls, target]);
  const decls: Decl[] = useMemo(() => [...below, ...own], [below, own]);
  const marked = useMemo(
    () =>
      inState
        ? new Set(own.map((d) => d.property))
        : overriddenProps(own, below),
    [inState, own, below],
  );
  const markLabel = inState
    ? `set in ${view.kind === "default" ? target.slice(editBase.length) : viewLabel(view)}`
    : `overrides symbol ${useName}`;
  const rootDecls: Decl[] = useMemo(
    () => getDeclarations(source, "root") ?? [],
    [source],
  );
  const shadowing = useMemo(() => nodeCustomProps(source), [source]);
  const palette: Palette = useMemo(
    () => sceneColors(source, rootDecls),
    [source, rootDecls],
  );
  const info = useMemo(() => describeRule(source, base), [source, base]);
  const count =
    sceneRoot && !isStage
      ? countNodes(sceneRoot, (n) => resolve(ruleSelector(n)) === base)
      : 1;
  const repeat = lastValue(baseDecls, "repeat");
  const usedBy = useMemo(() => {
    if (!symbol || !sceneRoot) return 0;
    const users = new Set(symbolUsers(source, symbol));
    return countNodes(sceneRoot, (n) => users.has(resolve(ruleSelector(n))));
  }, [symbol, sceneRoot, source, resolve]);
  // Instances and repeats get their own header lines; a class or a symbol part keeps the shared-rule notice.
  const shared =
    !symbol &&
    !useName &&
    repeat === undefined &&
    (count > 1 || info?.isSymbol || info?.hasRepeat);

  const animations = useMemo(
    () =>
      // sceneRoot marks a rebuild, after which the tracks are fresh.
      sceneRoot && player
        ? (player.getTimelineTracks().find((t) => t.nodeName === nodeBase)
            ?.animations ?? [])
        : [],
    [player, sceneRoot, nodeBase],
  );

  const apply = (
    r: SourceEditResult,
    what: string,
    coalesceKey?: string,
    wrote?: string[],
  ) =>
    commitEdit(r, {
      current: sourceRef.current,
      what,
      player,
      onEdit,
      coalesceKey,
      wrote,
    });

  /** One validated write to `sel`; a stage edit with no `:root` rule creates it. */
  const write = (
    sel: string,
    entries: Record<string, string | null>,
    what: string,
    coalesceKey?: string,
  ) => {
    let src = sourceRef.current;
    if (sel === "root" && getDeclarations(src, "root") === null) {
      if (Object.values(entries).every((v) => v === null)) return;
      src = withRoot(src);
    }
    apply(
      setDeclarations(src, sel, entries),
      what,
      coalesceKey && `${target}:${what}:${coalesceKey}`,
      sel === base ? Object.keys(entries) : undefined,
    );
  };

  // A field bound to `var(--x)` defined only on root edits that custom property instead.
  const model = (property: string, writeAs = property): Model => {
    const raw = lastValue(decls, property);
    const v = raw && varName(raw);
    const rootValue = v ? lastValue(rootDecls, v) : undefined;
    const bound =
      v && rootValue !== undefined && !shadowing.has(v) && !isStage ? v : null;
    const sh = SHORTHAND_OF[property];
    const shValue = raw === undefined && sh ? lastValue(decls, sh) : undefined;
    const commitRule: Commit = (value, k) =>
      write(
        target,
        { [raw === undefined ? writeAs : property]: value },
        property,
        k,
      );
    return {
      property,
      value: bound ? rootValue : raw,
      tag: bound ?? undefined,
      hint: shValue !== undefined ? `from ${sh}: ${shValue}` : undefined,
      override: marked.has(property)
        ? {
            label: markLabel,
            reset: () => write(target, { [property]: null }, property),
          }
        : undefined,
      bound,
      commitRule,
      // Clearing a bound field unbinds this rule; the variable stays for its other users.
      commit: (value, k) =>
        bound && value !== null
          ? write("root", { [bound]: value }, bound, k)
          : commitRule(value, k),
    };
  };

  const num = (property: string, unit = "px") => (
    <NumberField
      key={property}
      model={model(property)}
      label={SHORT[property] ?? property.slice(0, 2)}
      unit={unit}
    />
  );
  const pick = (property: string, label: string, fallback?: string) => (
    <EnumField
      key={property}
      model={model(property)}
      spec={
        fallback === undefined
          ? ENUMS[property]
          : { ...ENUMS[property], fallback }
      }
      label={label}
    />
  );
  const pairs = (nodes: ReactNode[]) =>
    nodes.reduce<ReactNode[]>((rows, n, i) => {
      if (i % 2 === 0)
        rows.push(
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional in a fixed layout
          <Row key={i}>
            {n}
            {nodes[i + 1]}
          </Row>,
        );
      return rows;
    }, []);

  /** Section header add/remove for a paint; remove drops the declaration (or a shorthand-set one, via `none`). */
  const paintAction = (
    m: Model,
    label: string,
    add: Record<string, string | null>,
  ) => {
    const on = m.value !== undefined && m.value !== "none";
    const shorthandOnly = m.value === undefined && m.hint;
    // A paint that shows through from the symbol or the default state is hidden here with `none`.
    const inherited = on && lastValue(own, m.property) === undefined;
    return on || shorthandOnly ? (
      <IconButton
        icon={Minus}
        label={`Remove ${label}`}
        onClick={() =>
          shorthandOnly || inherited ? m.commitRule("none") : m.commitRule(null)
        }
      />
    ) : (
      <IconButton
        icon={Plus}
        label={`Add ${label}`}
        onClick={() => write(target, add, m.property)}
      />
    );
  };
  const paint = (m: Model, label: string) =>
    m.value !== undefined && m.value !== "none" ? (
      <PaintRow
        model={m}
        label={label}
        bound={m.bound}
        commitRule={m.commitRule}
        palette={palette}
        gradients={!isStage}
      />
    ) : null;

  const retime =
    (name: string, ruleSelector: string, which: "duration" | "delay"): Commit =>
    (value, k) => {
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
        k && `${ruleSelector}:${name}:${which}:${k}`,
      );
    };

  const isText = type === "text" || lastValue(decls, "type") === "text";
  const content = lastValue(decls, "content");
  const quoted = content !== undefined && /^(["'])[\s\S]*\1$/.test(content);
  const has = (p: string) => lastValue(decls, p) !== undefined;
  const hasAnim = decls.some((d) => d.property.startsWith("animation"));
  // Unset longhands show what the parsed animation uses (Figma's "mixed" when several share the rule).
  const ownAnims = animations.filter((a) => a.ruleSelector === selector);
  const animFallback = (get: (a: (typeof ownAnims)[number]) => string) =>
    ownAnims.length === 1
      ? get(ownAnims[0])
      : ownAnims.length > 1
        ? "mixed"
        : undefined;

  const fill = model("fill", isStage ? "background" : "fill");
  const stroke = model("stroke");
  const strokeOn = stroke.value !== undefined && stroke.value !== "none";
  const transform = model("transform");
  const rotation = rotationOf(transform.value);
  const others = otherDecls(decls, claimedProps({ type, isText, isStage }));
  const vars = isStage ? others.filter((d) => d.property.startsWith("--")) : [];
  const rest = isStage
    ? others.filter((d) => !d.property.startsWith("--"))
    : others;
  const looseRow = (d: Decl) => {
    const m = model(d.property);
    return parseColor(m.value ?? "") ? (
      <div
        key={d.property}
        className="grid grid-cols-[84px_1fr] items-center gap-2"
      >
        <span
          className="truncate font-mono text-[11px] text-muted-foreground"
          title={d.property}
        >
          {d.property}
        </span>
        <PaintRow
          model={m}
          label={d.property}
          bound={m.bound}
          commitRule={m.commitRule}
          palette={{
            ...palette,
            vars: palette.vars.filter((v) => v.name !== d.property),
          }}
        />
      </div>
    ) : (
      <TextField key={d.property} model={m} />
    );
  };

  const [renaming, setRenaming] = useState<string | null>(null);
  const layer = (action: LayerAction) =>
    runLayerAction(
      { source: sourceRef.current, player, onEdit, onSelect, onSelectMany },
      { ...selection, selector: base },
      action,
    );
  const what =
    count > 1 || shared
      ? `${base}, used by ${count} element${count === 1 ? "" : "s"}`
      : base;

  /** Writes `repeat` (kept at 1 so the field stays) and keeps a copy selected, since the copies' ids change with the count. */
  const setCount = (v: string | null, k?: string) => {
    const n = v === null ? 1 : Number(v);
    if (!Number.isInteger(n) || n < 1) {
      toast.error("Couldn't change the count", {
        description: "Enter a whole number of 1 or more",
      });
      return;
    }
    const was = Number(repeat);
    const stem =
      Number.isInteger(was) && was > 1
        ? selection.id.replace(/-\d+$/, "")
        : selection.id;
    const id = n > 1 ? `${stem}-1` : stem;
    if (
      apply(
        setDeclarations(sourceRef.current, base, { repeat: String(n) }),
        "count",
        k && `${base}:count:${k}`,
      )
    )
      onSelect({ selector: `#${id}`, id, key: null });
  };

  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <header className="space-y-2 border-b border-border p-3">
        {!isStageView && key && sceneRoot && (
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
              {isStageView ? "Scene" : symbol ? `@define ${symbol}` : selector}
            </h2>
          )}
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {isStage ? ":root" : type}
          </span>
        </div>
        {isStageView && (
          <p className="text-[11px] text-muted-foreground">
            {hasRule
              ? "Nothing selected: editing the stage. Click an element to inspect it."
              : "No :root rule yet; the first edit here adds one."}
          </p>
        )}
        {symbol && (
          <div className={SYMBOL_BOX}>
            <p className="flex items-center gap-1.5">
              <Component className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                Symbol <code>{symbol}</code> · used by {usedBy} element
                {usedBy === 1 ? "" : "s"}. Edits change every instance.
              </span>
            </p>
            <div className="flex gap-1">
              <SmallButton
                icon={CornerUpLeft}
                onClick={() => onSelect({ ...selection, symbol: undefined })}
              >
                Back to {nodeBase}
              </SmallButton>
            </div>
          </div>
        )}
        {!symbol && useName && !isStage && (
          <div className={SYMBOL_BOX}>
            <p className="flex items-center gap-1.5">
              <Component className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                Instance of <code>{useName}</code>
              </span>
            </p>
            <div className="flex gap-1">
              <SmallButton
                icon={Component}
                onClick={() => onSelect({ ...selection, symbol: useName })}
              >
                Go to symbol
              </SmallButton>
              <SmallButton
                icon={RotateCcw}
                disabled={
                  overriddenProps(
                    baseDecls,
                    symbolDeclarations(source, useName),
                  ).size === 0
                    ? "Nothing on this instance overrides the symbol"
                    : undefined
                }
                onClick={() =>
                  apply(resetOverrides(sourceRef.current, base), "overrides")
                }
              >
                Reset overrides
              </SmallButton>
            </div>
          </div>
        )}
        {!symbol && repeat !== undefined && !isStage && (
          <div className="space-y-1.5 rounded-md border border-border bg-secondary/40 px-2 py-1.5 text-[11px] text-muted-foreground">
            <p>
              <span className="text-foreground">
                {count} {count === 1 ? "copy" : "copies"} of {base}
              </span>
              . Edits change every copy. To style one copy, add a rule for its
              id (such as {nodeBase}) in the code.
            </p>
            <div className="w-28">
              <NumberField
                model={{
                  property: "repeat",
                  value: repeat,
                  commit: setCount,
                }}
                label="#"
                name="Count (repeat)"
                min={1}
              />
            </div>
          </div>
        )}
        {shared && (
          <p className="flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1.5 text-[11px] text-amber-500">
            <Users className="size-3.5 shrink-0" />
            Editing {base}, used by {count} element{count === 1 ? "" : "s"}
          </p>
        )}
        {!isStage && !symbol && (
          <div role="toolbar" aria-label="Layer" className="flex gap-0.5">
            {base.startsWith("#") && (
              <IconButton
                icon={Pencil}
                label={`Rename ${base}`}
                onClick={() => setRenaming(base.slice(1))}
              />
            )}
            <IconButton
              icon={BringToFront}
              label="Bring to front"
              onClick={() => layer({ kind: "reorder", direction: "front" })}
            />
            <IconButton
              icon={ArrowUp}
              label="Bring forward"
              keys="Meta+]"
              hint="⌘]"
              onClick={() => layer({ kind: "reorder", direction: "forward" })}
            />
            <IconButton
              icon={ArrowDown}
              label="Send backward"
              keys="Meta+["
              hint="⌘["
              onClick={() => layer({ kind: "reorder", direction: "backward" })}
            />
            <IconButton
              icon={SendToBack}
              label="Send to back"
              onClick={() => layer({ kind: "reorder", direction: "back" })}
            />
            <IconButton
              icon={Group}
              label={`Group ${base}`}
              keys="Meta+G"
              hint="⌘G"
              onClick={() => layer({ kind: "group" })}
            />
            {type === "group" && (
              <IconButton
                icon={Ungroup}
                label={`Ungroup ${base}`}
                keys="Meta+Shift+G"
                hint="⇧⌘G"
                onClick={() => layer({ kind: "ungroup" })}
              />
            )}
            <IconButton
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

      {(machines.length > 0 || !isStage) && (
        <Section title="State">
          {!isStage && (
            <Picker
              label="Element"
              value={
                view.kind === "hover" || view.kind === "active"
                  ? view.kind
                  : "default"
              }
              options={(["default", "hover", "active"] as const).map((k) => ({
                value: k,
                label: viewLabel({ kind: k, key: "" } as EditView),
                styled:
                  k !== "default" &&
                  getDeclarations(source, `${editBase}:${k}`) !== null,
              }))}
              disabled={key ? undefined : "This element isn't on the canvas"}
              onChange={(v) =>
                onView(
                  v === "hover" || v === "active"
                    ? { kind: v, key: key as string }
                    : DEFAULT_VIEW,
                )
              }
            />
          )}
          {machines.map((m) => (
            <Picker
              key={m.machine}
              label={m.machine}
              value={
                view.kind === "machine" && view.machine === m.machine
                  ? `s:${view.state}`
                  : "default"
              }
              options={[
                { value: "default", label: "Default" },
                ...m.states.map((st) => ({
                  value: `s:${st}`,
                  label: st === m.initial ? `${st} (initial)` : st,
                  styled:
                    !isStage &&
                    getDeclarations(
                      source,
                      viewSelector(editBase, {
                        kind: "machine",
                        machine: m.machine,
                        state: st,
                      }),
                    ) !== null,
                })),
              ]}
              onChange={(v) =>
                onView(
                  v.startsWith("s:")
                    ? { kind: "machine", machine: m.machine, state: v.slice(2) }
                    : DEFAULT_VIEW,
                )
              }
            />
          ))}
          {view.kind !== "default" && (
            <p className="text-[10px] text-muted-foreground">
              {isStage
                ? `Showing ${viewLabel(view)}. Select an element to edit its look in this state.`
                : `Edits go to ${target}. Values set here are marked; canvas moves are off until State is Default.`}
            </p>
          )}
        </Section>
      )}

      {isStage ? (
        <>
          <Section title="Stage">
            {pairs([
              num("width"),
              num("height"),
              <NumberField
                key="duration"
                model={model("duration")}
                label={<Timer className="size-3" />}
                name="duration"
                unit="ms"
              />,
              pick("overflow", "Clip"),
            ])}
          </Section>
          <Section
            title="Background"
            action={paintAction(fill, "background", { background: "#ffffff" })}
          >
            {paint(fill, "background")}
          </Section>
          {vars.length > 0 && (
            <Section title="Variables">{vars.map(looseRow)}</Section>
          )}
        </>
      ) : (
        <>
          {isText && (
            <Section title="Text">
              <TextField
                model={{
                  ...model("content"),
                  value: quoted ? content?.slice(1, -1) : content,
                  commit: (v) =>
                    write(
                      target,
                      {
                        content:
                          v !== null && (quoted || content === undefined)
                            ? cssString(v)
                            : v,
                      },
                      "content",
                    ),
                }}
                plain
                autoFocus={selection.focus === "content"}
                // The focus request is spent once the field has taken it.
                onAutoFocus={() => onSelect({ ...selection, focus: undefined })}
              />
              <TextField model={model("font-family")} label="font" plain />
              {pairs([
                num("font-size"),
                num("line-height", ""),
                pick("font-weight", "Wt"),
                pick("font-style", "St"),
                has("text-align") && !has("text-anchor")
                  ? pick("text-align", "Al")
                  : pick("text-anchor", "Al"),
                pick("text-transform", "Aa"),
                ...(has("text-align") && has("text-anchor")
                  ? [pick("text-align", "Al")]
                  : []),
              ])}
            </Section>
          )}

          <Section title="Layout">
            {pairs((GEOMETRY[type] ?? []).map((p) => num(p, UNIT_OF[p])))}
            {pairs([
              rotation !== null ? (
                <NumberField
                  key="rotation"
                  model={{
                    property: "rotation",
                    value: `${rotation}deg`,
                    commit: (v, k) => {
                      const n = v === null ? 0 : Number.parseFloat(v);
                      const next =
                        Number.isFinite(n) &&
                        setTransformChannels(transform.value ?? "none", {
                          rotate: n,
                        });
                      if (next) transform.commit(next, k);
                    },
                  }}
                  label={<RotateCw className="size-3" />}
                  name="rotation (transform rotate)"
                />
              ) : null,
            ])}
            {(type === "path" || has("d")) && (
              <TextField model={model("d")} plain />
            )}
            <TextField model={transform} />
            <TextField model={model("transform-origin")} label="origin" />
          </Section>

          <Section title="Appearance">
            {pairs([
              <NumberField
                key="opacity"
                model={model("opacity")}
                label={<Blend className="size-3" />}
                suffix="%"
                name="opacity (%)"
                unit=""
                scale={100}
                min={0}
                max={100}
              />,
              pick("mix-blend-mode", "Bl"),
              pick("display", "Dis"),
              num("z-index", ""),
            ])}
          </Section>

          <Section
            title="Fill"
            action={paintAction(fill, "fill", { fill: "#d9d9d9" })}
          >
            {paint(fill, "fill")}
            {(WINDING.has(type) || has("fill-rule")) &&
              pick("fill-rule", "Rule")}
          </Section>

          <Section
            title="Stroke"
            action={paintAction(stroke, "stroke", {
              stroke: "#000000",
              ...(has("stroke-width") ? {} : { "stroke-width": "1px" }),
            })}
          >
            {paint(stroke, "stroke")}
            {(strokeOn ||
              [
                "stroke-width",
                "stroke-linecap",
                "stroke-linejoin",
                "stroke-dasharray",
                "paint-order",
              ].some(has)) &&
              pairs([
                num("stroke-width"),
                pick("stroke-dasharray", "Dash"),
                pick("stroke-linecap", "Cap"),
                pick("stroke-linejoin", "Join"),
                pick("paint-order", "Ord"),
              ])}
          </Section>

          <Section title="Effects">
            <TextField model={model("filter")} />
            <TextField model={model("box-shadow")} label="shadow" />
          </Section>
        </>
      )}

      {(animations.length > 0 || hasAnim) && (
        <Section title="Animation">
          {hasAnim && (
            <>
              {pairs([
                pick(
                  "animation-direction",
                  "Dir",
                  animFallback((a) => a.direction),
                ),
                pick(
                  "animation-fill-mode",
                  "Fill",
                  animFallback((a) => a.fillMode),
                ),
                pick(
                  "animation-iteration-count",
                  "×",
                  animFallback((a) =>
                    a.iterationCount === Number.POSITIVE_INFINITY
                      ? "infinite"
                      : String(a.iterationCount),
                  ),
                ),
              ])}
              {animations.length > 1 && (
                <p className="text-[10px] text-muted-foreground">
                  These apply to every animation on {selector}.
                </p>
              )}
            </>
          )}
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
              <Row>
                <NumberField
                  model={{
                    property: `${a.name} duration`,
                    value: `${a.duration}ms`,
                    commit: retime(a.name, a.ruleSelector, "duration"),
                  }}
                  label={<Timer className="size-3" />}
                  min={0}
                />
                <NumberField
                  model={{
                    property: `${a.name} delay`,
                    value: `${a.delay}ms`,
                    commit: retime(a.name, a.ruleSelector, "delay"),
                  }}
                  label="Del"
                />
              </Row>
              <EasingField
                label={`${a.name} easing`}
                value={
                  readAnimationTimingFunction(source, a.ruleSelector, a.name) ??
                  formatTimingFunction(a.timingFunction)
                }
                onCommit={(v, k) =>
                  v !== null &&
                  apply(
                    setAnimationTimingFunction(
                      sourceRef.current,
                      a.ruleSelector,
                      a.name,
                      v,
                    ),
                    "easing",
                    k && `${a.ruleSelector}:${a.name}:easing:${k}`,
                  )
                }
              />
            </div>
          ))}
        </Section>
      )}

      {rest.length > 0 && <Section title="Other">{rest.map(looseRow)}</Section>}
    </div>
  );
}

function IconButton({
  icon: Icon,
  label,
  keys,
  hint,
  onClick,
  className,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  keys?: string;
  hint?: string;
  onClick: () => void;
  className?: string;
  /** Why the action is unavailable; shown as the tooltip. */
  disabled?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-keyshortcuts={keys}
      aria-disabled={disabled ? true : undefined}
      title={
        disabled ? `${label}: ${disabled}` : hint ? `${label} (${hint})` : label
      }
      onClick={disabled ? undefined : onClick}
      className={cn(
        "flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-transparent",
        className,
      )}
    >
      <Icon className="size-3.5" />
    </button>
  );
}

const SYMBOL_BOX =
  "space-y-1.5 rounded-md border border-violet-400/40 bg-violet-400/5 px-2 py-1.5 text-[11px] text-violet-300";

function SmallButton({
  icon: Icon,
  onClick,
  disabled,
  children,
}: {
  icon: LucideIcon;
  onClick: () => void;
  /** Why the action is unavailable; shown as the tooltip. */
  disabled?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-disabled={disabled ? true : undefined}
      title={disabled}
      onClick={disabled ? undefined : onClick}
      className="flex h-6 items-center gap-1 rounded-md border border-border bg-background/60 px-1.5 text-[11px] text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
    >
      <Icon className="size-3" />
      {children}
    </button>
  );
}

/** One state dropdown: the element's Default/Hover/Pressed, or a machine's states. */
function Picker({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; styled?: boolean }[];
  onChange: (value: string) => void;
  disabled?: string;
}) {
  const current = options.find((o) => o.value === value)?.label ?? value;
  return (
    <div className="grid grid-cols-[84px_1fr] items-center gap-2">
      <span
        className="truncate text-[11px] text-muted-foreground"
        title={label}
      >
        {label}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={!!disabled}>
          <button
            type="button"
            aria-label={`${label} state: ${current}`}
            title={disabled}
            className={cn(
              boxClass,
              "w-full gap-1 px-2 text-left hover:border-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              value !== "default" && "border-violet-400/60 text-violet-300",
            )}
          >
            <span className="min-w-0 flex-1 truncate">{current}</span>
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-72 min-w-[10rem] overflow-y-auto"
        >
          <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
            {options.map((o) => (
              <DropdownMenuRadioItem
                key={o.value}
                value={o.value}
                className="text-[12px]"
              >
                {o.label}
                {o.styled && (
                  <span className="ml-auto text-[10px] text-muted-foreground">
                    styled
                  </span>
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
