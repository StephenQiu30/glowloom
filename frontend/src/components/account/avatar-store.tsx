"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  authErrorMessage,
  isTransientRequestError,
} from "@/components/auth/contracts";
import {
  getSessionGeneration,
  isRequestCancellation,
  RequestError,
  subscribeSessionInvalidation,
} from "@/lib/request";

export type AvatarPreviewPayload = { url?: string; expires_at?: string };
export type AvatarLoader = (
  signal: AbortSignal,
) => Promise<AvatarPreviewPayload>;

export type AvatarEntry = {
  key: string;
  assetID: string;
  url: string;
  expiresAt: number;
  error: string;
  loading: boolean;
};

type AvatarStoreState = {
  entries: Record<string, AvatarEntry>;
};

const REFRESH_LEAD_MS = 10_000;
const MIN_REFRESH_DELAY_MS = 5_000;
const FALLBACK_REFRESH_DELAY_MS = 45_000;
const TRANSIENT_RETRY_DELAYS_MS = [250, 1_000];
const ERROR_RECOVERY_DELAY_MS = 15_000;
const MAX_SCOPE_RETRIES = 2;

export function avatarLoadToastId(assetID: string): string {
  return `avatar-load:${assetID}`;
}

export function avatarEntryKey(
  generation: number,
  cacheKey: string | undefined,
  assetID: string,
): string {
  return `${generation}:${cacheKey || `asset:${assetID}`}:${assetID}`;
}

function isFreshEntry(
  entry: AvatarEntry | undefined,
  now = Date.now(),
): boolean {
  if (!entry || !entry.url || entry.error) return false;
  if (!Number.isFinite(entry.expiresAt)) return true;
  return entry.expiresAt - now > REFRESH_LEAD_MS;
}

function refreshDelayFor(expiresAt: number): number {
  if (!Number.isFinite(expiresAt)) return FALLBACK_REFRESH_DELAY_MS;
  return Math.max(
    MIN_REFRESH_DELAY_MS,
    expiresAt - Date.now() - REFRESH_LEAD_MS,
  );
}

export type AvatarStoreApi = StoreApi<AvatarStoreState> & {
  retain: (key: string, assetID: string, loader: AvatarLoader) => () => void;
  setVisible: (key: string, assetID: string, visible: boolean) => void;
  ensureLoaded: (
    key: string,
    assetID: string,
    options?: { force?: boolean; loader?: AvatarLoader },
  ) => Promise<void>;
  retry: (key: string, assetID: string) => Promise<void>;
  handleImageError: (key: string, assetID: string, failedURL: string) => void;
  invalidatePrefix: (prefix: string) => void;
  clear: () => void;
};

export function createAvatarStore(
  ephemeralOnZeroSubscribers = false,
): AvatarStoreApi {
  const baseStore = createStore<AvatarStoreState>(() => ({ entries: {} }));

  const inflight = new Map<string, Promise<void>>();
  const controllers = new Map<string, AbortController>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const mountedCounts = new Map<string, number>();
  const visibleCounts = new Map<string, number>();
  const loaders = new Map<string, AvatarLoader>();
  const assetIDs = new Map<string, string>();
  const retriedBrokenURLs = new Map<string, Set<string>>();

  function clearTimer(key: string) {
    const timer = timers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(key);
    }
  }

  function cancelFetch(key: string) {
    clearTimer(key);
    const controller = controllers.get(key);
    if (controller) {
      controller.abort();
      controllers.delete(key);
    }
    inflight.delete(key);
  }

  function setEntry(key: string, next: AvatarEntry | null) {
    baseStore.setState((state) => {
      if (next === null) {
        if (!(key in state.entries)) return state;
        const rest = { ...state.entries };
        delete rest[key];
        return { entries: rest };
      }
      return {
        entries: {
          ...state.entries,
          [key]: next,
        },
      };
    });
  }

  function scheduleRefresh(key: string, assetID: string, expiresAt: number) {
    clearTimer(key);
    if ((visibleCounts.get(key) ?? 0) <= 0) return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    )
      return;
    const timer = setTimeout(() => {
      timers.delete(key);
      if ((visibleCounts.get(key) ?? 0) <= 0) return;
      void ensureLoaded(key, assetID, { force: true });
    }, refreshDelayFor(expiresAt));
    timers.set(key, timer);
  }

  function scheduleRecovery(key: string, assetID: string) {
    clearTimer(key);
    if ((visibleCounts.get(key) ?? 0) <= 0) return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    )
      return;
    const timer = setTimeout(() => {
      timers.delete(key);
      if ((visibleCounts.get(key) ?? 0) <= 0) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false)
        return;
      void ensureLoaded(key, assetID, { force: true });
    }, ERROR_RECOVERY_DELAY_MS);
    timers.set(key, timer);
  }

  function clear() {
    for (const key of new Set([
      ...controllers.keys(),
      ...timers.keys(),
      ...inflight.keys(),
    ])) {
      cancelFetch(key);
    }
    retriedBrokenURLs.clear();
    baseStore.setState({ entries: {} });
  }

  function invalidatePrefix(prefix: string) {
    const keys = new Set<string>([
      ...Object.keys(baseStore.getState().entries),
      ...controllers.keys(),
      ...timers.keys(),
      ...inflight.keys(),
    ]);
    for (const key of keys) {
      if (!key.includes(`:${prefix}:`) && !key.startsWith(prefix)) continue;
      cancelFetch(key);
      retriedBrokenURLs.delete(key);
      setEntry(key, null);
      const assetID = assetIDs.get(key);
      if (assetID && (visibleCounts.get(key) ?? 0) > 0 && loaders.has(key)) {
        void ensureLoaded(key, assetID, { force: true });
      }
    }
  }

  async function ensureLoaded(
    key: string,
    assetID: string,
    options?: { force?: boolean; loader?: AvatarLoader },
  ): Promise<void> {
    if (!assetID) return;
    if (options?.loader) loaders.set(key, options.loader);
    assetIDs.set(key, assetID);

    const force = Boolean(options?.force);
    const pending = inflight.get(key);
    if (pending && !force) return pending;

    const existing = baseStore.getState().entries[key];
    if (!force && isFreshEntry(existing)) {
      scheduleRefresh(key, assetID, existing.expiresAt);
      return;
    }

    if (force) cancelFetch(key);
    clearTimer(key);

    const generationAtStart = getSessionGeneration();
    const controller = new AbortController();
    controllers.set(key, controller);

    setEntry(key, {
      key,
      assetID,
      url: existing?.error ? "" : (existing?.url ?? ""),
      expiresAt: existing?.expiresAt ?? NaN,
      error: "",
      loading: true,
    });

    const run = (async () => {
      let transientRetries = 0;
      for (let attempt = 0; attempt <= MAX_SCOPE_RETRIES; attempt++) {
        const loader = loaders.get(key);
        if (!loader || controller.signal.aborted) return;
        if (getSessionGeneration() !== generationAtStart) return;
        try {
          const preview = await loader(controller.signal);
          if (controller.signal.aborted) return;
          if (getSessionGeneration() !== generationAtStart) return;
          if (!preview?.url) throw new Error("头像预览不可用");
          const parsedExpiry = Date.parse(preview.expires_at ?? "");
          const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : NaN;
          retriedBrokenURLs.delete(key);
          setEntry(key, {
            key,
            assetID,
            url: preview.url,
            expiresAt,
            error: "",
            loading: false,
          });
          scheduleRefresh(key, assetID, expiresAt);
          return;
        } catch (err) {
          if (controller.signal.aborted) return;
          if (getSessionGeneration() !== generationAtStart) return;
          const scopeInterrupted =
            isRequestCancellation(err) ||
            (err instanceof RequestError &&
              err.code === "scope_switch_pending");
          if (scopeInterrupted && attempt < MAX_SCOPE_RETRIES) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            continue;
          }
          const transient = isTransientRequestError(err);
          if (
            !scopeInterrupted &&
            transient &&
            transientRetries < TRANSIENT_RETRY_DELAYS_MS.length
          ) {
            const delayMs = TRANSIENT_RETRY_DELAYS_MS[transientRetries++];
            await new Promise<void>((resolve) => {
              const onAbort = () => {
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(() => {
                controller.signal.removeEventListener("abort", onAbort);
                resolve();
              }, delayMs);
              controller.signal.addEventListener("abort", onAbort, {
                once: true,
              });
            });
            attempt--;
            continue;
          }
          if (
            scopeInterrupted ||
            (err instanceof RequestError && err.status === 404)
          ) {
            setEntry(key, {
              key,
              assetID,
              url: "",
              expiresAt: NaN,
              error: "",
              loading: false,
            });
            return;
          }
          setEntry(key, {
            key,
            assetID,
            url: "",
            expiresAt: NaN,
            error: authErrorMessage(err),
            loading: false,
          });
          if (transient) scheduleRecovery(key, assetID);
          return;
        }
      }
    })().finally(() => {
      if (controllers.get(key) === controller) controllers.delete(key);
      if (inflight.get(key) === run) inflight.delete(key);
    });

    inflight.set(key, run);
    return run;
  }

  function retain(key: string, assetID: string, loader: AvatarLoader) {
    loaders.set(key, loader);
    assetIDs.set(key, assetID);
    mountedCounts.set(key, (mountedCounts.get(key) ?? 0) + 1);
    return () => {
      const next = (mountedCounts.get(key) ?? 1) - 1;
      if (next <= 0) {
        mountedCounts.delete(key);
        clearTimer(key);
        if ((visibleCounts.get(key) ?? 0) <= 0) loaders.delete(key);
      } else {
        mountedCounts.set(key, next);
      }
      if (ephemeralOnZeroSubscribers && mountedCounts.size === 0) {
        clear();
      }
    };
  }

  function setVisible(key: string, assetID: string, visible: boolean) {
    const prev = visibleCounts.get(key) ?? 0;
    const next = Math.max(0, prev + (visible ? 1 : -1));
    if (next === 0) {
      visibleCounts.delete(key);
      clearTimer(key);
      return;
    }
    visibleCounts.set(key, next);
    if (visible) void ensureLoaded(key, assetID);
  }

  function retry(key: string, assetID: string) {
    retriedBrokenURLs.delete(key);
    setEntry(key, null);
    return ensureLoaded(key, assetID, { force: true });
  }

  function handleImageError(key: string, assetID: string, failedURL: string) {
    if (!failedURL) return;
    const current = baseStore.getState().entries[key];
    if (!current || current.url !== failedURL) return;
    let tried = retriedBrokenURLs.get(key);
    if (tried?.has(failedURL)) return;
    if (!tried) {
      tried = new Set<string>();
      retriedBrokenURLs.set(key, tried);
    }
    tried.add(failedURL);
    setEntry(key, {
      key,
      assetID,
      url: "",
      expiresAt: NaN,
      error: "",
      loading: false,
    });
    void ensureLoaded(key, assetID, { force: true });
  }

  return {
    ...baseStore,
    retain,
    setVisible,
    ensureLoaded,
    retry,
    handleImageError,
    invalidatePrefix,
    clear,
  };
}

const fallbackAvatarStore = createAvatarStore(true);
const AvatarStoreContext = createContext<AvatarStoreApi | null>(null);
const AvatarErrorSuppressedContext = createContext<boolean>(false);

export function AvatarStoreProvider({
  identity,
  suppressErrors = false,
  children,
}: {
  identity: string;
  suppressErrors?: boolean;
  children: ReactNode;
}) {
  const [store] = useState(() => createAvatarStore(false));
  const previousIdentity = useRef(identity);
  useEffect(() => {
    const prev = previousIdentity.current;
    previousIdentity.current = identity;
    if (prev !== "guest" && prev !== identity) {
      store.clear();
    }
  }, [identity, store]);

  useEffect(() => {
    const unsubscribe = subscribeSessionInvalidation(() => {
      store.clear();
    });
    return () => {
      unsubscribe();
      store.clear();
    };
  }, [store]);

  return (
    <AvatarStoreContext.Provider value={store}>
      <AvatarErrorSuppressedContext.Provider value={suppressErrors}>
        {children}
      </AvatarErrorSuppressedContext.Provider>
    </AvatarStoreContext.Provider>
  );
}

export function useAvatarErrorSuppressed(): boolean {
  return useContext(AvatarErrorSuppressedContext);
}

export function useAvatarStoreApi(): AvatarStoreApi {
  return useContext(AvatarStoreContext) ?? fallbackAvatarStore;
}

export function useAvatarStoreEntry(
  key: string | null,
): AvatarEntry | undefined {
  const store = useAvatarStoreApi();
  return useStore(store, (state) => (key ? state.entries[key] : undefined));
}
