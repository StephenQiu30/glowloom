"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { useIsMobile } from "@/hooks/use-mobile";

/** A desktop layout can have less table space than a phone when the sidebar is open. */
export function useCompactTable(minWidth = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      setNarrow(entry.contentRect.width < minWidth);
    });
    observer.observe(table);
    return () => observer.disconnect();
  }, [minWidth]);
  return { ref, compact: mobile || narrow };
}
