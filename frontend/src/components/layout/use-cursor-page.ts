"use client";

import { useState } from "react";

export function useCursorPage() {
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = cursors.at(-1);

  function changePage(page: number, next?: string, anchor?: string) {
    setCursors((previous) => {
      if (previous.at(-1) !== cursor) return previous;
      if (page === previous.length - 1) return previous.slice(0, -1);
      if (page !== previous.length + 1 || !next || previous.includes(next)) {
        return previous;
      }
      // Use the first page's snapshot when navigating back to it.
      return previous.length === 1
        ? [anchor ?? cursor, next]
        : [...previous, next];
    });
  }

  return {
    cursor,
    current: cursors.length,
    changePage,
    reset: () => setCursors([undefined]),
  };
}
