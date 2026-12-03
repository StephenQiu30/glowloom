import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestTraceContext {
  traceparent?: string;
  runId?: string;
  actorId?: string;
  projectId?: string;
}

const storage = new AsyncLocalStorage<RequestTraceContext>();

export function runWithTraceContext<T>(
  context: RequestTraceContext,
  callback: () => T,
): T {
  const current = storage.getStore();
  return storage.run({ ...current, ...context }, callback);
}

export function getTraceContext(): RequestTraceContext | undefined {
  return storage.getStore();
}
