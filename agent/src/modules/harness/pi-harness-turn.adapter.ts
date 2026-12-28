import {BACKGROUND_CONTEXT} from '@earendil-works/chord/context';
import type {EntryId, Extension, TaskId} from '@earendil-works/pi-durable';
import {
  GLOWLOOM_PROVIDER_ID,
  type GlowloomModelBindingContext,
} from '@/modules/harness/gateway-models.adapter.js';
import {
  createApprovalGateExtension,
  createGlowloomToolsExtension,
  type PendingApprovalNotice,
} from '@/modules/harness/harness-extensions.factory.js';
import {
  PiHarnessEventProjector,
  type HarnessProjectedEvent,
} from '@/modules/harness/harness-event-projector.helper.js';
import type {PiHarnessService} from '@/modules/harness/pi-harness.service.js';

export interface PiHarnessTurnInput {
  sessionKey: string;
  runId: string;
  goal: string;
  modelKey: string;
  providerId?: string;
  dispatchContext?: GlowloomModelBindingContext;
  instructions?: string;
  toolset?: Record<string, unknown>;
  requiresApproval?: (
    toolName: string,
    args: Record<string, unknown>,
  ) => boolean;
  approvalTtlMs?: number;
  onApprovalRequested?: (notice: PendingApprovalNotice) => void;
  onProjectedEvent?: (event: HarnessProjectedEvent) => void | Promise<void>;
  abortSignal?: AbortSignal;
  maxTurns?: number;
}

export interface PiHarnessTurnResult {
  status: 'done' | 'unanswered';
  text: string;
  answerEntryId?: EntryId;
  reason?: string;
  detail?: string;
  parkedApprovals: PendingApprovalNotice[];
  projectedEvents: HarnessProjectedEvent[];
}

/**
 * Executes a complete Glowloom agent turn directly on the official
 * `@earendil-works/pi-durable` `Harness`:
 * - Mounts ACL-scoped MCP/business tools and optional `beforeTool` durable
 *   approval gate as per-run Harness extensions;
 * - Watches `Conversation.watch()` via `PiHarnessEventProjector` for live SSE
 *   streaming of assistant deltas, tool slots, approval parks, and entries;
 * - Submits idempotently with `requestId = runId` and forwards `AbortSignal`
 *   to `conversation.abort()`.
 */
export async function runPiHarnessTurn(
  harness: PiHarnessService,
  input: PiHarnessTurnInput,
): Promise<PiHarnessTurnResult> {
  input.abortSignal?.throwIfAborted();

  const transientExtensions: Extension[] = [];
  const parkedApprovals: PendingApprovalNotice[] = [];
  const projectedEvents: HarnessProjectedEvent[] = [];

  if (input.toolset && Object.keys(input.toolset).length > 0) {
    transientExtensions.push(
      createGlowloomToolsExtension({
        name: `glowloom-run-tools-${input.runId}`,
        toolset: input.toolset,
      }),
    );
  }

  if (input.requiresApproval) {
    transientExtensions.push(
      createApprovalGateExtension({
        name: `glowloom-run-approval-${input.runId}`,
        requiresApproval: input.requiresApproval,
        ...(input.approvalTtlMs !== undefined
          ? {ttlMs: input.approvalTtlMs}
          : {}),
        onApprovalRequested: notice => {
          parkedApprovals.push(notice);
          input.onApprovalRequested?.(notice);
        },
      }),
    );
  }

  harness.ensureModel(input.modelKey);
  if (input.dispatchContext) {
    harness.bindSessionContext(input.sessionKey, input.dispatchContext);
  }

  for (const ext of transientExtensions) {
    harness.installExtension(ext);
  }

  const projector = new PiHarnessEventProjector();
  const watch = await harness.watchConversation(
    input.sessionKey,
    async call => {
      if (call.kind !== 'value') return;
      const events = projector.project(call.value);
      for (const event of events) {
        projectedEvents.push(event);
        await input.onProjectedEvent?.(event);
      }
    },
  );

  const onAbort = () => {
    void harness.abort(input.sessionKey).catch(() => undefined);
  };
  input.abortSignal?.addEventListener('abort', onAbort, {once: true});

  try {
    const submission = await harness.submitInput(
      input.sessionKey,
      {
        content: input.goal,
        requestId: input.runId,
      },
      {
        model: {
          provider: input.providerId ?? GLOWLOOM_PROVIDER_ID,
          modelId: input.modelKey,
        },
        extensions: [...harness.getBaseExtensions(), ...transientExtensions],
        ...(input.instructions !== undefined
          ? {instructions: input.instructions}
          : {}),
        ...(input.maxTurns !== undefined ? {maxTurns: input.maxTurns} : {}),
      },
    );

    const settled = await submission.wait(BACKGROUND_CONTEXT);
    if (settled.status === 'done' && settled.type === 'input') {
      const text = await harness.readAssistantText(
        input.sessionKey,
        settled.answer,
      );
      return {
        status: 'done',
        text,
        answerEntryId: settled.answer,
        parkedApprovals,
        projectedEvents,
      };
    }

    return {
      status: 'unanswered',
      text: '',
      ...(settled.status === 'unanswered' ? {reason: settled.reason} : {}),
      ...(settled.status === 'unanswered' && typeof settled.detail === 'string'
        ? {detail: settled.detail}
        : {}),
      parkedApprovals,
      projectedEvents,
    };
  } finally {
    input.abortSignal?.removeEventListener('abort', onAbort);
    if (input.dispatchContext) {
      harness.unbindSessionContext(input.sessionKey);
    }
    await watch.stop().catch(() => undefined);
    for (const ext of transientExtensions) {
      harness.uninstallExtension(ext);
    }
  }
}

export interface ParkedHarnessApprovalRef {
  taskId: TaskId;
  key: string;
}
