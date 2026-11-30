"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { useRequestContextOwner } from "./use-request-context-owner";

/** A private dialog keeps the context that authorized opening it. */
export function useRequestDialogContext(onClose: () => void, scopeID?: string) {
  const { context, current } = useRequestContextOwner(scopeID, scopeID);
  const lifetime = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = context.withSignal(controller.signal).signal;
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, [context]);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!current) close();
  }, [current]);
  return { context, current, lifetime };
}
