import {isPreSendNetworkError} from '@/modules/gateway/gateway-failure.adapter.js';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import type {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import type {
  GatewayCandidateChannel,
  GatewayMediaDispatch,
  GatewayMediaRequest,
} from '@/modules/gateway/gateway.types.js';
import {runGatewayMedia} from '@/modules/gateway/media-gateway.service.js';
import {ImageResponseError} from '@/modules/gateway/image-gateway.service.js';
import type {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';

// Only the process which claimed the order may issue this proof. Duplicate
// deliveries never prove the original attempt stayed on this side of the wire.
export class MediaNotSent extends Error {}

const receipt = z.object({
  id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,256}$/)
    .optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  usage: z
    .object({
      generated_images: z.number().int().nonnegative().optional(),
      input_images: z.number().int().nonnegative().optional(),
      total_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
    })
    .nullish(),
});

function binding(
  r: GatewayMediaRequest,
  candidate: GatewayCandidateChannel,
  repo?: GatewayDispatchRepository,
) {
  const d = r.dispatch;
  if (!d) return;
  if (!repo) throw new Error('Missing media repository');
  const video = r.operation === 'video.generate';
  const protocol = video ? 'ark_video' : 'ark_image';
  const basePathPrefix = (() => {
    try {
      return new URL(r.base_url).pathname.replace(/\/$/, '');
    } catch {
      return '';
    }
  })();
  if (
    (!video && r.operation !== 'image.generate') ||
    !r.base_url ||
    candidate.baseUrl !== r.base_url ||
    r.channel?.protocol !== protocol ||
    !r.model_id ||
    r.model_id !== candidate.upstreamModelId ||
    !candidate.credentialVersion ||
    !candidate.quotaGroupId ||
    !/^[1-9][0-9]*$/.test(candidate.purchaseRevision) ||
    (r.task_id && (!video || r.payload?.length)) ||
    (!r.task_id && r.request_id !== d.attempt_id) ||
    (r.native_path &&
      (video || r.native_path !== `${basePathPrefix}/images/generations`))
  )
    throw new Error('Invalid released media route');
  z.uuid().parse(candidate.channelId);
  z.uuid().parse(candidate.providerId);
  return {
    repo,
    protocol,
    video,
    candidate: {...candidate, requireSharedQuota: true},
    ...mediaIdentity(d),
  };
}

export function mediaIdentity(d: GatewayMediaDispatch) {
  return {
    dispatchId: z.uuid().parse(d.request_id),
    attemptId: z.uuid().parse(d.attempt_id),
    releaseId: z.uuid().parse(d.model_release_id),
    modelKey: z.string().min(1).parse(d.model_key),
    identity: {
      actorId: z.uuid().parse(d.identity?.actor_id),
      scopeId: z.uuid().parse(d.identity?.scope_id),
      orgId: z.uuid().parse(d.identity?.org_id),
      projectId: z.uuid().parse(d.identity?.project_id),
    },
  };
}

type Binding = NonNullable<ReturnType<typeof binding>>;

type MediaReply = Awaited<ReturnType<typeof runGatewayMedia>>;

// A provider task and a technical attempt survive an HTTP response being
// lost between Agent and Go. Raw media, URLs and credentials stay off the ledger.
async function recordOutcome(
  bound: Binding,
  response: MediaReply,
  taskId: string,
  existing?: {status: string; rawUsage: unknown},
) {
  if (response.status < 200 || response.status >= 300)
    throw new Error('Unknown provider response');
  const data = receipt.parse(JSON.parse(response.receipt.toString('utf8')));
  const {dispatchId, attemptId, video, repo} = bound;
  if (data.model && data.model !== bound.candidate.upstreamModelId)
    throw new Error('Unexpected response model');
  if (video && !taskId) {
    if (!data.id) throw new Error('Missing video task');
    await repo.bindProviderTask(dispatchId, attemptId, data.id);
    return;
  }
  if (video && data.id !== taskId) throw new Error('Unexpected video task');
  const providerRequestId = video ? taskId : response.requestId;
  if (!providerRequestId) throw new Error('Missing media receipt ID');
  let status: 'succeeded' | 'failed' = 'succeeded';
  if (video) {
    if (
      ['running', 'pending', 'queued', 'in_progress'].includes(
        data.status ?? '',
      )
    ) {
      if (existing?.status !== 'dispatched')
        throw new Error('Terminal media attempt');
      return;
    }
    if (['failed', 'expired', 'cancelled'].includes(data.status ?? ''))
      status = 'failed';
    else if (data.status !== 'succeeded' && data.status !== 'completed')
      throw new Error('Unknown video status');
  }
  if (existing && existing.status !== 'dispatched') {
    if (
      existing.status !== status ||
      !isDeepStrictEqual(existing.rawUsage, data.usage ?? null)
    )
      throw new Error('Conflicting media receipt');
    return;
  }
  await repo.finalizeAttempt({
    dispatchId,
    attemptId,
    attemptStatus: status,
    dispatchStatus: status,
    providerRequestId,
    settlementStatus: 'pending',
    terminalDispatch: true,
    ...(data.usage ? {rawUsage: data.usage} : {}),
  });
}

async function claimMediaOrder(bound: Binding, payload: Uint8Array) {
  const {dispatchId, releaseId, protocol, identity, modelKey} = bound;
  const {deduplicated} = await bound.repo.claimOrGetDispatch({
    dispatchId,
    identity,
    requestId: dispatchId,
    idempotencyKey: dispatchId,
    modelKey,
    protocol,
    inputHash: createHash('sha256')
      .update(
        JSON.stringify([
          releaseId,
          bound.attemptId,
          modelKey,
          protocol,
          bound.candidate.channelId,
          bound.candidate.credentialVersion,
          bound.candidate.purchaseRevision,
        ]),
      )
      .update(payload)
      .digest('hex'),
  });
  if (deduplicated) throw new Error('Media attempt already claimed');
  await bound.repo.attachDispatchPlan(dispatchId, {
    modelReleaseId: releaseId,
    freezeId: dispatchId,
  });
}

async function submitMediaOrder(
  bound: Binding,
  r: GatewayMediaRequest,
  send: typeof fetch,
  signal: AbortSignal,
) {
  const {dispatchId, attemptId} = bound;
  await bound.repo.createPreparedAttempt({
    dispatchId,
    attemptId,
    attemptNo: 1,
    candidate: bound.candidate,
  });
  let dispatched = false;
  let connectFailed = false;
  try {
    signal.throwIfAborted();
    if (
      z
        .object({model: z.string()})
        .parse(JSON.parse(Buffer.from(r.payload).toString())).model !==
      r.model_id
    )
      throw new Error('Model differs from binding');
    const result = await runGatewayMedia(
      r,
      async (url, init) => {
        signal.throwIfAborted();
        if (dispatched || !(await bound.repo.markAttemptDispatched(attemptId)))
          throw new Error('Media send already claimed');
        dispatched = true;
        try {
          return await send(url, init);
        } catch (error) {
          connectFailed = isPreSendNetworkError(error);
          throw error;
        }
      },
      signal,
    );
    await recordOutcome(bound, result, '');
    return result;
  } catch (error) {
    const uncertain = dispatched && !connectFailed;
    await bound.repo.finalizeAttempt({
      dispatchId,
      attemptId,
      attemptStatus: uncertain ? 'unknown' : 'failed',
      dispatchStatus: uncertain ? 'unknown' : 'failed',
      settlementStatus: uncertain ? 'reconciliation_required' : 'pending',
      errorCode: uncertain ? 'provider_result_unknown' : 'media_not_sent',
      // Diagnostic identity is not a billing receipt or a retriable task ID.
      ...(uncertain && !bound.video && error instanceof ImageResponseError
        ? {
            finishReason: error.reason,
            ...(error.requestId ? {providerRequestId: error.requestId} : {}),
          }
        : {}),
      terminalDispatch: true,
    });
    if (!uncertain) throw new MediaNotSent();
    throw error;
  }
}

export async function dispatchMedia(
  r: GatewayMediaRequest,
  candidate: GatewayCandidateChannel,
  selector: RouteSelectorService,
  repo: GatewayDispatchRepository | undefined,
  send: typeof fetch,
  signal: AbortSignal,
  timeout: number,
): Promise<MediaReply> {
  const bound = binding(r, candidate, repo);
  if (r.task_id) {
    // Reads remain bound to the accepted task throughout credential drain.
    const existing = bound
      ? await bound.repo.originalMediaAttempt({...bound, taskId: r.task_id})
      : undefined;
    const result = await runGatewayMedia(r, send, signal);
    if (bound) await recordOutcome(bound, result, r.task_id, existing);
    return result;
  }
  if (bound) {
    await claimMediaOrder(bound, r.payload);
  }
  const lease = await selector.acquireRoute(
    [bound?.candidate ?? candidate],
    new Set(),
    timeout,
  );
  if (!lease) {
    if (bound) {
      await bound.repo.failUnrouted(bound.dispatchId, 'pending');
      throw new MediaNotSent();
    }
    throw new Error('Media capacity unavailable');
  }
  try {
    if (!bound) {
      signal.throwIfAborted();
      return await runGatewayMedia(r, send, signal);
    }
    return await submitMediaOrder(bound, r, send, signal);
  } finally {
    await lease.release();
  }
}
