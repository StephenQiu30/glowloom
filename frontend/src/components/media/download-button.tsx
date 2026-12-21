"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { RequestError } from "@/lib/request";

/** The caller supplies a generated API function; this component only saves its result. */
export function DownloadButton({
  load,
  filename,
  children,
  signal,
  variant = "outline",
  size,
}: {
  load: () => Promise<Blob>;
  filename: string;
  children: ReactNode;
  signal?: AbortSignal;
  variant?: ComponentProps<typeof Button>["variant"];
  size?: ComponentProps<typeof Button>["size"];
}) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function download() {
    if (busy.current || signal?.aborted) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const blob = await load();
      if (signal?.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch (cause) {
      if (!signal?.aborted)
        setError(
          cause instanceof RequestError &&
            (cause.status === 403 || cause.status === 404)
            ? "此文件暂不可下载。"
            : "下载失败，请重试。",
        );
    } finally {
      busy.current = false;
      if (!signal?.aborted) setPending(false);
    }
  }
  return (
    <span className="inline-flex flex-col gap-1">
      <Button
        variant={variant}
        size={size}
        disabled={pending}
        onClick={() => void download()}
      >
        {pending ? "正在下载…" : children}
      </Button>
      {error && <FeedbackToast message={error} />}
    </span>
  );
}
