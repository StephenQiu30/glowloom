"use client";

import { useCallback, useRef } from "react";

/** Restore focus when the new control attaches, including after a header portal moves. */
export function useBatchToolbarFocus(batch: boolean) {
  const previous = useRef(batch);
  return useCallback(
    (button: HTMLButtonElement | null) => {
      if (button && previous.current !== batch) {
        previous.current = batch;
        button.focus();
      }
    },
    [batch],
  );
}
