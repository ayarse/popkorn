import { cn } from "@/lib/utils";

export type PanelTab = "copilot" | "inspector";

const TABS: { id: PanelTab; label: string }[] = [
  { id: "copilot", label: "Copilot" },
  { id: "inspector", label: "Inspector" },
];

/** Copilot | Inspector switch; each panel renders its own copy, so focus follows the swap. */
export function PanelTabs({
  value,
  onChange,
}: {
  value: PanelTab;
  onChange: (tab: PanelTab) => void;
}) {
  const pick = (tab: PanelTab) => {
    if (tab === value) return;
    onChange(tab);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-panel-tab="${tab}"]`)?.focus(),
    );
  };
  return (
    <div
      role="tablist"
      aria-label="Side panel"
      className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2"
    >
      {TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          data-panel-tab={t.id}
          aria-selected={value === t.id}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => pick(t.id)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              pick(t.id === "copilot" ? "inspector" : "copilot");
            }
          }}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === t.id
              ? "bg-secondary text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
