"use client";

import { useState, useSyncExternalStore } from "react";
import { getRequestContext, subscribeContextChange } from "@/lib/request";

/** Keep the context that authorized this view until its owner changes. */
export function useRequestContextOwner(
  ownerKey?: string | object,
  expectedScopeID?: string,
) {
  const latest = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  const [owner, setOwner] = useState(() => ({
    key: ownerKey,
    context: getRequestContext(),
  }));
  // An unbound view may wait for its scope. A retired, matching owner never rebinds.
  if (
    owner.key !== ownerKey ||
    (expectedScopeID !== undefined &&
      owner.context.scopeID !== expectedScopeID &&
      latest?.scopeID === expectedScopeID)
  )
    setOwner({ key: ownerKey, context: latest ?? getRequestContext() });
  const current = latest === null || latest === owner.context;
  return { context: owner.context, current };
}
