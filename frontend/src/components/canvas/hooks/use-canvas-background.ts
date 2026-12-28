"use client";
import { useCallback } from "react";
import { useAccountPreferences } from "@/components/account/account-preferences";
import { liveReadRetry } from "@/lib/read-error";

export type BackgroundMode = "dots" | "lines" | "blank";
export function backgroundIdentity(viewKey?: string) {
  if (!viewKey?.startsWith("glowloom:canvas-view:v1:")) return undefined;
  try {
    const parts = viewKey.split(":");
    const raw = decodeURIComponent(parts[parts.length === 7 ? 3 : 4]);
    return raw === "LOCAL" ? undefined : raw.replace(/^USER:/, "");
  } catch {
    return undefined;
  }
}
/** Focus and polling let an open canvas pick up edits made on other devices. */
export function useCanvasBackground(identity?: string) {
  const { query, save: savePreferences } = useAccountPreferences(identity, {
    ...liveReadRetry,
    revalidateOnReconnect: true,
    refreshInterval: 30_000,
    revalidateOnFocus: true,
    focusThrottleInterval: 1_000,
  });
  const save = useCallback(
    (next: BackgroundMode) => savePreferences({ canvas_background: next }),
    [savePreferences],
  );
  return [query.data?.canvas_background ?? "dots", save, query] as const;
}
