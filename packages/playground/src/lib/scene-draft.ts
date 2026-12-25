/** Unsaved work on one scene, kept in the browser under the URL it was made at. */
export interface SceneDraft {
  css: string;
  /** False once an import replaced the scene that URL opens. */
  own: boolean;
  importedFrom: string | null;
}

const PREFIX = "popkorn:draft:";
const OPENING_KEY = "popkorn:draft-opening";
const SAVE_MS = 500;
const MAX_DRAFTS = 20;

// A stored draft is `<ms epoch> <json>`, so its age reads without parsing the scene.
const ageOf = (raw: string | null) => Number.parseInt(raw ?? "", 10) || 0;
const jsonOf = (raw: string) => raw.slice(raw.indexOf(" ") + 1);

/** This tab's own copy first, so two tabs on one scene each get theirs back after a reload. */
const stores = (): Storage[] => {
  const out: Storage[] = [];
  for (const get of [() => sessionStorage, () => localStorage])
    try {
      out.push(get());
    } catch {
      // storage disabled
    }
  return out;
};

/** Other scenes' drafts in `store`, oldest first. */
function others(store: Storage, key: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(PREFIX) && k !== key) keys.push(k);
  }
  return keys
    .map((k) => [ageOf(store.getItem(k)), k] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([, k]) => k);
}

/** Write one draft, dropping the oldest others when there are too many or no room; false when it can't be kept. */
function put(store: Storage, key: string, value: string): boolean {
  try {
    const old = others(store, key);
    while (old.length >= MAX_DRAFTS) store.removeItem(old.shift() as string);
    const dropped: [string, string][] = [];
    for (;;)
      try {
        store.setItem(key, value);
        return true;
      } catch {
        const drop = old.shift();
        if (!drop) {
          // It fits nowhere, so the other scenes keep their drafts.
          for (const [k, v] of dropped) store.setItem(k, v);
          return false;
        }
        dropped.push([drop, store.getItem(drop) ?? ""]);
        store.removeItem(drop);
      }
  } catch {
    return false;
  }
}

/** Saves the working scene at most every `SAVE_MS`; `flush` writes what is waiting now. */
export class DraftSaver {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting: { slot: string; draft: SceneDraft | null } | null = null;
  /** Per scene, the draft this tab last read or wrote: only that one is its own to remove. */
  private mine = new Map<string, string>();

  read(slot: string): SceneDraft | null {
    for (const store of stores())
      try {
        const raw = store.getItem(PREFIX + slot);
        if (!raw) continue;
        const json = jsonOf(raw);
        const d = JSON.parse(json);
        if (typeof d?.css !== "string") continue;
        this.mine.set(slot, json);
        return {
          css: d.css,
          own: d.own !== false,
          importedFrom:
            typeof d.importedFrom === "string" ? d.importedFrom : null,
        };
      } catch {
        // unreadable: try the next store
      }
    return null;
  }

  /** Leave the stored draft of `slot` alone until something else is saved over it. */
  release(slot: string): void {
    this.mine.delete(slot);
  }

  /** Queue `draft` for the scene at `slot`; null when it has no unsaved work. */
  schedule(slot: string, draft: SceneDraft | null): void {
    if (this.waiting && this.waiting.slot !== slot) this.flush();
    this.waiting = { slot, draft };
    this.timer ??= setTimeout(() => this.flush(), SAVE_MS);
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const w = this.waiting;
    this.waiting = null;
    if (!w) return;
    const key = PREFIX + w.slot;
    const mine = this.mine.get(w.slot);
    if (!w.draft) {
      this.mine.delete(w.slot);
      for (const store of stores())
        try {
          const raw = store.getItem(key);
          if (raw && jsonOf(raw) === mine) store.removeItem(key);
        } catch {}
      return;
    }
    const json = JSON.stringify(w.draft);
    if (json === mine) return;
    this.mine.set(w.slot, json);
    const value = `${Date.now()} ${json}`;
    for (const store of stores())
      if (!put(store, key, value))
        try {
          // An older copy here would win over the newer one in the other store.
          if (store === sessionStorage) store.removeItem(key);
        } catch {}
  }
}

export const drafts = new DraftSaver();

/** The scene whose draft was opening when the workspace last went down, if any. */
export function unopenedDraft(): string | null {
  try {
    return sessionStorage.getItem(OPENING_KEY);
  } catch {
    return null;
  }
}

/** Mark a draft as opening, or (null) as open. */
export function markOpening(slot: string | null): void {
  try {
    if (slot) sessionStorage.setItem(OPENING_KEY, slot);
    else sessionStorage.removeItem(OPENING_KEY);
  } catch {}
}
