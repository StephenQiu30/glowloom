import {createHash} from 'node:crypto';
import type {BudgetReservation} from '../../common/run-budget.types.js';
import {isBillableTool} from './billable-tool.policy.js';
import {
  canvasContentChanges,
  canvasRevision,
  type FrozenSceneSource,
} from './canvas-receipt.helper.js';
import {
  asRecord,
  canvasReadData,
  extractRevision,
  MAX_CANVAS_VIEW_BYTES,
  projectCanvasReadView,
} from './canvas-read-projection.helper.js';
import {
  createExternalTaskWaiter,
  extractPendingTaskIds,
  type TaskProgressUpdate,
} from './canvas-async-task-waiter.helper.js';
import {
  verifyAndEmitSceneApplied,
  type CanvasSceneAppliedEvent,
} from './canvas-scene-sync.helper.js';

export {
  canvasReadData,
  MAX_CANVAS_VIEW_BYTES,
  projectCanvasReadView,
  type CanvasSceneAppliedEvent,
  type TaskProgressUpdate,
};

export const REBASABLE_CANVAS_WRITES = new Set([
  'canvas_create_scene',
  'canvas_patch_nodes',
  'canvas_commands',
  'canvas_upsert_storyboard_nodes',
  'canvas_node_update',
  'canvas_node_move',
  'canvas_nodes_create',
  'canvas_edge_create',
  'canvas_node_configure',
]);

const NON_REBASABLE_CANVAS_WRITES = new Set([
  'canvas_document_commit',
  'canvas_delete_elements',
]);

const IDEMPOTENT_CANVAS_MCP_WRITES = new Set([
  'canvas_create_scene',
  'canvas_patch_nodes',
  'canvas_delete_elements',
]);

export class ToolBudgetExhaustedError extends Error {
  readonly code = 'tool_step_budget_exhausted';

  constructor(
    readonly used: number,
    readonly max: number,
  ) {
    super(`Tool step budget exhausted (${used}/${max})`);
    this.name = 'ToolBudgetExhaustedError';
  }
}

export class CanvasConflictCircuitOpenError extends Error {
  readonly code = 'canvas_context_changed';

  constructor() {
    super(
      'canvas_context_changed: 画布已被外部修改，同批剩余写入已暂停，请重新读取最新画布后再决策',
    );
    this.name = 'CanvasConflictCircuitOpenError';
  }
}

export interface McpToolLike {
  execute?: (
    input: Record<string, unknown>,
    context?: unknown,
  ) => Promise<unknown>;
  [key: string]: unknown;
}

export interface CanvasBridgeOptions {
  frozenScene?: FrozenSceneSource;
  verifyScene?: boolean;
  checkInput?: (toolName: string, input: unknown) => void;
  runId: string;
  reserveToolStep?: (toolName: string) => Promise<BudgetReservation>;
  observeResult?: (toolName: string, result: unknown) => unknown;
  onToolFailure?: (name: string, error?: unknown) => Promise<void>;
  // Only the authorized adapter may bind its submit/wait pair. Business
  // operations use the original Go receipt and never enter this path.
  externalTasks?: {submit: string; wait: string};
  onTaskProgress?: (update: TaskProgressUpdate) => Promise<void> | void;
  onCanvasSceneApplied?: (
    event: CanvasSceneAppliedEvent,
  ) => Promise<void> | void;
  maxTaskWaitMs?: number;
  waitSliceMs?: number;
  signal?: AbortSignal;
}

function canonicalToolName(name: string): string {
  return name.replace(/^glowloom_/, '');
}

export async function reserveToolStep(
  options: CanvasBridgeOptions,
  name: string,
) {
  options.signal?.throwIfAborted();
  const reservation = await options.reserveToolStep?.(canonicalToolName(name));
  options.signal?.throwIfAborted();
  if (reservation && !reservation.allowed) {
    throw new ToolBudgetExhaustedError(reservation.used, reservation.max);
  }
}

function canonicalizeArgs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeArgs);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalizeArgs(v)]),
    );
  }
  return value;
}

export function deterministicOperationId(
  runId: string,
  toolName: string,
  args: Record<string, unknown>,
): string {
  const stableEntries = Object.entries(args)
    .filter(([key]) => key !== 'operationId' && key !== 'operation_id')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => [key, canonicalizeArgs(value)]);
  const digest = createHash('sha256')
    .update(runId)
    .update(':')
    .update(toolName)
    .update(':')
    .update(JSON.stringify(stableEntries))
    .digest('hex')
    .slice(0, 32);
  return `op_${digest}`;
}

function isCanvasConflictError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /stale_revision|canvas_conflict|revision_mismatch|optimistic_lock/i.test(
    message,
  );
}

function isCanvasConflictResult(result: unknown): boolean {
  const contentArr = asRecord(result)?.content;
  const firstText = Array.isArray(contentArr)
    ? asRecord(contentArr[0])?.text
    : undefined;
  return (
    typeof firstText === 'string' &&
    /canvas_context_changed|canvas_conflict|stale_revision|revision_mismatch/i.test(
      firstText,
    )
  );
}

function applyIdempotentOperationId(
  input: Record<string, unknown>,
  runId: string,
  canon: string,
  isBillable: boolean,
): Record<string, unknown> {
  if (
    (!isBillable && !IDEMPOTENT_CANVAS_MCP_WRITES.has(canon)) ||
    typeof input.operationId === 'string' ||
    typeof input.operation_id === 'string'
  ) {
    return input;
  }
  const opId = deterministicOperationId(runId, canon, input);
  return {
    ...input,
    ...(IDEMPOTENT_CANVAS_MCP_WRITES.has(canon)
      ? {operation_id: opId}
      : {operationId: opId}),
  };
}

/**
 * Wraps an official `@modelcontextprotocol/sdk` MCP toolset in memory (zero hand-written HTTP/fetch):
 * - Enforces pre-dispatch durable tool-step budget
 * - Projects large canvas reads under 40KB UTF-8 with explicit `complete: false`
 * - Rebases same-turn local canvas writes onto the latest known revision and
 *   trips a circuit breaker on external concurrent conflicts
 * - Injects deterministic `operationId` on billable media submissions
 * - Waits only for an explicitly bound external read operation
 */
export function wrapMcpToolsetWithHarness<T extends Record<string, unknown>>(
  rawTools: T,
  options: CanvasBridgeOptions,
): T {
  let knownRevision: number | undefined;
  let inspectedCanvas: string | undefined;
  let inspectedSeq: number | undefined;
  let sceneSent = false;
  let externalConflict = false;

  const entries = Object.entries(rawTools) as Array<[string, McpToolLike]>;
  const inspect = entries.find(
    ([name]) => canonicalToolName(name) === 'canvas_inspect',
  )?.[1];
  const binding = options.externalTasks;

  const awaitSubmittedTasks = createExternalTaskWaiter({
    binding,
    entries,
    checkInput: options.checkInput,
    reserveStep: name => reserveToolStep(options, name),
    onTaskProgress: options.onTaskProgress,
    maxTaskWaitMs: options.maxTaskWaitMs,
    waitSliceMs: options.waitSliceMs,
    signal: options.signal,
  });

  const wrapped: Record<string, unknown> = {};

  for (const [toolName, tool] of entries) {
    if (typeof tool?.execute !== 'function') {
      wrapped[toolName] = tool;
      continue;
    }

    const canon = canonicalToolName(toolName);
    const originalExecute = tool.execute.bind(tool);
    const isCanvasRead =
      canon === 'canvas_read_graph' || canon === 'canvas_get';
    const isCanvasInspect = canon === 'canvas_inspect';
    const isCanvasWrite =
      REBASABLE_CANVAS_WRITES.has(canon) ||
      NON_REBASABLE_CANVAS_WRITES.has(canon);
    const isBillable = isBillableTool(canon);

    wrapped[toolName] = {
      ...tool,
      execute: async (input: Record<string, unknown>, context?: unknown) => {
        options.checkInput?.(canon, input);
        await reserveToolStep(options, toolName);

        if (isCanvasWrite && externalConflict) {
          throw new CanvasConflictCircuitOpenError();
        }

        let effectiveInput = {...input};
        const confirmScene = asRecord(context)?.confirmScene;
        const requiresVerification =
          options.verifyScene || typeof confirmScene === 'function';
        const edit =
          canon === 'canvas_patch_nodes' && requiresVerification
            ? canvasContentChanges(input.updates)
            : undefined;
        const priorRevision = knownRevision;
        const priorSequence = inspectedSeq;

        if (requiresVerification && (canon === 'canvas_create_scene' || edit)) {
          if (
            !inspectedCanvas ||
            knownRevision === undefined ||
            (input.canvas_id !== undefined &&
              input.canvas_id !== inspectedCanvas)
          ) {
            throw new Error('canvas_inspect_required');
          }
          if (edit && (options.frozenScene || priorSequence === undefined)) {
            throw new Error('canvas_inspect_required');
          }
          effectiveInput.canvas_id = inspectedCanvas;
          if (
            input.expected_revision !== undefined &&
            input.expected_revision !== knownRevision
          ) {
            throw new CanvasConflictCircuitOpenError();
          }
          const source = options.frozenScene;
          if (source) {
            if (
              sceneSent ||
              inspectedCanvas !== source.canvas_id ||
              String(knownRevision) !== source.revision ||
              String(inspectedSeq) !== source.commit_seq
            ) {
              throw new CanvasConflictCircuitOpenError();
            }
            sceneSent = true;
          }
          effectiveInput.expected_revision = knownRevision;
        }

        if (REBASABLE_CANVAS_WRITES.has(canon) && knownRevision !== undefined) {
          if (
            typeof effectiveInput.expectedRevision === 'number' &&
            effectiveInput.expectedRevision < knownRevision
          ) {
            effectiveInput.expectedRevision = knownRevision;
          }
          if (
            typeof effectiveInput.expected_revision === 'number' &&
            effectiveInput.expected_revision < knownRevision
          ) {
            effectiveInput.expected_revision = knownRevision;
          }
        }

        effectiveInput = applyIdempotentOperationId(
          effectiveInput,
          options.runId,
          canon,
          isBillable,
        );

        let result: unknown;
        try {
          result = await originalExecute(effectiveInput, context);
        } catch (error: unknown) {
          if (
            options.signal?.aborted ||
            error instanceof ToolBudgetExhaustedError ||
            (error instanceof Error && error.name === 'AbortError')
          ) {
            throw error;
          }
          await options.onToolFailure?.(canon, error);
          if (isCanvasWrite && isCanvasConflictError(error)) {
            externalConflict = true;
          }
          throw error;
        }

        const resultRecord = asRecord(result);
        const isResultError = resultRecord?.isError === true;
        const isRecoverableValidationError =
          isResultError &&
          resultRecord?.status === 'validation_error' &&
          resultRecord?.retryable === true;
        if (isCanvasWrite && isResultError && isCanvasConflictResult(result)) {
          externalConflict = true;
        }

        const parsedReceipt = canvasReadData(result);
        const data = isCanvasRead ? parsedReceipt : result;
        if (
          !isRecoverableValidationError &&
          ((isCanvasRead && !data) || isResultError)
        ) {
          await options.onToolFailure?.(canon);
        }
        if (isCanvasRead && !data) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'Canvas read did not return a completed graph.',
              },
            ],
          };
        }

        const nextRevision =
          extractRevision(parsedReceipt) ?? extractRevision(data);
        if (
          (isCanvasRead || isCanvasInspect || isCanvasWrite) &&
          nextRevision !== undefined &&
          !isResultError
        ) {
          knownRevision = nextRevision;
        }
        if (isCanvasInspect) {
          inspectedSeq = canvasRevision(parsedReceipt?.commit_seq);
          inspectedCanvas =
            parsedReceipt?.writable === true &&
            typeof parsedReceipt.canvas_id === 'string' &&
            nextRevision !== undefined
              ? parsedReceipt.canvas_id
              : undefined;
          if (parsedReceipt) externalConflict = false;
        }

        if (isCanvasRead) {
          externalConflict = false;
          return projectCanvasReadView(data);
        }

        if (
          (canon === 'canvas_create_scene' || edit) &&
          !isResultError &&
          parsedReceipt &&
          typeof parsedReceipt.canvas_id === 'string'
        ) {
          const synced = await verifyAndEmitSceneApplied({
            parsedReceipt: parsedReceipt as typeof parsedReceipt & {
              canvas_id: string;
            },
            effectiveNodes: effectiveInput.nodes,
            edit,
            requiresVerification,
            inspectedCanvas,
            priorRevision,
            priorSequence,
            nextRevision,
            inspectExecute: inspect?.execute?.bind(inspect),
            reserveInspectStep: () =>
              reserveToolStep(options, 'canvas_inspect'),
            signal: options.signal,
            onCanvasSceneApplied: options.onCanvasSceneApplied,
            confirmScene,
          });
          if (synced.inspectedSeq !== undefined) {
            inspectedSeq = synced.inspectedSeq;
          }
        }

        if (isBillable && binding?.submit === toolName) {
          const pendingTaskIds = extractPendingTaskIds(result);
          if (pendingTaskIds.length > 0) {
            return awaitSubmittedTasks(pendingTaskIds, result);
          }
        }

        return options.observeResult
          ? options.observeResult(canon, result)
          : result;
      },
    };
  }

  return wrapped as T;
}
