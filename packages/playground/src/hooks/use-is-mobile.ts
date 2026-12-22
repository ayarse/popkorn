import { useCallback, useSyncExternalStore } from "react";

/** Live media query match; false on the server. */
export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (cb: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", cb);
      return () => mql.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Below Tailwind's `sm`: the stacked layout with no timeline or Edit mode. */
export const useIsMobile = () => useMediaQuery("(max-width: 639px)");
