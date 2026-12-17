import {Injectable} from '@nestjs/common';
import {ZodError} from 'zod';
import type {
  IntentClassification,
  IntentDomain,
} from '../../common/intent.types.js';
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

const MEMORY_TOOL_NAMES = new Set([
  'remember_user_preference',
  'forget_user_preference',
]);

const RESEARCH_TOOL_PATTERNS = [
  /project_evidence/,
  /script_workspace/,
  /script_sources/,
  /script_.*read/,
  /episode_.*read/,
  /episode_plan/,
  /subject_/,
  /bible_/,
  /media_list/,
  /media_.*inspect/,
  /canvas_inspect/,
];

const CANVAS_TOOL_PATTERNS = [
  /^canvas_/,
  /media_list/,
  /media_.*inspect/,
  /subject_/,
  /project_evidence/,
];

const SCRIPT_TOOL_PATTERNS = [
  /script_/,
  /episode_/,
  /shot_/,
  /bible_/,
  /storyboard_/,
  /project_evidence/,
  /canvas_draft/,
  /canvas_append_drafts/,
  /canvas_inspect/,
  /append_canvas_drafts/,
  /subject_/,
];

const MEDIA_TOOL_PATTERNS = [
  /catalog_models/,
  /media_/,
  /subject_/,
  /operation_quote/,
  /operation_propose/,
  /operation_batch_quote/,
  /operation_batch_propose/,
  /operation_task/,
  /canvas_inspect/,
  /canvas_get/,
  /canvas_list/,
  /canvas_commands/,
  /script_workspace/,
  /model_/,
];

function canonicalName(name: string): string {
  return name.replace(/^glowloom_/, '');
}

function matchesAny(name: string, patterns: readonly RegExp[]): boolean {
  const canonical = canonicalName(name);
  return patterns.some(re => re.test(name) || re.test(canonical));
}

function isToolAllowedForDomain(name: string, domain: IntentDomain): boolean {
  const canonical = canonicalName(name);
  if (MEMORY_TOOL_NAMES.has(canonical)) return true;

  switch (domain) {
    case 'qa_chat':
      return false;
    case 'memory_preference':
      return false;
    case 'knowledge_research':
      return matchesAny(name, RESEARCH_TOOL_PATTERNS);
    case 'canvas_design':
      return matchesAny(name, CANVAS_TOOL_PATTERNS);
    case 'script_creation':
      return matchesAny(name, SCRIPT_TOOL_PATTERNS);
    case 'media_generation':
      return matchesAny(name, MEDIA_TOOL_PATTERNS);
    case 'composite_workflow':
      return true;
  }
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
    classification: IntentClassification,
    stepAllowedTools?: readonly string[],
  ): PrunedToolsetResult<T> {
    const entries = Object.entries(authorizedTools);
    const totalBefore = entries.length;
    if (totalBefore === 0) {
      return {tools: {}, totalBefore: 0, totalAfter: 0, prunedCount: 0};
    }

    // Explicit step allowlist takes highest precedence (within authorizedTools).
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

    // When explicit Skill, composite_workflow, or uncertain default candidate (non-direct qa_chat),
    // keep the full authorized set so non-Chinese or generic prompts never lose required tools.
    if (
      classification.source === 'explicit' ||
      classification.primaryDomain === 'composite_workflow' ||
      (classification.primaryDomain === 'qa_chat' &&
        classification.complexity !== 'direct')
    ) {
      return {
        tools: {...authorizedTools},
        totalBefore,
        totalAfter: totalBefore,
        prunedCount: 0,
      };
    }

    const activeDomains: IntentDomain[] = [
      classification.primaryDomain,
      ...classification.secondaryDomains,
    ];
    const keepSafeCrossRead =
      classification.confidence < 0.75 &&
      classification.complexity !== 'direct';

    const keptEntries = entries.filter(([name, resource]) => {
      if (activeDomains.some(domain => isToolAllowedForDomain(name, domain))) {
        return true;
      }
      if (keepSafeCrossRead) {
        const effect = resolveToolEffect(resource);
        const canonical = canonicalName(name);
        if (
          effect === 'read' &&
          (canonical === 'search_project_evidence' ||
            canonical === 'read_project_evidence' ||
            canonical === 'canvas_inspect')
        ) {
          return true;
        }
      }
      return false;
    });

    const tools = Object.fromEntries(keptEntries);
    const totalAfter = keptEntries.length;
    return {
      tools,
      totalBefore,
      totalAfter,
      prunedCount: totalBefore - totalAfter,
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
