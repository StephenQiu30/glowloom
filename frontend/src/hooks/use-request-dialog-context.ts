"use client";

import { useEffect, useEffectEvent } from "react";
import { useRequestContextOwner } from "./use-request-context-owner";

/** A private dialog keeps the context that authorized opening it. */
export function useRequestDialogContext(onClose: () => void, scopeID?: string) {
  const { context, current } = useRequestContextOwner(scopeID, scopeID);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!current) close();
  }, [current]);
  return { context, current };
}
