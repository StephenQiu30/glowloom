"use client";
import { useEffect, useState } from "react";
import { listProjectOperations } from "@/api/operations";
import { RequestError, sseAdapter } from "@/lib/request";

function progress(raw: unknown) {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("parsed" in raw) ||
    !("total" in raw) ||
    !("version" in raw)
  )
    return;
  const { parsed, total, version } = raw;
  if (
    typeof version === "string" &&
    typeof parsed === "number" &&
    typeof total === "number" &&
    Number.isSafeInteger(parsed) &&
    Number.isSafeInteger(total) &&
    parsed >= 0 &&
    parsed <= total &&
    total > 0
  )
    return { version, text: `已解析 ${parsed}/${total} 集` };
}

// Notifications carry hints only. Resubscription always reconciles both
// projections, including commits missed while the tab was offline.
export function useStudioEvents(
  owner: string,
  pid: string,
  canvas: string | undefined,
  tasks: () => Promise<unknown>,
  book: () => Promise<unknown>,
) {
  const key = JSON.stringify([owner, pid, canvas]);
  const [state, setState] = useState<{
    key: string;
    parsed?: ReturnType<typeof progress>;
    denied?: boolean;
  }>();
  useEffect(() => {
    let disposed = false,
      attempt = 0,
      denied = false;
    let controller: AbortController | undefined,
      retry: number | undefined,
      idle: number | undefined;
    function stop() {
      window.clearTimeout(retry);
      window.clearTimeout(idle);
      controller?.abort();
      controller = undefined;
    }
    async function connect() {
      stop();
      if (disposed || denied || document.hidden || !navigator.onLine) return;
      const current = new AbortController();
      controller = current;
      function reset() {
        window.clearTimeout(idle);
        idle = window.setTimeout(() => current.abort(), 45000);
      }
      reset();
      try {
        await listProjectOperations(
          { pid },
          {
            signal: current.signal,
            headers: { Accept: "text/event-stream" },
            adapter: sseAdapter(({ event, data }) => {
              if (disposed || controller !== current || current.signal.aborted)
                return;
              reset();
              attempt = 0;
              if (event === "revoked") {
                denied = true;
                setState({ key, denied: true });
                stop();
                return;
              }
              if (event === "tasks" || event === "resync")
                void tasks().catch(() => {});
              if (event === "book" || event === "resync")
                void book().catch(() => {});
              if (
                event === "analysis" ||
                event === "resync" ||
                event === "book"
              )
                setState({ key, parsed: progress(data) });
            }),
          },
        );
      } catch (error) {
        if (
          !disposed &&
          controller === current &&
          error instanceof RequestError &&
          [401, 403, 404].includes(error.status)
        ) {
          denied = true;
          setState({ key, denied: true });
          stop();
        }
      } finally {
        if (!disposed && !denied && controller === current) {
          window.clearTimeout(idle);
          setState({ key });
          retry = window.setTimeout(
            () => void connect(),
            Math.min(30000, 1000 * 2 ** attempt++),
          );
        }
      }
    }
    const restart = () => void connect();
    document.addEventListener("visibilitychange", restart);
    window.addEventListener("online", restart);
    window.addEventListener("offline", stop);
    restart();
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", restart);
      window.removeEventListener("online", restart);
      window.removeEventListener("offline", stop);
    };
  }, [key, pid, tasks, book]);
  return state?.key === key ? state : undefined;
}
