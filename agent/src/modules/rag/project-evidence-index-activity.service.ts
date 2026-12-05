import { status } from '@grpc/grpc-js';
import { Context } from '@temporalio/activity';
import type { BusinessGrpcClient } from '../../infrastructure/go-business/business-grpc.service.js';
import type { AgentMilvusConfig } from '../../infrastructure/milvus/milvus-client.service.js';
import type { ProjectEvidenceMilvusIndexService } from '../../infrastructure/milvus/project-evidence-milvus-index.service.js';
import type { ProjectEvidenceIndexService } from './project-evidence-index.service.js';
import type { ProjectEvidenceIndexActivities } from '../orchestration/temporal/project-evidence-index.contracts.js';

export function projectEvidenceIndexActivities(
  business: Pick<
    BusinessGrpcClient,
    'prepareProjectEvidenceIndexPage' | 'commitProjectEvidenceIndexPage'
  >,
  milvus: Pick<ProjectEvidenceMilvusIndexService, 'upsert'>,
  config: AgentMilvusConfig,
  cancellationSignal = () => Context.current().cancellationSignal,
  liveIndex?: () =>
    Pick<ProjectEvidenceIndexService, 'indexPassages'> | undefined,
): ProjectEvidenceIndexActivities {
  return {
    async copyProjectEvidenceIndexPage(lease) {
      const signal = cancellationSignal();
      const wireLease = {
        generation: lease.generation,
        owner: lease.owner,
        epoch: lease.epoch,
      };
      let phase: 'prepare' | 'write' | 'commit' = 'prepare';
      try {
        signal.throwIfAborted();
        const page = await business.prepareProjectEvidenceIndexPage(wireLease);
        const vectors = page.vectors ?? [];
        if (page.generation !== lease.generation || vectors.length > 16) {
          throw new Error('Invalid index vector page');
        }
        const polling = page.keep_polling ? { keepPolling: true } : {};
        if (!vectors.length) return { accepted: 0, stopped: false, ...polling };
        const scope = {
          orgId: page.org_id,
          projectId: page.project_id,
          generation: page.generation,
          modelReleaseId: page.model_release_id,
          profile: page.profile,
        };
        const purchased = vectors.filter(
          (item) => item.text_to_embed !== undefined,
        );
        const cached = vectors.filter(
          (item) => item.text_to_embed === undefined,
        );
        phase = 'write';
        if (purchased.length) {
          const writer = liveIndex?.();
          if (!writer || !page.identity || !page.model_key)
            throw new Error('Unconfigured live project evidence writer');
          const identity = page.identity;
          const outcome = await writer.indexPassages({
            context: {
              identity: {
                actorId: identity.actor_id,
                orgId: identity.org_id,
                scopeId: identity.scope_id,
                projectId: identity.project_id,
              },
              generation: scope.generation,
              modelReleaseId: scope.modelReleaseId,
              profile: scope.profile,
              modelKey: page.model_key,
              indexLease: wireLease,
            },
            requestId: scope.generation,
            passages: purchased.map((item) => {
              if (!item.reference || !item.text_to_embed)
                throw new Error('Missing live source');
              return {
                vectorId: item.vector_id,
                reference: item.reference,
                text: item.text_to_embed,
              };
            }),
            timeoutMs: 20_000,
            signal,
          });
          if (
            outcome.length !== purchased.length ||
            outcome.some(({ indexed }) => !indexed)
          ) {
            throw new Error(
              'Project embedding has no settled vector to acknowledge',
            );
          }
        }
        if (cached.length) {
          const records = cached.map((vector) => {
            const ref = vector.reference;
            if (!ref) throw new Error('Missing cached vector source');
            return {
              ...scope,
              vectorId: vector.vector_id,
              kind: ref.kind,
              sourceId: ref.id,
              part: ref.part,
              sourceVersion: ref.version,
              vector: vector.values,
            };
          });
          signal.throwIfAborted();
          await milvus.upsert(config, scope, records, signal);
        }
        signal.throwIfAborted();
        phase = 'commit';
        const result = await business.commitProjectEvidenceIndexPage({
          lease: wireLease,
          vector_ids: vectors.map(({ vector_id }) => vector_id),
        });
        if (result.accepted !== vectors.length)
          throw new Error('Incomplete index vector receipt');
        return { accepted: result.accepted, stopped: false, ...polling };
      } catch (error: unknown) {
        signal.throwIfAborted();
        if (
          phase !== 'write' &&
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === status.PERMISSION_DENIED
        ) {
          return { accepted: 0, stopped: true };
        }
        // Avoid persisting gRPC/body/transport details in Temporal history.
        throw new Error(`Project evidence index page ${phase} failed`);
      }
    },
  };
}
