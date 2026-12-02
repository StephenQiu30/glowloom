"use client";

import { useCallback } from "react";
import useSWR, {
  unstable_serialize,
  useSWRConfig,
  type SWRConfiguration,
} from "swr";
import { getMyPreferences, updateMyPreferences } from "@/api/identity";
import {
  captureRequestContext,
  getSessionGeneration,
  RequestError,
  sessionCancellation,
} from "@/lib/request";

const preferenceKey = (identity: string) =>
  ["account-preferences", identity, getSessionGeneration()] as const;
type PreferenceKey = ReturnType<typeof preferenceKey>;
const reads = new Map<string, Promise<API.PreferencesView>>();

// Imperative consumers (such as new draft boot) and SWR share outstanding reads.
function fetchPreferences(key: PreferenceKey) {
  const id = JSON.stringify(key);
  const pending = reads.get(id);
  if (pending) return pending;
  const { signal } = captureRequestContext();
  const request = getMyPreferences()
    .catch((cause: unknown) => {
      // The transport also cancels on creation-space changes, but preferences
      // belong to the account and can be retried under its new space.
      if (signal.aborted && key[2] === getSessionGeneration())
        return getMyPreferences();
      throw cause;
    })
    .finally(() => reads.delete(id));
  reads.set(id, request);
  return request;
}

export function useReadAccountPreferences() {
  const { cache, mutate } = useSWRConfig();
  return useCallback(
    async (identity: string): Promise<API.PreferencesView> => {
      const key = preferenceKey(identity);
      const cached = cache.get(unstable_serialize(key))?.data as
        API.PreferencesView | undefined;
      if (cached) return cached;
      const data = await mutate<API.PreferencesView>(
        key,
        () => fetchPreferences(key),
        { revalidate: false },
      );
      if (!data) throw new RequestError("invalid_receipt");
      return data;
    },
    [cache, mutate],
  );
}

export function useAccountPreferences(
  identity?: string,
  options?: SWRConfiguration<API.PreferencesView>,
) {
  const query = useSWR(
    identity ? preferenceKey(identity) : null,
    fetchPreferences,
    {
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
      ...options,
    },
  );
  const { mutate } = query;
  const read = useReadAccountPreferences();
  const save = useCallback(
    async (
      patch: Omit<API.PreferencesUpdateRequest, "expected_revision">,
      signal?: AbortSignal,
    ) => {
      if (!identity) throw new Error("请登录后修改账号偏好。");
      const generation = getSessionGeneration();
      const current = await read(identity);
      if (signal?.aborted || generation !== getSessionGeneration())
        throw sessionCancellation();
      try {
        const receipt = await mutate(
          async () => {
            const next = await updateMyPreferences(
              { ...patch, expected_revision: current.revision },
              signal ? { signal } : undefined,
            );
            if (signal?.aborted || generation !== getSessionGeneration())
              throw sessionCancellation();
            if (
              !next?.revision ||
              (patch.theme !== undefined && next.theme !== patch.theme) ||
              (patch.prompt_suffix !== undefined &&
                next.prompt_suffix !== patch.prompt_suffix) ||
              (patch.canvas_background !== undefined &&
                next.canvas_background !== patch.canvas_background)
            )
              throw new RequestError("invalid_receipt");
            return next;
          },
          { revalidate: false },
        );
        if (!receipt?.revision) throw new RequestError("invalid_receipt");
        return receipt;
      } catch (cause) {
        if (cause instanceof RequestError && cause.status === 409)
          void mutate();
        throw cause;
      }
    },
    [identity, mutate, read],
  );
  return { query, save };
}
