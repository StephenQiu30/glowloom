import {setTimeout as delay} from 'node:timers/promises';
import {resolveToolEffect} from './tool-policy.service.js';
import {isBillableTool} from './billable-tool.policy.js';
import {
  canvasContentChanges,
  canvasRevision,
  verifyScene,
  verifySceneEdit,
  type CanvasSceneChange,
  type FrozenSceneSource,
} from './canvas-receipt.helper.js';
import {createHash} from 'node:crypto';
import type {BudgetReservation} from '../../common/run-budget.types.js';

export const MAX_CANVAS_VIEW_BYTES = 39_000;
const MAX_INLINE_FIELD_BYTES = 1_500;
const DEFAULT_WAIT_SLICE_MS = 25_000;
const DEFAULT_MAX_WAIT_MS = 120_000;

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

export interface TaskProgressUpdate {
  taskIds: string[];
  completed: number;
  total: number;
  status: 'running' | 'completed' | 'failed' | 'yielded_pending';
}

export interface CanvasSceneAppliedEvent {
  change?: CanvasSceneChange;
  canvasId: string;
  focusNodeId?: string;
  createdNodeIds: string[];
  createdCount: number;
  revision?: number;
  bounds?: Record<string, unknown>;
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

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

// Go MCP wraps a completed business read in a text receipt; direct harness
// callers already return the graph itself.
export function canvasReadData(value: unknown): UnknownRecord | undefined {
  const record = asRecord(value);
  if (!record || record.isError === true) return undefined;
  const structured = asRecord(record.structuredContent);
  if (structured) return structured;
  if (!Array.isArray(record.content)) return record;
  const first = asRecord(record.content[0]);
  if (typeof first?.text !== 'string') return undefined;
  try {
    const receipt = asRecord(JSON.parse(first.text));
    return receipt?.status === 'completed'
      ? asRecord(receipt.result)
      : undefined;
  } catch {
    return undefined;
  }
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
  if (reservation && !reservation.allowed)
    throw new ToolBudgetExhaustedError(reservation.used, reservation.max);
}

export function deterministicOperationId(
  runId: string,
  toolName: string,
  args: Record<string, unknown>,
): string {
  const stableEntries = Object.entries(args)
    .filter(([key]) => key !== 'operationId' && key !== 'operation_id')
    .sort(([a], [b]) => a.localeCompare(b));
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

function sanitizeNodeField(
  nodeId: string,
  fieldPath: string,
  value: unknown,
): {value: unknown; complete: boolean} {
  const serialized = JSON.stringify(value);
  if (
    serialized === undefined ||
    Buffer.byteLength(serialized, 'utf8') <= MAX_INLINE_FIELD_BYTES
  ) {
    return {value, complete: true};
  }

  if (typeof value === 'string') {
    return {
      value: {
        preview: value.slice(0, 400),
        totalChars: value.length,
        complete: false,
        readRef: {nodeId, fieldPath},
      },
      complete: false,
    };
  }

  return {
    value: {
      summaryType: Array.isArray(value) ? 'array' : typeof value,
      byteLength: Buffer.byteLength(serialized, 'utf8'),
      complete: false,
      readRef: {nodeId, fieldPath},
    },
    complete: false,
  };
}

/**
 * Projects a raw canvas graph payload into a bounded (< 40KB UTF-8)
 * model-facing view with explicit `complete: false` drilldown references.
 */
export function projectCanvasReadView(
  rawCanvas: unknown,
  maxBytes = MAX_CANVAS_VIEW_BYTES,
): UnknownRecord {
  const record = asRecord(rawCanvas);
  if (!record) {
    return {complete: true, data: rawCanvas};
  }

  const revision = extractRevision(record) ?? 0;
  const document = {
    ...(typeof record.id === 'string' ? {id: record.id.slice(0, 128)} : {}),
    ...(typeof record.name === 'string'
      ? {name: record.name.slice(0, 256)}
      : {}),
  };
  const rawNodes = Array.isArray(record.nodes) ? record.nodes : [];
  const rawEdges = Array.isArray(record.edges)
    ? record.edges
    : Array.isArray(record.connections)
      ? record.connections
      : [];

  const nodeIndex = rawNodes.slice(0, 500).map((item, idx) => {
    const node = asRecord(item);
    return {
      id: typeof node?.id === 'string' ? node.id : `node_${idx}`,
      type:
        typeof node?.node_type === 'string'
          ? node.node_type
          : typeof node?.type === 'string'
            ? node.type
            : 'unknown',
      title: typeof node?.title === 'string' ? node.title.slice(0, 80) : '',
    };
  });

  const nodesPage: UnknownRecord[] = [];
  let fieldsComplete = true;
  let recordsComplete = true;

  const baseOverhead = Buffer.byteLength(
    JSON.stringify({
      ...document,
      revision,
      totalNodes: rawNodes.length,
      totalEdges: rawEdges.length,
      nodeIndex,
      nodes: [],
      edges: [],
      recordsComplete: true,
      complete: true,
    }),
    'utf8',
  );
  let usedBytes = baseOverhead;

  for (let i = 0; i < rawNodes.length; i += 1) {
    const node = asRecord(rawNodes[i]);
    if (!node) continue;
    const nodeId = typeof node.id === 'string' ? node.id : `node_${i}`;
    const projectedNode: UnknownRecord = {};
    let nodeFieldsComplete = true;

    for (const [key, val] of Object.entries(node)) {
      const sanitized = sanitizeNodeField(nodeId, `/${key}`, val);
      projectedNode[key] = sanitized.value;
      if (!sanitized.complete) {
        nodeFieldsComplete = false;
        fieldsComplete = false;
      }
    }
    if (!nodeFieldsComplete) {
      projectedNode.complete = false;
    }

    const nodeBytes = Buffer.byteLength(JSON.stringify(projectedNode), 'utf8');
    if (usedBytes + nodeBytes > maxBytes - 4_000) {
      recordsComplete = false;
      break;
    }
    nodesPage.push(projectedNode);
    usedBytes += nodeBytes;
  }

  const edgesPage: unknown[] = [];
  let edgesComplete = true;
  for (const edge of rawEdges) {
    const edgeBytes = Buffer.byteLength(JSON.stringify(edge), 'utf8');
    if (usedBytes + edgeBytes > maxBytes) {
      edgesComplete = false;
      break;
    }
    edgesPage.push(edge);
    usedBytes += edgeBytes;
  }

  return {
    ...document,
    revision,
    totalNodes: rawNodes.length,
    totalEdges: rawEdges.length,
    nodeIndex,
    nodes: nodesPage,
    edges: edgesPage,
    recordsComplete,
    edgesComplete,
    complete: recordsComplete && edgesComplete && fieldsComplete,
    ...(recordsComplete ? {} : {nextOffset: nodesPage.length}),
  };
}

function isCanvasConflictError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /stale_revision|canvas_conflict|revision_mismatch|optimistic_lock/i.test(
    message,
  );
}

function extractRevision(payload: unknown): number | undefined {
  const record = asRecord(payload);
  if (!record) return undefined;
  return canvasRevision(
    record.revision ?? record.newRevision ?? record.version,
  );
}

function extractPendingTaskIds(payload: unknown): string[] {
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
  const taskWaitTool =
    binding && entries.find(([name]) => name === binding.wait)?.[1];
  if (
    binding &&
    (!binding.wait ||
      binding.submit === binding.wait ||
      !entries.some(([name]) => name === binding.submit) ||
      !taskWaitTool?.execute ||
      resolveToolEffect(taskWaitTool) !== 'read')
  )
    throw new Error('task_wait_binding_invalid');

  async function awaitSubmittedTasks(
    taskIds: string[],
    initialResult: unknown,
  ): Promise<unknown> {
    if (taskIds.length === 0) return initialResult;
    if (!binding || !taskWaitTool?.execute) return initialResult;
    if (
      taskIds.length > 100 ||
      new Set(taskIds).size !== taskIds.length ||
      taskIds.some(id => !id.trim())
    )
      throw new Error('task_wait_identity_invalid');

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
      await reserveToolStep(options, binding.wait);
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
      if (!Array.isArray(batch) || batch.length > taskIds.length)
        throw new Error('task_wait_receipt_invalid');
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
        if (!id || !taskIds.includes(id) || updated.has(id))
          throw new Error('task_wait_identity_mismatch');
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
  }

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
          )
            throw new Error('canvas_inspect_required');
          if (edit && (options.frozenScene || priorSequence === undefined))
            throw new Error('canvas_inspect_required');
          effectiveInput.canvas_id = inspectedCanvas;
          if (
            input.expected_revision !== undefined &&
            input.expected_revision !== knownRevision
          )
            throw new CanvasConflictCircuitOpenError();
          const source = options.frozenScene;
          if (source) {
            if (
              sceneSent ||
              inspectedCanvas !== source.canvas_id ||
              String(knownRevision) !== source.revision ||
              String(inspectedSeq) !== source.commit_seq
            )
              throw new CanvasConflictCircuitOpenError();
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

        if (
          (isBillable || IDEMPOTENT_CANVAS_MCP_WRITES.has(canon)) &&
          typeof effectiveInput.operationId !== 'string' &&
          typeof effectiveInput.operation_id !== 'string'
        ) {
          const opId = deterministicOperationId(
            options.runId,
            canon,
            effectiveInput,
          );
          effectiveInput = {
            ...effectiveInput,
            ...(IDEMPOTENT_CANVAS_MCP_WRITES.has(canon)
              ? {operation_id: opId}
              : {operationId: opId}),
          };
        }

        let result: unknown;
        try {
          result = await originalExecute(effectiveInput, context);
        } catch (error: unknown) {
          if (
            options.signal?.aborted ||
            error instanceof ToolBudgetExhaustedError ||
            (error instanceof Error && error.name === 'AbortError')
          )
            throw error;
          await options.onToolFailure?.(canon, error);
          if (isCanvasWrite && isCanvasConflictError(error)) {
            externalConflict = true;
          }
          throw error;
        }

        const isResultError = asRecord(result)?.isError === true;
        if (isCanvasWrite && isResultError) {
          const contentArr = asRecord(result)?.content;
          const firstText = Array.isArray(contentArr)
            ? asRecord(contentArr[0])?.text
            : undefined;
          if (
            typeof firstText === 'string' &&
            /canvas_context_changed|canvas_conflict|stale_revision|revision_mismatch/i.test(
              firstText,
            )
          ) {
            externalConflict = true;
          }
        }

        const parsedReceipt = canvasReadData(result);
        const data = isCanvasRead ? parsedReceipt : result;
        if ((isCanvasRead && !data) || isResultError)
          await options.onToolFailure?.(canon);
        if (isCanvasRead && !data)
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'Canvas read did not return a completed graph.',
              },
            ],
          };
        const nextRevision =
          extractRevision(parsedReceipt) ?? extractRevision(data);
        if (
          (isCanvasRead || isCanvasInspect || isCanvasWrite) &&
          nextRevision !== undefined &&
          !isResultError
        )
          knownRevision = nextRevision;
        if (isCanvasInspect) {
          inspectedSeq = canvasRevision(parsedReceipt?.commit_seq);
          inspectedCanvas =
            parsedReceipt?.writable === true &&
            typeof parsedReceipt.canvas_id === 'string' &&
            nextRevision !== undefined
              ? parsedReceipt.canvas_id
              : undefined;
        }

        if (isCanvasInspect && parsedReceipt) {
          externalConflict = false;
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
          let change: CanvasSceneChange | undefined;
          if (requiresVerification) {
            const read = inspect?.execute?.bind(inspect);
            if (!read || parsedReceipt.canvas_id !== inspectedCanvas)
              throw new Error('canvas_scene_unconfirmed');
            const readNodes = async (ids: string[]) => {
              await reserveToolStep(options, 'canvas_inspect');
              return canvasReadData(
                await read(
                  {
                    canvas_id: parsedReceipt.canvas_id,
                    node_ids: ids,
                    include_edges: false,
                  },
                  {abortSignal: options.signal},
                ),
              );
            };
            if (edit) {
              if (priorRevision === undefined || priorSequence === undefined)
                throw new Error('canvas_scene_unconfirmed');
              change = await verifySceneEdit(
                parsedReceipt,
                edit,
                priorRevision,
                priorSequence,
                readNodes,
              );
            } else {
              change = await verifyScene(
                parsedReceipt,
                effectiveInput.nodes,
                readNodes,
              );
            }
            inspectedSeq = canvasRevision(parsedReceipt.commit_seq);
          }
          const editedNode =
            change?.kind === 'update' ? change.targets[0]!.node_id : undefined;
          const createdNodes =
            !editedNode && Array.isArray(parsedReceipt.created_nodes)
              ? parsedReceipt.created_nodes
                  .map(item => asRecord(item)?.node_id)
                  .filter((id): id is string => typeof id === 'string')
              : [];
          const focusNodeId =
            editedNode ??
            (typeof parsedReceipt.focus_node_id === 'string' &&
            parsedReceipt.focus_node_id !==
              '00000000-0000-0000-0000-000000000000'
              ? parsedReceipt.focus_node_id
              : createdNodes[0]);
          const createdCount =
            !editedNode && typeof parsedReceipt.created_count === 'number'
              ? parsedReceipt.created_count
              : createdNodes.length;
          const bounds = !editedNode && asRecord(parsedReceipt.bounds);
          await options.onCanvasSceneApplied?.({
            ...(change ? {change} : {}),
            canvasId: parsedReceipt.canvas_id,
            ...(focusNodeId ? {focusNodeId} : {}),
            createdNodeIds: createdNodes,
            createdCount,
            ...(nextRevision !== undefined ? {revision: nextRevision} : {}),
            ...(bounds ? {bounds} : {}),
          });
          if (typeof confirmScene === 'function') confirmScene(createdCount);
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
