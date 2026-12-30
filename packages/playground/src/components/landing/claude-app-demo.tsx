import {
  ArrowUp,
  ArrowUpFromLine,
  ArrowUpRight,
  AtSign,
  AudioLines,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileSearch,
  FolderPlus,
  Globe,
  LayoutGrid,
  Link2,
  type LucideIcon,
  Mic,
  Palette,
  PanelLeft,
  Pause,
  Pencil,
  Play,
  Plug,
  Plus,
  RotateCcw,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import popkornIcon from "@/assets/popkorn-icon.svg?url";
import {
  CLIENTS,
  PromptList,
  StatusDot,
} from "@/components/agent/connect-agent";
import { DEMO_PROMPT } from "@/components/landing/demo-steps";
import { ScenePreview } from "@/components/scene-preview";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMediaQuery } from "@/hooks/use-is-mobile";
import { cn } from "@/lib/utils";

const LINK = "https://usepopkorn.dev/mcp/<your-link>";
const W = 1200;
const H = 675;
const TICK_MS = 50;
/** When the cursor has reached its target, counted from the start of a beat. */
const ARRIVE_MS = 800;
const CLICK_MS = 250;

type Cue =
  | "copilot"
  | "other"
  | "copy"
  | "canvas"
  | "back"
  | "composer"
  | "input"
  | "plus"
  | "send"
  | "menu"
  | "plugins"
  | "submenu"
  | "manage"
  | "toolbar"
  | "add"
  | "addMenu"
  | "custom"
  | "dialog"
  | "url"
  | "continue"
  | "row"
  | "chat";

type Beat = {
  id: string;
  ms: number;
  /** Where the cursor goes. */
  to?: Cue;
  /** Clicks as the beat ends, so the next beat shows the result. */
  click?: boolean;
  /** What the camera frames; the whole desktop when absent. */
  cam?: Cue[];
};

const BEATS = [
  { id: "open", ms: 1100 },
  { id: "other", ms: 1500, to: "other", click: true, cam: ["copilot"] },
  { id: "copy", ms: 1200, to: "copy", click: true, cam: ["copilot"] },
  { id: "copied", ms: 700, cam: ["copilot"] },
  { id: "plus", ms: 1700, to: "plus", click: true, cam: ["composer"] },
  { id: "menu", ms: 1100, to: "plugins", cam: ["menu", "submenu"] },
  {
    id: "submenu",
    ms: 1300,
    to: "manage",
    click: true,
    cam: ["menu", "submenu"],
  },
  { id: "page", ms: 1500, to: "add", click: true, cam: ["toolbar", "row"] },
  {
    id: "addMenu",
    ms: 1200,
    to: "custom",
    click: true,
    cam: ["toolbar", "addMenu"],
  },
  { id: "dialog", ms: 1300, to: "url", click: true, cam: ["dialog"] },
  { id: "paste", ms: 900, cam: ["dialog"] },
  { id: "continue", ms: 1200, to: "continue", click: true, cam: ["dialog"] },
  { id: "added", ms: 1300, cam: ["toolbar", "row"] },
  { id: "back", ms: 1200, to: "back", click: true, cam: ["back", "row"] },
  { id: "type", ms: 3200, to: "input", cam: ["composer"] },
  { id: "send", ms: 1100, to: "send", click: true, cam: ["composer"] },
  { id: "read", ms: 1300, cam: ["chat"] },
  { id: "write", ms: 1200, cam: ["chat"] },
  { id: "play", ms: 3200, cam: ["canvas"] },
  { id: "done", ms: 1200 },
] as const satisfies readonly Beat[];
type BeatId = (typeof BEATS)[number]["id"];

const beats: readonly Beat[] = BEATS;
const STARTS = beats.map((_, i) =>
  beats.slice(0, i).reduce((sum, b) => sum + b.ms, 0),
);
const END = beats.reduce((sum, b) => sum + b.ms, 0);

type View = {
  /** Whether the demo has reached this beat. */
  past: (id: BeatId) => boolean;
  /** Whether the cursor is resting on this target. */
  hot: (cue: Cue) => boolean;
  /** The part of the prompt typed so far. */
  typed: string;
};

const cue = (id: Cue) => ({ "data-cue": id });

const loadScene = () =>
  import("@/assets/payment-check.css?raw").then((m) => m.default);

function Window({
  bar,
  className,
  children,
}: {
  bar: ReactNode;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "absolute inset-y-6 flex flex-col overflow-hidden rounded-xl border border-white/15 shadow-2xl",
        className,
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-3.5">
        <span className="size-2.5 rounded-full bg-[#fe5f57]" />
        <span className="size-2.5 rounded-full bg-[#febc2e]" />
        <span className="size-2.5 rounded-full bg-[#28c840]" />
        {bar}
      </div>
      {children}
    </div>
  );
}

function MenuItem({
  icon: Icon,
  label,
  hot,
  id,
  end,
}: {
  icon: LucideIcon;
  label: string;
  hot?: boolean;
  id?: Cue;
  end?: ReactNode;
}) {
  return (
    <div
      {...(id && cue(id))}
      className={cn(
        "flex h-7 items-center gap-2.5 rounded-md px-2",
        hot && "bg-white/15",
      )}
    >
      <Icon className="size-3.5 shrink-0" />
      <span className="grow whitespace-nowrap">{label}</span>
      <span className="text-white/50 [&_svg]:size-3.5">{end}</span>
    </div>
  );
}

const MENU =
  "absolute rounded-xl border border-white/10 bg-[#303030] p-1.5 text-[13px] text-white shadow-xl animate-in fade-in-0 duration-150";
const Rule = () => <div className="mx-2 my-1.5 h-px bg-white/10" />;

function AddMenus({ v }: { v: View }) {
  return (
    <div {...cue("menu")} className={cn(MENU, "top-full left-1.5 mt-1 w-56")}>
      <MenuItem icon={ArrowUpFromLine} label="Upload" end="⌘U" />
      <MenuItem icon={AtSign} label="Your artifacts" />
      <MenuItem icon={FolderPlus} label="Add folder" />
      <Rule />
      <MenuItem icon={Palette} label="Design system" end={<ChevronRight />} />
      <MenuItem
        icon={Plug}
        label="Plugins"
        id="plugins"
        hot={v.hot("plugins") || v.past("submenu")}
        end={<ChevronRight />}
      />
      <Rule />
      <MenuItem icon={FileSearch} label="Research" />
      <MenuItem icon={Brain} label="Memory" />
      <div
        {...cue("submenu")}
        className={cn(
          MENU,
          "bottom-[74px] left-full ml-1 w-[228px]",
          !v.past("submenu") && "invisible",
        )}
      >
        <div className="px-2 pt-1 pb-2 text-white/50">Search plugins</div>
        <MenuItem icon={LayoutGrid} label="Connectors" end={<ChevronRight />} />
        <Rule />
        <MenuItem
          icon={Plug}
          label="Add or manage plugins"
          id="manage"
          hot={v.hot("manage")}
          end={<ArrowUpRight />}
        />
      </div>
    </div>
  );
}

function Composer({ v }: { v: View }) {
  const sent = v.past("read");
  const draft = sent ? "" : v.typed;
  return (
    <div
      {...cue("composer")}
      className="relative rounded-xl border border-white/10 bg-[#303030] p-3 text-[13px] leading-5"
    >
      <p
        {...cue("input")}
        className={cn("min-h-10", draft ? "text-white" : "text-white/50")}
      >
        {draft || (sent ? "Reply to Claude" : "How can I help you today?")}
      </p>
      <div className="mt-1 flex items-center gap-3 text-white">
        <span
          {...cue("plus")}
          className={cn(
            "mr-auto -ml-1 rounded-md p-1.5",
            (v.hot("plus") || (v.past("menu") && !v.past("page"))) &&
              "bg-white/15",
          )}
        >
          <Plus className="size-4" />
        </span>
        <Mic className="size-4" />
        <span
          {...cue("send")}
          className={cn("rounded-md p-1.5", draft && "bg-white text-black")}
        >
          {draft ? (
            <ArrowUp className="size-4" />
          ) : (
            <AudioLines className="size-4" />
          )}
        </span>
      </div>
      {v.past("menu") && !v.past("page") && <AddMenus v={v} />}
    </div>
  );
}

function PluginsPage({ v }: { v: View }) {
  return (
    <div className="grow px-7 pt-1 text-[13px] text-white">
      <div className="font-serif text-2xl">Plugins</div>
      <div {...cue("toolbar")} className="mt-4 flex items-center gap-2">
        <div className="flex h-7 grow items-center gap-2 rounded-md bg-white/5 px-2.5 text-white/50">
          <Search className="size-3.5" />
          Search
        </div>
        <div className="flex h-7 items-center rounded-md bg-white/5 text-white">
          <span className="px-2.5">All</span>
          <span className="flex h-full items-center rounded-md bg-white/20 px-2.5">
            Connectors
          </span>
          <span className="px-2.5">Skills</span>
        </div>
        <div className="relative">
          <span
            {...cue("add")}
            className={cn(
              "flex h-7 items-center gap-1 rounded-md px-2.5 text-black",
              v.hot("add") || v.past("addMenu") ? "bg-white/80" : "bg-white",
            )}
          >
            Add
            <ChevronDown className="size-3.5" />
          </span>
          {v.past("addMenu") && !v.past("dialog") && (
            <div
              {...cue("addMenu")}
              className={cn(MENU, "top-full right-0 mt-1.5 w-52")}
            >
              <MenuItem icon={ArrowUpFromLine} label="Upload plugin" />
              <MenuItem
                icon={Link2}
                label="Add custom connector"
                id="custom"
                hot={v.hot("custom")}
              />
              <Rule />
              <MenuItem icon={Pencil} label="Create a plugin" />
              <MenuItem icon={Globe} label="Add marketplace" />
            </div>
          )}
        </div>
      </div>
      <div className="mt-7 font-medium">Your plugins</div>
      <div {...cue("row")} className="mt-3 flex h-12 items-center gap-3">
        {v.past("added") ? (
          <>
            <img src={popkornIcon} alt="" className="size-8 rounded-md" />
            <div className="animate-in fade-in-0 duration-300">
              <div>Popkorn</div>
              <div className="text-xs text-white/60">Connector · Custom</div>
            </div>
            <Check className="ml-auto size-4 text-emerald-400" />
          </>
        ) : (
          <span className="text-white/50">Nothing added yet</span>
        )}
      </div>
      <div className="mt-6 font-medium">Popular plugins</div>
      <div className="mt-4 grid grid-cols-2 gap-x-8 gap-y-6">
        {[72, 96, 84, 64, 90, 76].map((w) => (
          <div key={w} className="flex gap-3">
            <span className="size-8 rounded-md bg-white/10" />
            <div className="space-y-2 pt-1">
              <div className="h-2 rounded bg-white/15" style={{ width: w }} />
              <div className="h-2 w-28 rounded bg-white/5" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ConnectorDialog({ v }: { v: View }) {
  const pasted = v.past("paste");
  return (
    <div className="absolute inset-0 grid place-items-center bg-black/50 animate-in fade-in-0 duration-150">
      <div
        {...cue("dialog")}
        className="w-[440px] rounded-xl border border-white/10 bg-[#303030] p-4 text-[13px] text-white"
      >
        <div className="flex items-center justify-between text-[15px] font-medium">
          Add custom connector
          <X className="size-4" />
        </div>
        <div className="mt-5 flex items-center gap-5">
          Server URL
          <span
            {...cue("url")}
            className={cn(
              "flex h-8 grow items-center rounded-lg border px-2.5",
              pasted ? "border-[#2f83e0]" : "border-white/20 text-white/40",
            )}
          >
            {pasted ? LINK : "https://mcp.example.com/mcp"}
          </span>
        </div>
        <div className="mt-5 flex gap-2.5 rounded-lg bg-[#3e382d] p-3 text-xs leading-[18px]">
          <TriangleAlert className="mt-px size-4 shrink-0 text-amber-400" />
          Anthropic hasn't verified this connector. Only use connectors from
          developers you trust.
        </div>
        <div className="mt-5 flex justify-end gap-2 font-medium">
          <span className="rounded-lg bg-white/15 px-3 py-1.5">Cancel</span>
          <span
            {...cue("continue")}
            className={cn(
              "rounded-lg px-3 py-1.5 text-black",
              v.hot("continue") ? "bg-white/80" : "bg-white",
            )}
          >
            Continue
          </span>
        </div>
      </div>
    </div>
  );
}

function Chat({ v }: { v: View }) {
  const steps: [BeatId, string][] = [
    ["read", "Read the Popkorn guide"],
    ["write", "Wrote the scene"],
    ["play", "Checked rendered frames"],
  ];
  return (
    <div className="flex grow flex-col px-7 pt-3 pb-6">
      <div
        {...cue("chat")}
        className="min-h-48 space-y-4 text-[13px] leading-5 text-white"
      >
        <p className="ml-auto w-fit max-w-[80%] rounded-xl bg-[#303030] px-3.5 py-2.5">
          {DEMO_PROMPT}
        </p>
        <ul className="space-y-2 text-white/60">
          {steps.map(
            ([id, label]) =>
              v.past(id) && (
                <li
                  key={id}
                  className="flex items-center gap-2 animate-in fade-in-0 duration-300"
                >
                  <Check className="size-3.5" />
                  {label}
                </li>
              ),
          )}
        </ul>
        {v.past("done") && (
          <p>
            Done. The check draws on, then confetti bursts out from behind it.
            Want different colors?
          </p>
        )}
      </div>
      <div className="mt-auto">
        <Composer v={v} />
      </div>
    </div>
  );
}

function ClaudeWindow({ v }: { v: View }) {
  const plugins = v.past("page") && !v.past("type");
  return (
    <Window
      className="left-6 w-[500px] bg-[#1a1a1a]"
      bar={
        <span className="ml-2 flex items-center gap-2 text-white/80">
          <PanelLeft className="size-4" />
          <span
            {...cue("back")}
            className={cn("rounded-md p-1", v.hot("back") && "bg-white/15")}
          >
            <ChevronLeft className="size-4" />
          </span>
          <ChevronRight className="size-4 opacity-50" />
        </span>
      }
    >
      {plugins ? (
        <PluginsPage v={v} />
      ) : v.past("read") ? (
        <Chat v={v} />
      ) : (
        <div className="grow px-7 pt-28">
          <p className="mb-6 text-center font-serif text-[26px] text-white">
            Good afternoon, Sam
          </p>
          <Composer v={v} />
          <div className="mt-2 flex items-center justify-between px-3 text-xs text-white/80">
            <span className="flex items-center gap-1">
              Project or folder
              <ChevronDown className="size-3.5" />
            </span>
            Auto
          </div>
        </div>
      )}
      {v.past("dialog") && !v.past("added") && <ConnectorDialog v={v} />}
    </Window>
  );
}

function PopkornWindow({ v }: { v: View }) {
  const client = v.past("copy") ? CLIENTS[3] : CLIENTS[0];
  return (
    <Window
      className="right-6 w-[640px] bg-background"
      bar={
        <span className="mx-auto w-64 -translate-x-5 rounded-md bg-secondary py-1 text-center text-xs text-muted-foreground">
          usepopkorn.dev/workspace
        </span>
      }
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-y px-4">
        <img src={popkornIcon} alt="" className="size-6" />
        <span className="text-sm font-semibold text-foreground">Popkorn</span>
        <span className="text-sm text-muted-foreground">Workspace</span>
      </div>
      <div className="flex min-h-0 grow">
        <div className="grow p-4">
          <div className="grid size-full place-items-center overflow-hidden rounded-lg bg-[#f4f4f5] text-[13px] text-black/60 [&_.animate-pulse]:bg-transparent">
            <div
              {...cue("canvas")}
              className="grid aspect-square w-full place-items-center"
            >
              {v.past("play") ? (
                <ScenePreview load={loadScene} aspect={1} />
              ) : (
                "Waiting for your agent…"
              )}
            </div>
          </div>
        </div>
        <div className="w-[328px] shrink-0 space-y-5 border-l p-4">
          <div {...cue("copilot")} className="space-y-3">
            <div className="text-[13px] font-medium text-foreground">
              Connect your agent
            </div>
            <ToggleGroup type="single" value={client.key} className="gap-1">
              {CLIENTS.map((c) => (
                <ToggleGroupItem
                  key={c.key}
                  value={c.key}
                  className="whitespace-nowrap py-1"
                  {...(c.key === "other" && cue("other"))}
                >
                  {c.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="relative min-h-[76px] rounded-lg border border-border py-2 pr-10 pl-3 font-mono text-[12px] leading-relaxed text-foreground">
              {client.snippet(LINK)}
              <span
                {...cue("copy")}
                className={cn(
                  "absolute top-1 right-1 rounded-md p-1.5",
                  v.hot("copy") && "bg-secondary",
                )}
              >
                {v.past("copied") ? (
                  <Check className="size-4" />
                ) : (
                  <Copy className="size-4 text-muted-foreground" />
                )}
              </span>
            </div>
          </div>
          <PromptList />
          <div className="flex items-center gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[12px] text-foreground">
            <StatusDot status={v.past("added") ? "connected" : "waiting"} />
            {v.past("added") ? "Agent connected" : "Waiting for your agent…"}
          </div>
        </div>
      </div>
    </Window>
  );
}

const HOME = { x: 590, y: 540 };

/** A drawn walkthrough of adding Popkorn to the Claude app and prompting it. Plays once when scrolled to. */
export function ClaudeAppDemo() {
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [cam, setCam] = useState({ x: 0, y: 0, zoom: 1 });
  const [cursor, setCursor] = useState(HOME);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const done = t >= END;

  const found = beats.findIndex((b, i) => t < STARTS[i] + b.ms);
  const index = found < 0 ? beats.length - 1 : found;
  const beat = beats[index];
  const local = t - STARTS[index];
  const past = (id: BeatId) => index >= beats.findIndex((b) => b.id === id);
  const typing = beat.id === "type" ? (local - ARRIVE_MS) / 2000 : 1;
  const v: View = {
    past,
    hot: (id) => beat.to === id && local >= ARRIVE_MS,
    typed: past("type")
      ? DEMO_PROMPT.slice(
          0,
          Math.max(0, Math.round(typing * DEMO_PROMPT.length)),
        )
      : "",
  };
  const clicking = beat.click && !done && local >= beat.ms - CLICK_MS;

  useLayoutEffect(() => {
    if (!frame.current) return;
    const ro = new ResizeObserver(([e]) => setScale(e.contentRect.width / W));
    ro.observe(frame.current);
    return () => ro.disconnect();
  }, []);

  // Offsets ignore transforms, so targets measure the same at any zoom.
  useLayoutEffect(() => {
    const box = (id: Cue) => {
      let el = stage.current?.querySelector<HTMLElement>(`[data-cue="${id}"]`);
      const [w, h] = [el?.offsetWidth ?? 0, el?.offsetHeight ?? 0];
      let [x, y] = [0, 0];
      while (el && el !== stage.current) {
        x += el.offsetLeft;
        y += el.offsetTop;
        el = el.offsetParent as HTMLElement | null;
      }
      return { x, y, right: x + w, bottom: y + h };
    };
    const { to, cam: framed } = beats[index];
    if (index === 0) setCursor(HOME);
    if (to) {
      const b = box(to);
      setCursor({ x: (b.x + b.right) / 2, y: (b.y + b.bottom) / 2 });
    }
    if (!framed) return setCam({ x: 0, y: 0, zoom: 1 });
    const boxes = framed.map(box);
    const x = Math.min(...boxes.map((b) => b.x)) - 24;
    const y = Math.min(...boxes.map((b) => b.y)) - 24;
    const right = Math.max(...boxes.map((b) => b.right)) + 24;
    const bottom = Math.max(...boxes.map((b) => b.bottom)) + 24;
    const zoom = Math.min(2.4, W / (right - x), H / (bottom - y));
    const inside = (start: number, size: number) =>
      Math.min(Math.max(start, 0), size - size / zoom);
    setCam({
      x: inside((x + right - W / zoom) / 2, W),
      y: inside((y + bottom - H / zoom) / 2, H),
      zoom,
    });
  }, [index]);

  useEffect(() => {
    if (!frame.current) return;
    if (still) {
      setT(END);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setPlaying(true);
        io.disconnect();
      },
      { threshold: 0.5 },
    );
    io.observe(frame.current);
    return () => io.disconnect();
  }, [still]);

  useEffect(() => {
    if (!playing || done) return;
    const id = setInterval(() => setT((n) => n + TICK_MS), TICK_MS);
    return () => clearInterval(id);
  }, [playing, done]);

  const running = playing && !done;
  const [Icon, label] = running
    ? [Pause, "Pause"]
    : done
      ? [RotateCcw, "Replay"]
      : [Play, "Play"];

  return (
    <figure>
      <div
        ref={frame}
        role="img"
        aria-label={`Walkthrough: copy your link from the Popkorn workspace. In Claude, select plus, Plugins, then Add or manage plugins. Select Add, then Add custom connector, paste the link and continue. Send the prompt "${DEMO_PROMPT}", and the finished animation plays in the workspace.`}
        className="relative overflow-hidden rounded-xl border bg-[#26272b]"
        style={{ aspectRatio: W / H }}
      >
        <div
          ref={stage}
          inert
          aria-hidden="true"
          className={cn(
            "absolute top-0 left-0 origin-top-left transition-transform duration-[800ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none",
            !scale && "invisible",
          )}
          style={{
            width: W,
            height: H,
            transform: `scale(${(scale || 1) * cam.zoom}) translate(${-cam.x}px, ${-cam.y}px)`,
          }}
        >
          <PopkornWindow v={v} />
          <ClaudeWindow v={v} />
          <div
            className="absolute top-0 left-0 transition-transform delay-150 duration-[600ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none"
            style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}
          >
            {clicking && (
              <span className="absolute -top-4 -left-4 size-8 rounded-full border-2 border-sky-400 animate-in fade-in-0 zoom-in-50 duration-200" />
            )}
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className={cn(
                "relative -mt-0.5 -ml-1 size-6 origin-top-left drop-shadow-md transition-transform",
                clicking && "scale-90",
              )}
            >
              <path
                d="M5 2.5v16.2l4.1-3.9 2.7 6.2 2.9-1.3-2.7-6h5.8z"
                fill="#000"
                stroke="#fff"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            {beat.id === "paste" && (
              <span className="absolute top-6 left-4 rounded-md bg-black px-2 py-1 text-xs font-medium text-white">
                ⌘V
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <div
          aria-hidden="true"
          className="h-0.5 grow rounded-full bg-secondary"
        >
          <div
            className="h-full rounded-full bg-muted-foreground"
            style={{ width: `${Math.min(100, (t / END) * 100)}%` }}
          />
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 text-xs"
          onClick={() => {
            if (done) setT(0);
            setPlaying(!running);
          }}
        >
          <Icon />
          {label}
        </Button>
      </div>
    </figure>
  );
}
