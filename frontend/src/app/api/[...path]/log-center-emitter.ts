import { getBackendOrigin } from "@/server/backend-origin";

type Receipt = {
  id: string;
  request: string;
  at: string;
  instance: string;
  dropped: number;
  duration: number;
  status: number;
};
const queue: Receipt[] = [];
let flushing = false;
let dropped = 0;
let instance: string | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

function ingestToken() {
  const mode = process.env.GLOWLOOM_LOG_MODE;
  const token = process.env.GLOWLOOM_LOG_INGEST_TOKEN;
  if ((!mode || mode === "kafka") && token && token.length >= 32) return token;
}

export function bffLoggingEnabled() {
  return Boolean(ingestToken());
}

export function recordBffResponse(
  request: string,
  started: number,
  status: number,
) {
  const token = ingestToken();
  if (!token) return;
  if (queue.length >= 512) {
    dropped = Math.min(2147483647, dropped + 1);
    return;
  }
  queue.push({
    id: crypto.randomUUID(),
    instance: (instance ??= crypto.randomUUID()),
    dropped,
    request,
    at: new Date().toISOString(),
    duration: Math.min(86400000, Math.max(0, Date.now() - started)),
    status,
  });
  dropped = 0;
  if (!flushing && !retry) void flush(token);
}
async function flush(token: string) {
  flushing = true;
  try {
    while (queue.length) {
      const response = await fetch(
        new URL("/internal/log-center/web", getBackendOrigin()),
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(queue[0]),
          signal: AbortSignal.timeout(4000),
          cache: "no-store",
          redirect: "error",
        },
      );
      const status = response.status;
      const ok = response.ok;
      await response.body?.cancel().catch(() => {});
      if (!ok && status !== 409 && status !== 422) break;
      if (status === 422) dropped = Math.min(2147483647, dropped + 1);
      queue.shift();
    }
  } catch {
    /* The originating HTTP response has already completed. Retry the same event identity. */
  } finally {
    flushing = false;
    if (queue.length) {
      retry = setTimeout(() => {
        retry = undefined;
        void flush(token);
      }, 5000);
      retry.unref?.();
    }
  }
}
