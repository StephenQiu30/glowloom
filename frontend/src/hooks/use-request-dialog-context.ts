"use client";

import { useEffect, useEffectEvent } from "react";
import { useRequestContextOwner } from "./use-request-context-owner";

/** A private dialog keeps the context that authorized opening it. */
export function useRequestDialogContext(onClose: () => void) {
  const { context, current } = useRequestContextOwner();
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!current) close();
  }, [current]);
  return { context, current };
}
