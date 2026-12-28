import {setTimeout as delay} from 'node:timers/promises';
import {resolveToolEffect} from '@/modules/tool-calling/tool-policy.service.js';
import {
  asRecord,
  type UnknownRecord,
} from '@/modules/tool-calling/canvas-read-projection.helper.js';

const DEFAULT_WAIT_SLICE_MS = 25_000;
const DEFAULT_MAX_WAIT_MS = 120_000;

export interface TaskProgressUpdate {
  taskIds: string[];
  completed: number;
  total: number;
  status: 'running' | 'completed' | 'failed' | 'yielded_pending';
}

export interface ExternalTaskToolLike {
  execute?: (
    input: Record<string, unknown>,
    context?: unknown,
  ) => Promise<unknown>;
  [key: string]: unknown;
}

export interface ExternalTaskWaiterOptions {
  binding?: {submit: string; wait: string} | undefined;
  entries: Array<[string, ExternalTaskToolLike]>;
  checkInput?: ((toolName: string, input: unknown) => void) | undefined;
  reserveStep: (toolName: string) => Promise<void>;
  onTaskProgress?:
    ((update: TaskProgressUpdate) => Promise<void> | void) | undefined;
  maxTaskWaitMs?: number | undefined;
  waitSliceMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export function extractPendingTaskIds(payload: unknown): string[] {
  const record = asRecord(payload);
  if (!record) return [];
  const status =
    typeof record.status === 'string' ? record.status.toLowerCase() : '';
  if (status && !['queued', 'pending', 'running'].includes(status)) {
    return [];
  }
  if (Array.isArray(record.taskIds)) {
    return record.taskIds.filter((id): id is string => typeof id === 'string');
  }
  if (typeof record.taskId === 'string') {
    return [record.taskId];
  }
  if (typeof record.task_id === 'string') {
    return [record.task_id];
  }
  return [];
}

function isTerminalTask(task: UnknownRecord): {
  done: boolean;
  failed: boolean;
} {
  const status = String(task.status ?? task.state ?? '').toLowerCase();
  if (status === 'completed' || status === 'succeeded' || status === 'ready') {
    return {done: true, failed: false};
  }
  if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
    return {done: true, failed: true};
  }
  return {done: false, failed: false};
}

export function createExternalTaskWaiter(
  options: ExternalTaskWaiterOptions,
): (taskIds: string[], initialResult: unknown) => Promise<unknown> {
  const {binding, entries} = options;
  const taskWaitTool =
    binding && entries.find(([name]) => name === binding.wait)?.[1];
  if (
    binding &&
    (!binding.wait ||
      binding.submit === binding.wait ||
      !entries.some(([name]) => name === binding.submit) ||
      !taskWaitTool?.execute ||
      resolveToolEffect(taskWaitTool) !== 'read')
  ) {
    throw new Error('task_wait_binding_invalid');
  }

  return async function awaitSubmittedTasks(
    taskIds: string[],
    initialResult: unknown,
  ): Promise<unknown> {
    if (taskIds.length === 0) return initialResult;
    if (!binding || !taskWaitTool?.execute) return initialResult;
    if (
      taskIds.length > 100 ||
      new Set(taskIds).size !== taskIds.length ||
      taskIds.some(id => !id.trim())
    ) {
      throw new Error('task_wait_identity_invalid');
    }

    const maxWaitMs = options.maxTaskWaitMs ?? DEFAULT_MAX_WAIT_MS;
    const sliceMs = Math.min(
      DEFAULT_WAIT_SLICE_MS,
      options.waitSliceMs ?? DEFAULT_WAIT_SLICE_MS,
    );
    const deadline = Date.now() + maxWaitMs;
    const observed = new Map<string, UnknownRecord>();

    while (Date.now() < deadline) {
      options.signal?.throwIfAborted();
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const query = {taskIds, timeoutMs: Math.min(sliceMs, remainingMs)};
      options.checkInput?.(binding.wait, query);
      await options.reserveStep(binding.wait);
      options.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(Math.max(1, Math.ceil(remainingMs)));
      const signal = options.signal
        ? AbortSignal.any([timeout, options.signal])
        : timeout;
      let response: unknown;
      try {
        response = await taskWaitTool.execute(query, {abortSignal: signal});
      } catch (error) {
        options.signal?.throwIfAborted();
        if (timeout.aborted) break;
        throw error;
      }
      options.signal?.throwIfAborted();
      const batch = asRecord(response)?.tasks;
      if (!Array.isArray(batch) || batch.length > taskIds.length) {
        throw new Error('task_wait_receipt_invalid');
      }
      const updated = new Set<string>();
      for (const row of batch) {
        const task = asRecord(row);
        if (!task) throw new Error('task_wait_receipt_invalid');
        const id =
          typeof task.id === 'string'
            ? task.id
            : typeof task.taskId === 'string'
              ? task.taskId
              : typeof task.task_id === 'string'
                ? task.task_id
                : undefined;
        if (!id || !taskIds.includes(id) || updated.has(id)) {
          throw new Error('task_wait_identity_mismatch');
        }
        updated.add(id);
        const previous = observed.get(id);
        if (!previous || !isTerminalTask(previous).done) observed.set(id, task);
      }

      let completed = 0;
      let failed = 0;
      for (const id of taskIds) {
        const task = observed.get(id);
        if (!task) continue;
        const state = isTerminalTask(task);
        if (state.done) {
          if (state.failed) failed += 1;
          else completed += 1;
        }
      }

      await options.onTaskProgress?.({
        taskIds,
        completed,
        total: taskIds.length,
        status:
          failed > 0
            ? 'failed'
            : completed === taskIds.length
              ? 'completed'
              : 'running',
      });

      if (completed + failed === taskIds.length) {
        return {
          status: failed > 0 ? 'failed' : 'completed',
          taskIds,
          tasks: taskIds.map(id => observed.get(id)),
        };
      }

      await delay(
        Math.min(200, Math.max(0, deadline - Date.now())),
        undefined,
        {signal: options.signal},
      );
    }

    await options.onTaskProgress?.({
      taskIds,
      completed: [...observed.values()].filter(
        task => isTerminalTask(task).done && !isTerminalTask(task).failed,
      ).length,
      total: taskIds.length,
      status: 'yielded_pending',
    });

    return {
      status: 'yielded_pending',
      taskIds,
      tasks: taskIds.map(id => observed.get(id) ?? {id, status: 'running'}),
      message:
        '异步媒体任务仍在后台生成中，已安全让出本轮回合，请待任务完成后继续。',
    };
  };
}
