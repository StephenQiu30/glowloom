import { RequestError } from "@/lib/request";
import { authErrorMessage } from "@/components/auth/contracts";
export type BatchStatus =
  | "ready"
  | "running"
  | "success"
  | "submitted"
  | "failed"
  | "unknown"
  | "skipped";
export type BatchEntry<T> = {
  id: string;
  label: string;
  row: T;
  requestId: string;
  status: BatchStatus;
  message: string;
};
export type BatchOutcome = {
  message: string;
  status?: "success" | "submitted" | "skipped";
};
export function uncertain(error: unknown) {
  return (
    !(error instanceof RequestError) ||
    error.status === 0 ||
    error.status >= 500 ||
    error.status === 408
  );
}
// A transaction has one outcome for every submitted row. Skipped rows stay untouched.
export async function executeBatch<T>(
  entries: BatchEntry<T>[],
  run: (entries: BatchEntry<T>[]) => Promise<BatchOutcome>,
  update: (entry: BatchEntry<T>) => void,
  signal: AbortSignal,
) {
  const ready = entries.filter((e) => e.status === "ready");
  if (!ready.length || signal.aborted) return;
  function publish(status: BatchStatus, message: string) {
    if (!signal.aborted)
      for (const entry of ready) update({ ...entry, status, message });
  }
  publish("running", "正在处理…");
  try {
    const result = await run(ready);
    publish(result.status ?? "success", result.message);
  } catch (error) {
    if (uncertain(error)) publish("unknown", "响应未确认，请先核实操作结果。");
    else publish("failed", authErrorMessage(error));
  }
}
