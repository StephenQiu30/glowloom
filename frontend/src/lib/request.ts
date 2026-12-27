import { activityScreen } from "./activity-screen";
import axios, {
  AxiosError,
  type AxiosAdapter,
  type AxiosResponse,
  type AxiosRequestConfig,
} from "axios";
import { developmentResponse } from "./development-transport";
import {
  captureRequestContext,
  clearPendingIdempotencyKey,
  getCreationScope,
  getCSRFToken,
  getPendingSessionWait,
  getRecoveryRevision,
  getSessionGeneration,
  hasSessionRecovery,
  isScopeSwitching,
  notifyScopeDenied,
  notifySessionInvalidation,
  recoverSession,
  resolveIdempotencyKey,
} from "./session-context";

export {
  captureRequestContext,
  getCreationScope,
  getCSRFToken,
  getRequestContext,
  getScopeGeneration,
  getSessionGeneration,
  notifyScopeDenied,
  notifySessionInvalidation,
  setCreationScope,
  setCSRFToken,
  setScopeSwitching,
  setSessionRecovery,
  subscribeContextChange,
  subscribeScopeDenied,
  subscribeSessionInvalidation,
  trackSessionRenewal,
  type RequestContext,
} from "./session-context";
import { readServerEvents, type ServerEvent } from "./sse-adapter";
export { type ServerEvent } from "./sse-adapter";

export type RequestOptions = Omit<AxiosRequestConfig, "url"> & {
  /** Emitted by @umijs/openapi for multipart uploads. */
  requestType?: "form";
  sessionRecovery?: "auto" | "never";
  /** Source side of an explicit personal-to-team copy. Never used for writes. */
  personalSourceScope?: string;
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

export function isRequestCancellation(error: unknown): boolean {
  return axios.isCancel(error);
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
// Original files are also hidden behind a 404 after a role downgrade.
// An unrelated missing resource or preview must not trigger a space refresh.
const ORIGINAL_MEDIA_PATH =
  /^\/api\/(?:media\/library\/items\/[^/]+\/download|projects\/[^/]+\/media\/[^/]+\/(?:download|original))$/;
const PUBLIC_AUTH_PATH =
  /^\/api\/(auth-policy|invitations\/preview|registrations(?:\/|$)|password-resets(?:\/|$)|session\/(refresh|upgrade)(?:\/|$))/;
const NON_SCOPE_FORBIDDEN_CODES = new Set([
  "origin_forbidden",
  "origin_mismatch",
  "csrf_invalid",
  "csrf_required",
  "session_invalid",
  "session_cookie_conflict",
]);

type RequestSnapshot = {
  csrf: string | null;
  scope: string | null;
  generation: number;
};

/** Pure Axios HTTP instance shared by all @umijs/openapi generated clients. */
export const httpClient = axios.create({
  timeout: 15_000,
  withCredentials: false,
});

httpClient.interceptors.request.use((config) => {
  if (
    typeof window !== "undefined" &&
    config.url?.startsWith("/api/") &&
    !config.baseURL
  ) {
    config.headers.set(
      "X-Glowloom-Screen",
      activityScreen(window.location.pathname),
    );
  }
  if (config.data instanceof FormData) config.headers.delete("Content-Type");
  const method = config.method?.toUpperCase() ?? "GET";
  const snapshot = (
    config as typeof config & { identityProof?: RequestSnapshot }
  ).identityProof;
  if (snapshot?.scope) config.headers.set("X-Creation-Scope", snapshot.scope);
  if (snapshot?.csrf && !READ_METHODS.has(method)) {
    config.headers.set("X-CSRF-Token", snapshot.csrf);
  }
  if (!READ_METHODS.has(method) && !config.headers.has("Idempotency-Key")) {
    config.headers.set(
      "Idempotency-Key",
      resolveIdempotencyKey(
        method,
        config.url ?? "",
        config.baseURL,
        snapshot?.generation ?? getSessionGeneration(),
        snapshot?.csrf ?? null,
        Boolean(config.signal?.aborted),
      ),
    );
  }
  return config;
});

httpClient.interceptors.response.use(undefined, async (error: unknown) => {
  if (axios.isCancel(error) || !axios.isAxiosError(error)) throw error;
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
        error?: { code?: unknown; type?: unknown };
      })
    | null;
  const code =
    typeof problem?.code === "string"
      ? problem.code
      : typeof problem?.error?.code === "string"
        ? problem.error.code
        : typeof problem?.error?.type === "string"
          ? problem.error.type
          : "request_unconfirmed";
  throw new RequestError(
    code,
    error.response?.status ?? 0,
    problem?.meta && typeof problem.meta === "object"
      ? problem.meta
      : undefined,
  );
});

/** Transport entry point used by @umijs/openapi generated API modules. */
export async function request<T>(
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const local = developmentResponse(url, options);
  if (local) return (await local) as T;

  const {
    requestType,
    personalSourceScope,
    sessionRecovery = "auto",
    ...config
  } = options;
  if (requestType === "form") config.timeout ??= 120_000;

  const method = config.method?.toUpperCase() ?? "GET";
  if (isScopeSwitching() && !READ_METHODS.has(method)) {
    throw new RequestError("scope_switch_pending", 409);
  }

  const publicAuth =
    PUBLIC_AUTH_PATH.test(url) ||
    (url === "/api/sessions" && method === "POST");
  const canRecover = sessionRecovery === "auto" && !publicAuth;
  const { signal } = captureRequestContext(
    config.signal as AbortSignal | undefined,
  );
  const generation = getSessionGeneration();
  const proof = getCSRFToken();
  if (
    personalSourceScope !== undefined &&
    (method !== "GET" ||
      config.params?.scope !== "personal" ||
      !/^\/api\/media\/library(?:\/items\/[a-f\d-]{36}(?:\/preview)?)?$/i.test(
        url,
      ) ||
      !/^[a-f\d-]{36}$/i.test(personalSourceScope))
  )
    throw new RequestError("invalid_creation_scope", 422);
  const scope = personalSourceScope ?? getCreationScope();
  const observedRecovery = getRecoveryRevision();

  try {
    const waiting = getPendingSessionWait();
    if (canRecover && waiting) {
      await waitForSession(waiting, signal);
      if (signal.aborted) throw sessionCancellation();
    }
    const response = await httpClient.request<T>({
      ...config,
      url,
      signal,
      identityProof: { csrf: proof, scope, generation },
    } as AxiosRequestConfig);
    if (signal.aborted) throw sessionCancellation();
    if (response.status === 204) {
      clearPendingIdempotencyKey(
        method,
        url,
        config.baseURL,
        generation,
        response.config.headers.get("Idempotency-Key"),
      );
      return undefined as T;
    }
    return response.data;
  } catch (error) {
    if (signal.aborted) throw sessionCancellation();
    if (
      scope &&
      url !== "/api/me/spaces" &&
      error instanceof RequestError &&
      ((error.status === 403 && !NON_SCOPE_FORBIDDEN_CODES.has(error.code)) ||
        (error.status === 404 &&
          method === "GET" &&
          ORIGINAL_MEDIA_PATH.test(url)))
    ) {
      notifyScopeDenied();
    }
    if (
      canRecover &&
      error instanceof RequestError &&
      error.status === 401 &&
      error.code === "access_expired" &&
      hasSessionRecovery()
    ) {
      if (observedRecovery === getRecoveryRevision()) {
        await waitForSession(recoverSession()!, signal);
      }
      if (signal.aborted) throw sessionCancellation();
      if (method === "GET" || method === "HEAD") {
        return request<T>(url, { ...options, sessionRecovery: "never" });
      }
      throw error;
    }
    const rejectedPasswordProof =
      (url === "/api/me/reauthentication" ||
        url === "/api/me/password" ||
        url === "/api/platform/users/batch" ||
        url === "/api/platform/teams/batch") &&
      error instanceof RequestError &&
      (error.code === "invalid_credentials" ||
        error.code === "current_password_invalid");
    if (
      proof &&
      !publicAuth &&
      !rejectedPasswordProof &&
      error instanceof RequestError &&
      error.status === 401 &&
      error.code !== "access_expired"
    ) {
      notifySessionInvalidation(generation);
    }
    throw error;
  }
}

export function sessionCancellation() {
  return new axios.CanceledError("identity_or_scope_changed");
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

/** Axios adapter that consumes a text/event-stream response while keeping shared interceptors & cancellation. */
export function sseAdapter(
  onEvent: (event: ServerEvent) => void,
): AxiosAdapter {
  return async (config) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(config.headers.toJSON())) {
      if (value !== undefined && value !== null) headers[key] = String(value);
    }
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
    ) {
      throw new Error("Invalid event stream response");
    }

    await readServerEvents(response.body, onEvent);
    return result;
  };
}
