"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useOptionalSessionStatus } from "@/components/auth/session";
import { useNotificationCenter } from "./notification-center";

/** Deep links open the same root panel as the bell, including selected details. */
export function NotificationInboxRoute() {
  const center = useNotificationCenter();
  const router = useRouter();
  const opened = useRef(false);
  const status = useOptionalSessionStatus();
  const signedIn = center?.signedIn;
  const setOpen = center?.setInboxOpen;
  useEffect(() => {
    if (signedIn) setOpen?.(true);
    else if (status?.guest) router.replace("/login?returnTo=%2Fnotifications");
  }, [router, setOpen, signedIn, status?.guest]);
  useEffect(() => {
    if (center?.inboxOpen) opened.current = true;
    else if (opened.current) router.replace("/", { scroll: false });
  }, [center?.inboxOpen, router]);
  return null;
}
