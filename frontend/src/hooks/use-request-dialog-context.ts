"use client";

import {
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
} from "react";
import { captureRequestContext, subscribeContextChange } from "@/lib/request";

/** A private dialog keeps the context that authorized opening it. */
export function useRequestDialogContext(onClose: () => void) {
  const [context] = useState(captureRequestContext);
  const current = useSyncExternalStore(
    subscribeContextChange,
    context.isCurrent,
    () => true,
  );
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!current) close();
  }, [current]);
  return { context, current };
}
