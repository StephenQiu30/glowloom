import {Injectable} from '@nestjs/common';
import {ZodError} from 'zod';
import type {IntentClassification} from '../../common/intent.types.js';
import {setTimeout as delay} from 'node:timers/promises';
import {
  canReplayRead,
  resolveToolEffect,
  type ToolEffect,
} from './tool-policy.service.js';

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

export interface PrunedToolsetResult<T> {
  tools: Record<string, T>;
  totalBefore: number;
  totalAfter: number;
  prunedCount: number;
}

function canonicalName(name: string): string {
  return name.replace(/^glowloom_/, '');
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
    msg.includes('validation') ||
    msg.includes('invalid_argument') ||
    msg.includes('invalid input') ||
    msg.includes('zod') ||
    msg.includes('required')
  ) {
    return 'validation_error';
  }
  if (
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
 * 1. Prunes authorized tools to the minimal domain subset (`BaseAuthorized ∩ DomainAllowed`),
 *    strictly shrinking and never expanding `ToolPolicyService` 4-way permissions.
 * 2. Supervises tool execution with read-only exponential backoff retry (max 2),
 *    zero blind retries on write tools, structured validation self-repair hints,
 *    and unified latency/category telemetry.
 */
@Injectable()
export class ToolOrchestratorService {
  pruneToolsForIntent<T>(
    authorizedTools: Record<string, T>,
    _classification?: IntentClassification,
    stepAllowedTools?: readonly string[],
  ): PrunedToolsetResult<T> {
    const entries = Object.entries(authorizedTools);
    const totalBefore = entries.length;
    if (totalBefore === 0) {
      return {tools: {}, totalBefore: 0, totalAfter: 0, prunedCount: 0};
    }

    // Only explicit step allowlists narrow the toolset; never regex-prune
    // authorized tools based on guessed intent domains.
    if (stepAllowedTools !== undefined) {
      const allowSet = new Set(stepAllowedTools.map(canonicalName));
      const scoped = Object.fromEntries(
        entries.filter(
          ([name]) => allowSet.has(name) || allowSet.has(canonicalName(name)),
        ),
      );
      const totalAfter = Object.keys(scoped).length;
      return {
        tools: scoped,
        totalBefore,
        totalAfter,
        prunedCount: totalBefore - totalAfter,
      };
    }

    return {
      tools: {...authorizedTools},
      totalBefore,
      totalAfter: totalBefore,
      prunedCount: 0,
    };
  }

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
              const failed =
                !!result &&
                typeof result === 'object' &&
                'isError' in result &&
                result.isError === true;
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
                if (baseDelayMs > 0) {
                  await delay(
                    baseDelayMs * Math.pow(3, retryCount - 1),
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
                const detail =
                  error instanceof ZodError
                    ? error.issues
                        .map(i => `${i.path.join('.') || 'root'}: ${i.message}`)
                        .join('; ')
                    : error instanceof Error
                      ? error.message
                      : String(error);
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
