"use client";

import { createContext, useContext } from "react";
import type { DisplayAnnouncement, NotificationSummary } from "./contracts";

type NotificationCenter = {
  inboxOpen: boolean;
  setInboxOpen: (open: boolean) => void;
  identity: string;
  signedIn: boolean;
  summary: NotificationSummary | undefined;
  summaryError: unknown;
  readAllPending: boolean;
  readAllError: boolean;
  revision: number;
  synchronize: (summary: API.NotificationSummary) => void;
  readAll: () => Promise<void>;
  refresh: () => Promise<void>;
  view: (announcement: DisplayAnnouncement) => void;
  sidebar?: API.DisplayAnnouncement;
};
export const NotificationContext = createContext<NotificationCenter | null>(
  null,
);
export const useNotificationCenter = () => useContext(NotificationContext);
