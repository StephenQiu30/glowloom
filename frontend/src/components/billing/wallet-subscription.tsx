"use client";

import { useCallback, useEffect } from "react";
import { useSWRConfig } from "swr";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import {
  notifyTeamCreditsChanged,
  useTeamCreditUpdates,
} from "./team-credit-updates";
import { getCSRFToken } from "@/lib/request";

export function WalletSubscription() {
  const session = useOptionalSession();
  const { selected, pending } = useSpace();
  const { mutate } = useSWRConfig();
  const sessionID = session?.session_id;
  const scopeID = selected?.id;
  const teamID = selected?.team_id;
  const refreshWallet = useCallback(() => {
    if (!sessionID || !scopeID || pending) return;
    void mutate(
      (key) =>
        Array.isArray(key) &&
        key[0] === "credit-wallet" &&
        key[1] === sessionID &&
        key[2] === scopeID,
    );
  }, [sessionID, scopeID, pending, mutate]);
  // A manual refresh must update the header even while the socket is offline.
  useTeamCreditUpdates(teamID, refreshWallet);
  useEffect(() => {
    if (!sessionID || !scopeID || pending || !window.WebSocket) return;
    let stopped = false;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let watchdog: ReturnType<typeof setTimeout>;
    let backoff = 1000;
    let version = 0;
    const refresh = () => {
      if (teamID) notifyTeamCreditsChanged(teamID);
      else refreshWallet();
    };
    function connect() {
      if (stopped || document.hidden || socket) return;
      const url = new URL("/api/billing/wallet/live", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const current = new WebSocket(url);
      socket = current;
      function touch() {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => current.close(), 45000);
      }
      touch();
      current.onopen = () => {
        if (!stopped && socket === current)
          current.send(
            JSON.stringify({ scope_id: scopeID, csrf_token: getCSRFToken() }),
          );
      };
      current.onmessage = ({ data }) => {
        if (stopped || socket !== current) return;
        try {
          const message = JSON.parse(data);
          touch();
          if (message.type === "ready") {
            backoff = 1000;
            refresh();
          } else if (
            message.type === "wallet.changed" &&
            Number.isSafeInteger(message.version) &&
            message.version > version
          ) {
            version = message.version;
            refresh();
          }
        } catch {
          current.close();
        }
      };
      current.onclose = () => {
        if (socket !== current) return;
        socket = undefined;
        clearTimeout(watchdog);
        if (stopped || document.hidden) return;
        retry = setTimeout(connect, backoff);
        backoff = Math.min(10000, backoff * 2);
      };
    }
    function visibility() {
      if (document.hidden) {
        clearTimeout(retry);
        socket?.close();
      } else connect();
    }
    document.addEventListener("visibilitychange", visibility);
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(watchdog);
      document.removeEventListener("visibilitychange", visibility);
      socket?.close();
    };
  }, [sessionID, scopeID, teamID, pending, refreshWallet]);
  return null;
}
