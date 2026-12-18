import axios, {
  AxiosError,
  type AxiosAdapter,
  type AxiosResponse,
  type AxiosRequestConfig,
} from "axios";
import { developmentResponse } from "./development-transport";

export type RequestOptions = Omit<AxiosRequestConfig, "url"> & {
  /** Emitted by @umijs/openapi for multipart uploads. */
  requestType?: "form";
  sessionRecovery?: "auto" | "never";
};

export class RequestError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 0,
    public readonly meta?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "RequestError";
  }
}

// Only original operation IDs are retained in memory; no credentials or browser storage.
const pendingSessionRevocations = new Map<string, string>();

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

let csrfToken: string | null = null;
export function getCSRFToken() {
  return csrfToken;
}
let recoveryHandler: ((signal: AbortSignal) => Promise<void>) | null = null;
let recoveryFlight: Promise<void> | null = null;
let recoveryRevision = 0;
let pendingRenewal: Promise<unknown> | null = null;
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
function recoverSession() {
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
const contextChangeListeners = new Set<() => void>();
export function subscribeContextChange(listener: () => void) {
  contextChangeListeners.add(listener);
  return () => {
    contextChangeListeners.delete(listener);
  };
}
function releaseContextMemory() {
  for (const listener of contextChangeListeners) listener();
}
let sessionGeneration = 0;
const sessionInvalidationListeners = new Set<(generation: number) => void>();
export function getSessionGeneration() {
  return sessionGeneration;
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

let creationScope: string | null = null;
let scopeGeneration = 0;
export function getScopeGeneration() {
  return scopeGeneration;
}
function requestAttempt(signal: AbortSignal) {
  return { signal, isCurrent: () => !signal.aborted };
}
function requestContext(signal: AbortSignal) {
  return {
    ...requestAttempt(signal),
    key: `${sessionGeneration}/${scopeGeneration}`,
    scopeID: creationScope,
    withSignal: (local: AbortSignal) =>
      requestAttempt(AbortSignal.any([signal, local])),
  };
}
export type RequestContext = ReturnType<typeof requestContext>;
let contextController = new AbortController();
let currentContext = requestContext(contextController.signal);
/** Provides the stable snapshot published on private identity or scope changes. */
export function getRequestContext() {
  return currentContext;
}
/** Creates an operation handle for work that publishes after awaiting. */
export function captureRequestContext(callerSignal?: AbortSignal) {
  return callerSignal
    ? currentContext.withSignal(callerSignal)
    : requestAttempt(currentContext.signal);
}
export function sessionCancellation() {
  return new axios.CanceledError("identity_or_scope_changed");
}
export function isRequestCancellation(error: unknown): boolean {
  return axios.isCancel(error);
}
let scopeSwitching = false;
const scopeDeniedListeners = new Set<() => void>();
export function setScopeSwitching(value: boolean) {
  scopeSwitching = value;
}
export function subscribeScopeDenied(listener: () => void) {
  scopeDeniedListeners.add(listener);
  return () => {
    scopeDeniedListeners.delete(listener);
  };
}
export function getCreationScope() {
  return creationScope;
}
function publishContextChange() {
  const retired = contextController;
  contextController = new AbortController();
  currentContext = requestContext(contextController.signal);
  pendingRenewal = null;
  recoveryFlight = null;
  retired.abort();
  releaseContextMemory();
}
export function setCreationScope(scope: string | null) {
  if (creationScope === scope) return;
  creationScope = scope;
  scopeGeneration++;
  publishContextChange();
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

const client = axios.create({
  timeout: 15_000,
  // Same-origin cookies work without enabling cross-origin credentials.
  withCredentials: false,
});

client.interceptors.request.use((config) => {
  if (config.data instanceof FormData) config.headers.delete("Content-Type");
  const method = config.method?.toUpperCase() ?? "GET";
  const snapshot = (
    config as typeof config & {
      identityProof?: {
        csrf: string | null;
        scope: string | null;
        generation: number;
      };
    }
  ).identityProof;
  if (snapshot?.scope) config.headers.set("X-Creation-Scope", snapshot.scope);
  if (snapshot?.csrf && !["GET", "HEAD", "OPTIONS"].includes(method))
    config.headers.set("X-CSRF-Token", snapshot.csrf);
  if (
    !["GET", "HEAD", "OPTIONS"].includes(method) &&
    !config.headers.has("Idempotency-Key")
  ) {
    const pendingKey =
      snapshot?.csrf &&
      snapshot.generation === sessionGeneration &&
      !config.signal?.aborted
        ? sessionRevocationKey(
            method,
            config.url ?? "",
            config.baseURL,
            snapshot.generation,
          )
        : null;
    const original = pendingKey
      ? pendingSessionRevocations.get(pendingKey)
      : undefined;
    const key = original ?? crypto.randomUUID();
    if (pendingKey) pendingSessionRevocations.set(pendingKey, key);
    config.headers.set("Idempotency-Key", key);
  }
  return config;
});

client.interceptors.response.use(undefined, async (error: unknown) => {
  // Preserve Axios cancellation so callers can discard obsolete work.
  if (axios.isCancel(error)) throw error;
  if (!axios.isAxiosError(error)) throw error;
  let data: unknown = error.response?.data;
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    data = await data.text();
  }
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      data = null;
    }
  }
  const problem = data as
    | (Partial<API.Problem> & {
        type?: unknown;
        error?: { type?: unknown; code?: unknown };
      })
    | null;
  const gatewayCode =
    error.config?.url?.startsWith("/api/ai/") && problem?.error
      ? (problem.error.code ?? (problem.type === "error" ? problem.error.type : undefined))
      : undefined;
  throw new RequestError(
    typeof problem?.code === "string"
      ? problem.code
      : typeof gatewayCode === "string"
        ? gatewayCode
        : "request_unconfirmed",
    error.response?.status ?? 0,
    problem?.meta && typeof problem.meta === "object"
      ? problem.meta
      : undefined,
  );
});

/** Transport for generated clients; returns the backend payload unchanged. */
export async function request<T>(
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const local = developmentResponse(url, options);
  if (local) return (await local) as T;
  const { requestType, sessionRecovery = "auto", ...config } = options;
  if (requestType === "form") {
    config.timeout ??= 120_000;
  }
  const method = config.method?.toUpperCase() ?? "GET";
  if (scopeSwitching && !["GET", "HEAD", "OPTIONS"].includes(method))
    throw new RequestError("scope_switch_pending", 409);
  const publicAuth =
    /^\/api\/(auth-policy|invitations\/preview|registrations(?:\/|$)|password-resets(?:\/|$)|session\/(refresh|upgrade)(?:\/|$))/.test(
      url,
    ) ||
    (url === "/api/sessions" && method === "POST");
  const canRecover = sessionRecovery === "auto" && !publicAuth;
  const { signal } = captureRequestContext(
    config.signal as AbortSignal | undefined,
  );
  const generation = sessionGeneration;
  const proof = csrfToken;
  const scope = creationScope;
  const observedRecovery = recoveryRevision;
  try {
    const waiting = pendingRenewal ?? recoveryFlight;
    if (canRecover && waiting) {
      await waitForSession(waiting, signal);
      if (signal.aborted) throw sessionCancellation();
    }
    const outgoing = {
      ...config,
      url,
      signal,
      identityProof: { csrf: proof, scope, generation },
    };
    const response = await client.request<T>(outgoing);
    if (signal.aborted) throw sessionCancellation();
    const pendingKey = sessionRevocationKey(
      method,
      url,
      config.baseURL,
      generation,
    );
    if (
      response.status === 204 &&
      pendingKey &&
      pendingSessionRevocations.get(pendingKey) ===
        response.config.headers.get("Idempotency-Key")
    ) {
      pendingSessionRevocations.delete(pendingKey);
    }
    return response.status === 204 ? (undefined as T) : response.data;
  } catch (error) {
    if (signal.aborted) throw sessionCancellation();
    if (
      scope &&
      url !== "/api/me/spaces" &&
      error instanceof RequestError &&
      error.status === 403 &&
      ![
        "origin_forbidden",
        "origin_mismatch",
        "csrf_invalid",
        "csrf_required",
        "session_invalid",
        "session_cookie_conflict",
      ].includes(error.code)
    )
      for (const listener of [...scopeDeniedListeners]) listener();
    if (
      canRecover &&
      error instanceof RequestError &&
      error.status === 401 &&
      error.code === "access_expired" &&
      recoveryHandler
    ) {
      if (observedRecovery === recoveryRevision)
        await waitForSession(recoverSession()!, signal);
      if (signal.aborted) throw sessionCancellation();
      if (["GET", "HEAD"].includes(method))
        return request<T>(url, { ...options, sessionRecovery: "never" });
      throw error;
    }
    const rejectedPasswordProof =
      ["/api/me/reauthentication", "/api/me/password"].includes(url) &&
      error instanceof RequestError &&
      ["invalid_credentials", "current_password_invalid"].includes(error.code);
    if (
      proof &&
      !publicAuth &&
      !rejectedPasswordProof &&
      error instanceof RequestError &&
      error.status === 401 &&
      error.code !== "access_expired"
    )
      notifySessionInvalidation(generation);
    throw error;
  }
}

export interface ServerEvent {
  id: string;
  event: string;
  data: unknown;
}
/** The generated client supplies the URL and the shared request layer supplies scope/cancellation. */
export function sseAdapter(
  onEvent: (event: ServerEvent) => void,
): AxiosAdapter {
  return async (config) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(config.headers.toJSON()))
      if (value !== undefined && value !== null) headers[key] = String(value);
    const response = await fetch(config.url!, {
      method: "GET",
      headers,
      credentials: "same-origin",
      signal: config.signal as AbortSignal,
      redirect: "error",
    });
    const result: AxiosResponse = {
      data: "",
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers),
      config,
    };
    if (!response.ok) {
      result.data = await response
        .json()
        .catch(() => ({ code: "event_stream_failed" }));
      throw new AxiosError(
        "Event stream failed",
        undefined,
        config,
        undefined,
        result,
      );
    }
    if (
      !response.body ||
      !response.headers.get("content-type")?.startsWith("text/event-stream")
    )
      throw new Error("Invalid event stream response");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    const dispatchFrame = (frame: string) => {
      let id = "",
        event = "message";
      const data: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("id:")) id = line.slice(3).trimStart();
        else if (line.startsWith("event:")) event = line.slice(6).trimStart();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) return;
      const raw = data.join("\n");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      onEvent({ id, event, data: parsed });
    };
    const drainFrames = (flush = false) => {
      let end: number;
      while ((end = pending.indexOf("\n\n")) >= 0) {
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        dispatchFrame(frame);
      }
      if (flush && pending.trim().length > 0) {
        const tail = pending;
        pending = "";
        dispatchFrame(tail);
      }
    };
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          const tail = decoder.decode();
          if (tail) pending = (pending + tail).replace(/\r\n/g, "\n");
          drainFrames(true);
          break;
        }
        pending = (pending + decoder.decode(value, { stream: true })).replace(
          /\r\n/g,
          "\n",
        );
        if (pending.length > 1048576)
          throw new Error("Event frame exceeds limit");
        drainFrames();
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    return result;
  };
}
