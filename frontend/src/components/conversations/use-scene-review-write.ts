"use client";
import { useRef, useState } from "react";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";

// A lost response retains the original body and request key until the creator
// retries or returns to the freshly loaded list.
export function useSceneReviewWrite(done: () => void) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [retry, setRetry] = useState<(() => Promise<unknown>) | null>(null);
  const [stale, setStale] = useState(false);
  async function write(action: () => Promise<unknown>) {
    if (busy.current || stale) return;
    busy.current = true;
    setPending(true);
    setFailure("");
    try {
      await action();
      setRetry(null);
      done();
    } catch (e) {
      const status = e instanceof RequestError ? e.status : undefined;
      const conflict =
        status === 409 || status === 404 || status === 403 || status === 401;
      setStale(conflict);
      if (!status || status >= 500 || status === 408) {
        setRetry(() => action);
        setFailure("还没收到保存结果，可以用原请求重试。");
      } else {
        setRetry(null);
        setFailure(
          status === 409
            ? "内容已更新，请返回列表重新核对。"
            : readErrorMessage(e),
        );
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return {
    locked: pending || stale || !!retry,
    pending,
    write,
    failure,
    retry: retry ? () => void write(retry) : null,
  };
}
