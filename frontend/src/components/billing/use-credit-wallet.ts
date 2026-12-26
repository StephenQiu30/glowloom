"use client";

import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import { getCreditWallet } from "@/api/billing";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";

export function useRefreshCreditWallet() {
  const sessionID = useOptionalSession()?.session_id;
  const { selected, pending } = useSpace();
  const scopeID = selected?.id;
  const { mutate } = useSWRConfig();
  return useCallback(() => {
    if (!sessionID || !scopeID || pending) return;
    void mutate(
      (key) =>
        Array.isArray(key) &&
        key[0] === "credit-wallet" &&
        key[1] === sessionID &&
        key[2] === scopeID,
    );
  }, [sessionID, scopeID, pending, mutate]);
}

export function useCreditWallet(
  cursor?: string,
  enabled = true,
  limit: number = DEFAULT_PAGE_SIZE,
  scopeID?: string,
) {
  const session = useOptionalSession();
  const { selected, pending } = useSpace();
  const key =
    enabled &&
    !pending &&
    session &&
    selected?.id &&
    (!scopeID || selected.id === scopeID)
      ? [
          "credit-wallet",
          session.session_id,
          selected.id,
          selected.role,
          cursor,
          limit,
        ]
      : null;
  return useSWR(key, () => getCreditWallet({ cursor, limit }), {
    errorRetryCount: 0,
  });
}
