import {Injectable} from '@nestjs/common';
import {ZodError} from 'zod';
import {setTimeout as delay} from 'node:timers/promises';
import {isMcpToolError} from '@/common/mcp-envelope.helper.js';
import {canonicalToolName} from '@/modules/tool-calling/tool-capability.policy.js';
import {
  canReplayRead,
  resolveToolEffect,
  type ToolEffect,
} from '@/modules/tool-calling/tool-policy.service.js';

export type ToolErrorCategory =
  | 'validation_error'
  | 'transient_error'
  | 'conflict_error'
  | 'permission_or_billing_error'
  | 'execution_error';

export interface ToolTelemetryEvent {
  toolName: string;
  effect: ToolEffect | 'unknown';
  durationMs: number;
  retryCount: number;
  ok: boolean;
  errorCategory?: ToolErrorCategory;
}

// Node fetch hides the socket error in cause. A generic fetch failure may
// also be a certificate or policy error; never authorize replay on that alone.
function lostConnection(error: unknown) {
  if (!(error instanceof TypeError) || error.message !== 'fetch failed')
    return false;
  const cause = error.cause;
  return (
    !!cause &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'EPIPE',
      'EAI_AGAIN',
      'UND_ERR_SOCKET',
      'UND_ERR_CONNECT_TIMEOUT',
    ].includes(cause.code)
  );
}

export function classifyToolError(error: unknown): ToolErrorCategory {
  if (error instanceof ZodError) return 'validation_error';
  const msg = (
    error instanceof Error ? error.message : String(error ?? '')
  ).toLowerCase();
  if (
    msg.includes('forbidden') ||
    msg.includes('unauthorized') ||
    msg.includes('permission') ||
    msg.includes('budget') ||
    msg.includes('billable') ||
    msg.includes('approval')
  ) {
    return 'permission_or_billing_error';
  }
  if (
    msg.includes('revision_conflict') ||
    msg.includes('canvas_context_changed') ||
    msg.includes('circuit')
  ) {
    return 'conflict_error';
  }
  if (
    lostConnection(error) ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('429') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('rate limit') ||
    msg.includes('temporarily unavailable')
  ) {
    return 'transient_error';
  }
  return 'execution_error';
}

/**
 * Intent-Scoped Tool Pruning & Supervised Execution Layer (Design 56 §4.2):
 *
 * Supervises tool execution with read-only exponential backoff retry (max 2),
 *    zero blind retries on write tools, structured validation self-repair hints,
 *    and unified latency/category telemetry.
 */
@Injectable()
export class ToolOrchestratorService {
  superviseToolset<T extends Record<string, unknown>>(
    toolset: T,
    options: {
      maxReadRetries?: number;
      baseRetryDelayMs?: number;
      signal?: AbortSignal;
      beforeRetry?: (name: string) => Promise<void>;
      onTelemetry?: (event: ToolTelemetryEvent) => void;
    } = {},
  ): T {
    const maxReadRetries = Math.max(
      0,
      Math.min(3, options.maxReadRetries ?? 2),
    );
    const baseDelayMs = Math.max(0, options.baseRetryDelayMs ?? 300);

    const report = (event: ToolTelemetryEvent) => {
      try {
        options.onTelemetry?.(event);
      } catch {
        // A tracing outage must never turn a successful call into another attempt.
      }
    };
    const wrapped: Record<string, unknown> = {};
    for (const [name, resource] of Object.entries(toolset)) {
      if (
        !resource ||
        typeof resource !== 'object' ||
        !('execute' in resource) ||
        typeof (resource as {execute?: unknown}).execute !== 'function'
      ) {
        wrapped[name] = resource;
        continue;
      }
      const effect = resolveToolEffect(resource);
      const retries = canReplayRead(name, resource) ? maxReadRetries : 0;
      const originalExecute = (
        resource as {
          execute: (input: unknown, context?: unknown) => Promise<unknown>;
        }
      ).execute.bind(resource);

      wrapped[name] = {
        ...(resource as Record<string, unknown>),
        execute: async (input: unknown, context?: unknown) => {
          const startedAt = Date.now();
          let retryCount = 0;
          const caller =
            context &&
            typeof context === 'object' &&
            'abortSignal' in context &&
            context.abortSignal instanceof AbortSignal
              ? context.abortSignal
              : undefined;
          const signal =
            caller && options.signal && caller !== options.signal
              ? AbortSignal.any([caller, options.signal])
              : (caller ?? options.signal);

          while (true) {
            signal?.throwIfAborted();
            if (retryCount) {
              await options.beforeRetry?.(name);
              signal?.throwIfAborted();
            }
            try {
              const result = await originalExecute(input, context);
              const failed = isMcpToolError(result);
              report({
                toolName: name,
                effect: effect ?? 'unknown',
                durationMs: Date.now() - startedAt,
                retryCount,
                ok: !failed,
                ...(failed ? {errorCategory: 'execution_error' as const} : {}),
              });
              return result;
            } catch (error: unknown) {
              const category = classifyToolError(error);
              if (
                category === 'transient_error' &&
                retryCount < retries &&
                !signal?.aborted
              ) {
                retryCount += 1;
                // A restarted grant authority may need time to return between
                // a committed write and the read that verifies it. Keep the
                // normal retry cap, cancellation and fresh grant per attempt.
                const backoff =
                  canonicalToolName(name) === 'canvas_inspect' &&
                  options.baseRetryDelayMs === undefined &&
                  lostConnection(error)
                    ? 5_000
                    : baseDelayMs;
                if (backoff > 0) {
                  await delay(
                    backoff * Math.pow(3, retryCount - 1),
                    undefined,
                    {signal},
                  );
                }
                continue;
              }
              report({
                toolName: name,
                effect: effect ?? 'unknown',
                durationMs: Date.now() - startedAt,
                retryCount,
                ok: false,
                errorCategory: category,
              });
              if (category === 'validation_error') {
                // Only a typed pre-dispatch schema error permits correction.
                // Never reflect database, transport or third-party exceptions.
                if (!(error instanceof ZodError)) throw error;
                const detail = error.issues
                  .map(i => `${i.path.join('.') || 'root'}: ${i.code}`)
                  .join('; ');
                return {
                  isError: true,
                  status: 'validation_error',
                  retryable: true,
                  tool: name,
                  error: detail,
                  hint: '请根据以上字段校验错误修正参数后重新调用，不要猜测未知 ID。',
                };
              }
              throw error;
            }
          }
        },
      };
    }

    return wrapped as T;
  }
}
