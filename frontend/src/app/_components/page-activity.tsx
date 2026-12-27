"use client";
import { usePathname } from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { recordPageSignal } from "@/api/dataCenter";
import { useOptionalSession } from "@/components/auth/session";
import { getCreationScope, subscribeContextChange } from "@/lib/request";
import { activityScreen } from "@/lib/activity-screen";

type Visit = {
  path: string;
  id: string;
  screen: string;
  device: "desktop" | "mobile";
};

function emit({ screen, id, device }: Visit, kind: string, value = 0) {
  void recordPageSignal(
    { screen, kind, id, value, device },
    { sessionRecovery: "never" },
  ).catch(() => {
    /* Analytics never blocks navigation. */
  });
}

function AuthenticatedActivity() {
  const path = usePathname();
  const first = useRef<string | null>(null);
  const observing = useRef(false);
  const reported = useRef(new Set<string>());
  // Resolving the initial space retires outstanding requests from the unscoped session.
  const ready = useSyncExternalStore(
    subscribeContextChange,
    () => !!getCreationScope(),
    () => false,
  );
  const page = useRef<Visit | null>(null);
  useEffect(() => {
    if (!ready || !crypto.randomUUID) return;
    observing.current = true;
    const screen = activityScreen(path);
    if (page.current?.path !== path) {
      const id = crypto.randomUUID();
      page.current = {
        path,
        id,
        screen,
        device: window.matchMedia("(max-width: 767px)").matches
          ? "mobile"
          : "desktop",
      };
      if (
        !first.current &&
        performance
          .getEntriesByType("navigation")
          .some((n) => new URL(n.name).pathname === path)
      )
        first.current = id;
      emit(page.current, "view");
    }
    const visit = page.current;
    let count = 0;
    const failure = () => {
      if (count++ < 10) emit({ ...visit, id: crypto.randomUUID() }, "js_error");
    };
    window.addEventListener("error", failure);
    window.addEventListener("unhandledrejection", failure);
    return () => {
      observing.current = false;
      window.removeEventListener("error", failure);
      window.removeEventListener("unhandledrejection", failure);
    };
  }, [path, ready]);
  // Web Vitals belong to a document, never relabel them as a later SPA navigation.
  const report = useCallback(
    ({ name, value }: { name: string; value: number }) => {
      const current = page.current;
      if (
        !observing.current ||
        !current ||
        reported.current.has(name) ||
        current.id !== first.current ||
        !["CLS", "LCP", "INP"].includes(name) ||
        !Number.isFinite(value)
      )
        return;
      reported.current.add(name);
      emit(current, name.toLowerCase(), value);
    },
    [],
  );
  useReportWebVitals(report);
  return null;
}
export function PageActivity() {
  const session = useOptionalSession();
  return session ? (
    <AuthenticatedActivity key={session.actor.id + ":" + session.session_id} />
  ) : null;
}
