import {z} from 'zod';
import type {PrismaClient} from '@/generated/prisma/client.js';
import {providerAnswerUsage} from '@/modules/gateway/usage-normalizer.service.js';
import {
  piStepIdentity,
  runIdentifier,
} from '@/infrastructure/identity/run-identifier.helper.js';
import {
  asRecord,
  sessionScope,
} from '@/modules/session/session-identity.helper.js';
import type {Identity, RunView} from '@/modules/session/session.types.js';

// Older direct readers emitted only an assembly estimate. A single matching
// final receipt can supply counts, never retrospective claims about history.
export async function recoverAnswerUsage(
  db: Pick<PrismaClient, 'gatewayDispatch'>,
  identity: Identity,
  run: {id: string; manifest: unknown},
  events: RunView['events'],
) {
  const usages = events.filter(e => e.event_type === 'context.usage');
  const estimate = usages[0];
  if (
    usages.length !== 1 ||
    !estimate ||
    estimate.payload.source !== undefined ||
    estimate.payload.input_tokens !== undefined ||
    !z.int().nonnegative().safeParse(estimate.payload.estimated_input_tokens)
      .success
  )
    return;
  const calls = events.filter(e => e.event_type.startsWith('delegation.'));
  const [start, end] = calls;
  if (
    calls.length !== 2 ||
    start?.event_type !== 'delegation.started' ||
    end?.event_type !== 'delegation.completed' ||
    end.payload.status !== 'completed' ||
    end.payload.is_error !== false
  )
    return;
  const step = start.payload.step_id;
  if (typeof step !== 'string' || !/^episode:[0-9]+$/.test(step)) return;
  const delegationId = runIdentifier(run.id, 'studio:reading:' + step);
  if (
    !calls.every(
      e =>
        e.payload.delegation_id === delegationId &&
        e.payload.step_id === step &&
        e.payload.expert_id === 'studio-script' &&
        e.payload.role === 'scriptwriter',
    )
  )
    return;
  const modelKey = asRecord(run.manifest).model_key;
  if (typeof modelKey !== 'string' || !modelKey) return;
  const dispatches = await db.gatewayDispatch.findMany({
    where: {runId: run.id, ...sessionScope(identity)},
    take: 2,
    select: {
      requestId: true,
      idempotencyKey: true,
      modelKey: true,
      protocol: true,
      status: true,
      settlementStatus: true,
      finalAttemptId: true,
      attempts: {
        where: {status: 'succeeded'},
        take: 2,
        select: {id: true, finishReason: true, normalizedUsage: true},
      },
    },
  });
  const dispatch = dispatches[0];
  const {requestLabel, idempotencyKey} = piStepIdentity(run.id, 1, {
    delegationId,
  });
  if (
    dispatches.length !== 1 ||
    !dispatch ||
    dispatch.modelKey !== modelKey ||
    dispatch.idempotencyKey !== idempotencyKey ||
    dispatch.requestId !== runIdentifier(run.id, requestLabel) ||
    dispatch.protocol !== 'stream_text' ||
    dispatch.status !== 'succeeded' ||
    dispatch.settlementStatus !== 'settled' ||
    dispatch.attempts.length !== 1
  )
    return;
  const attempt = dispatch.attempts[0];
  if (
    !attempt ||
    attempt.id !== dispatch.finalAttemptId ||
    attempt.finishReason !== 'stop'
  )
    return;
  const usage = providerAnswerUsage.safeParse(attempt.normalizedUsage);
  if (!usage.success) return;
  estimate.payload = {
    ...estimate.payload,
    source: 'provider_usage',
    phase: 'answer',
    input_tokens: usage.data.inputTokens,
    output_tokens: usage.data.outputTokens,
    cache_read_tokens: usage.data.cachedInputTokens,
  };
}
