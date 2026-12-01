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
let stdoutBlocked = false;
let dropped = 0;
let instance: string | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;

export function bffLoggingEnabled() {
  const mode = process.env.GLOWLOOM_LOG_MODE;
  return (
    mode === "vector" ||
    ((!mode || mode === "legacy") &&
      (process.env.GLOWLOOM_LOG_INGEST_TOKEN?.length ?? 0) >= 32)
  );
}

export function recordBffResponse(
  request: string,
  started: number,
  status: number,
) {
  const mode = process.env.GLOWLOOM_LOG_MODE;
  if (mode === "off") return;
  if (mode === "vector") {
    if (stdoutBlocked) {
      dropped = Math.min(2147483647, dropped + 1);
      return;
    }
    const accepted = process.stdout.write(
      JSON.stringify({
        source_drops: dropped,
        instance_id: (instance ??= crypto.randomUUID()),
        event: "glowloom.http",
        event_id: crypto.randomUUID(),
        request_id: request,
        occurred_at: new Date().toISOString(),
        duration_ms: Math.min(86400000, Math.max(0, Date.now() - started)),
        status,
      }) + "\n",
    );
    dropped = 0;
    if (!accepted) {
      stdoutBlocked = true;
      process.stdout.once("drain", () => {
        stdoutBlocked = false;
      });
    }
    return;
  }
  const token = process.env.GLOWLOOM_LOG_INGEST_TOKEN;
  if (!token || token.length < 32) return;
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
          signal: AbortSignal.timeout(2000),
          cache: "no-store",
          redirect: "error",
        },
      );
      if (!response.ok && response.status !== 409 && response.status !== 422)
        break;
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
