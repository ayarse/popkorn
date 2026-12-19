// Fire an event to Umami, whose script the root route's head injects
// (`routes/__root.tsx`); it may be absent (blocked, still loading).
type Umami = { track: (name: string, data?: Record<string, unknown>) => void };

export function track(event: string, data?: Record<string, string | number>) {
  if (import.meta.env.DEV) return;
  (window as unknown as { umami?: Umami }).umami?.track(event, data);
}

const fired = new Set<string>();
/** `track`, at most once per page load for each event + data pair. */
export function trackOnce(
  event: string,
  data?: Record<string, string | number>,
) {
  const key = event + JSON.stringify(data ?? {});
  if (fired.has(key)) return;
  fired.add(key);
  track(event, data);
}
