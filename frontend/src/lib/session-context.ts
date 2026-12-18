import axios from "axios";

let csrfToken: string | null = null;
let creationScope: string | null = null;
let sessionGeneration = 0;
let scopeGeneration = 0;
let scopeSwitching = false;

let recoveryHandler: ((signal: AbortSignal) => Promise<void>) | null = null;
let recoveryFlight: Promise<void> | null = null;
let recoveryRevision = 0;
let pendingRenewal: Promise<unknown> | null = null;

const contextChangeListeners = new Set<() => void>();
const sessionInvalidationListeners = new Set<(generation: number) => void>();
const scopeDeniedListeners = new Set<() => void>();

// Retained in memory only for in-flight session revocation idempotency retries.
const pendingSessionRevocations = new Map<string, string>();

function requestAttempt(signal: AbortSignal) {
  return { signal, isCurrent: () => !signal.aborted };
}

function createRequestContext(signal: AbortSignal) {
  return {
    ...requestAttempt(signal),
    key: `${sessionGeneration}/${scopeGeneration}`,
    scopeID: creationScope,
    withSignal: (local: AbortSignal) =>
      requestAttempt(AbortSignal.any([signal, local])),
  };
}

export type RequestContext = ReturnType<typeof createRequestContext>;

let contextController = new AbortController();
let currentContext = createRequestContext(contextController.signal);

function publishContextChange() {
  const retired = contextController;
  contextController = new AbortController();
  currentContext = createRequestContext(contextController.signal);
  pendingRenewal = null;
  recoveryFlight = null;
  retired.abort();
  for (const listener of contextChangeListeners) listener();
}

export function getCSRFToken() {
  return csrfToken;
}

/** Session-bound proof stays in memory and is cleared on identity loss. */
export function setCSRFToken(token: string | null) {
  if (csrfToken === token) return;
  csrfToken = token;
  sessionGeneration++;
  if (creationScope !== null) {
    creationScope = null;
    scopeGeneration++;
  }
  scopeSwitching = false;
  pendingSessionRevocations.clear();
  publishContextChange();
}

export function getCreationScope() {
  return creationScope;
}

export function setCreationScope(scope: string | null) {
  if (creationScope === scope) return;
  creationScope = scope;
  scopeGeneration++;
  publishContextChange();
}

export function isScopeSwitching() {
  return scopeSwitching;
}

export function setScopeSwitching(value: boolean) {
  scopeSwitching = value;
}

export function getSessionGeneration() {
  return sessionGeneration;
}

export function getScopeGeneration() {
  return scopeGeneration;
}

export function getRequestContext() {
  return currentContext;
}

export function captureRequestContext(callerSignal?: AbortSignal) {
  return callerSignal
    ? currentContext.withSignal(callerSignal)
    : requestAttempt(currentContext.signal);
}

export function sessionCancellation() {
  return new axios.CanceledError("identity_or_scope_changed");
}

export function subscribeContextChange(listener: () => void) {
  contextChangeListeners.add(listener);
  return () => {
    contextChangeListeners.delete(listener);
  };
}

export function subscribeSessionInvalidation(
  listener: (generation: number) => void,
) {
  sessionInvalidationListeners.add(listener);
  return () => {
    sessionInvalidationListeners.delete(listener);
  };
}

/** A delayed response can invalidate only the exact identity generation that sent it. */
export function notifySessionInvalidation(generation: number) {
  if (generation !== sessionGeneration || !csrfToken) return;
  for (const listener of [...sessionInvalidationListeners])
    listener(generation);
}

export function subscribeScopeDenied(listener: () => void) {
  scopeDeniedListeners.add(listener);
  return () => {
    scopeDeniedListeners.delete(listener);
  };
}

export function notifyScopeDenied() {
  for (const listener of [...scopeDeniedListeners]) listener();
}

/** Consumer port: every renewal source publishes its pending work before writes. */
export function trackSessionRenewal(pending: Promise<unknown> | null) {
  pendingRenewal = pending;
  if (!pending) return;
  void pending
    .then(
      () => {
        if (pendingRenewal === pending) ++recoveryRevision;
      },
      () => {},
    )
    .finally(() => {
      if (pendingRenewal === pending) pendingRenewal = null;
    });
}

export function setSessionRecovery(handler: typeof recoveryHandler) {
  recoveryHandler = handler;
  recoveryFlight = null;
}

export function getPendingSessionWait(): Promise<unknown> | null {
  return pendingRenewal ?? recoveryFlight;
}

export function getRecoveryRevision(): number {
  return recoveryRevision;
}

export function hasSessionRecovery(): boolean {
  return recoveryHandler !== null;
}

export function recoverSession(): Promise<void> | null {
  if (!recoveryFlight && recoveryHandler) {
    const signal = contextController.signal;
    const pending = recoveryHandler(signal).then(() => {
      if (recoveryFlight === pending) ++recoveryRevision;
    });
    if (!signal.aborted) recoveryFlight = pending;
    void pending
      .finally(() => {
        if (recoveryFlight === pending) recoveryFlight = null;
      })
      .catch(() => {});
    return pending;
  }
  return recoveryFlight;
}

export function waitForSession<T>(
  pending: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return pending;
  if (signal.aborted) return Promise.reject(new axios.CanceledError());
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new axios.CanceledError());
    signal.addEventListener("abort", cancel, { once: true });
    pending
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

export function resolveIdempotencyKey(
  method: string,
  url: string,
  baseURL: string | undefined,
  generation: number,
  csrf: string | null,
  aborted: boolean,
): string {
  const key = sessionRevocationKey(method, url, baseURL, generation);
  if (!key || !csrf || generation !== sessionGeneration || aborted) {
    return crypto.randomUUID();
  }
  const existing = pendingSessionRevocations.get(key);
  if (existing) return existing;
  const created = crypto.randomUUID();
  pendingSessionRevocations.set(key, created);
  return created;
}

export function clearPendingIdempotencyKey(
  method: string,
  url: string,
  baseURL: string | undefined,
  generation: number,
  usedKey: unknown,
) {
  const key = sessionRevocationKey(method, url, baseURL, generation);
  if (key && pendingSessionRevocations.get(key) === usedKey) {
    pendingSessionRevocations.delete(key);
  }
}

function sessionRevocationKey(
  method: string,
  url: string,
  baseURL: string | undefined,
  generation: number,
): string | null {
  const single =
    method === "DELETE" &&
    /^\/api\/sessions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      url,
    );
  const batch = method === "POST" && url === "/api/me/sessions/revoke-others";
  return single || batch
    ? JSON.stringify([generation, baseURL ?? "", method, url])
    : null;
}
