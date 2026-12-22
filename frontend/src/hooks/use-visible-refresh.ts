"use client";

import { useEffect, useEffectEvent } from "react";

/** Revalidate on return. Only active, visible views need periodic checks. */
export function useVisibleRefresh(
  refresh: () => void,
  { enabled = true, interval }: { enabled?: boolean; interval?: number },
) {
  const onRefresh = useEffectEvent(refresh);
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      if (!document.hidden) onRefresh();
    };
    const timer = interval ? window.setInterval(check, interval) : undefined;
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [enabled, interval]);
}
