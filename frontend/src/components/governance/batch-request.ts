import { checkUserBatchReceipts } from "@/api/identity";
import { RequestError, type RequestOptions } from "@/lib/request";
import type { BatchEntry } from "./batch-execution";

type Versioned = { revision?: string };
export type BatchPage<P, Q = RequestOptions["params"]> = {
  params: Q;
  apply: (page: P | undefined) => void;
};

export async function submitBatch<T extends Versioned, P>(
  send: (body: API.BatchRequest, options?: RequestOptions) => Promise<P>,
  action: string,
  entries: BatchEntry<T>[],
  signal: AbortSignal,
  page?: BatchPage<P>,
  reason?: string,
  password?: string,
) {
  const targets = entries.map(({ id, row, requestId }) => ({
    id,
    expected_revision: row.revision,
    request_id: requestId,
  }));
  const result = await send(
    {
      action,
      targets,
      ...(reason ? { reason } : {}),
      ...(password ? { password } : {}),
    },
    { signal, params: page?.params, sessionRecovery: "never" },
  );
  if (!signal.aborted) page?.apply(result);
}
export async function recoverAccounts<T extends Versioned>(
  action: string,
  entries: BatchEntry<T>[],
  signal: AbortSignal,
  page?: BatchPage<API.PlatformUserPageView>,
) {
  try {
    await submitBatch(checkUserBatchReceipts, action, entries, signal, page);
    return { message: "已找到原操作成功回执" };
  } catch (e) {
    if (e instanceof RequestError && e.status === 404) return;
    throw e;
  }
}
