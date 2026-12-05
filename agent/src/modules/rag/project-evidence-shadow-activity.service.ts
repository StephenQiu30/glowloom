import { status } from '@grpc/grpc-js';
import { Context } from '@temporalio/activity';
import type { BusinessGrpcClient } from '../../infrastructure/go-business/business-grpc.service.js';
import type { AgentMilvusConfig } from '../../infrastructure/milvus/milvus-client.service.js';
import type { ProjectEvidenceMilvusIndexService } from '../../infrastructure/milvus/project-evidence-milvus-index.service.js';
import type { ProjectEvidenceShadowActivities } from '../orchestration/temporal/project-evidence-shadow.contracts.js';

export function projectEvidenceShadowActivities(
  business: Pick<
    BusinessGrpcClient,
    'prepareProjectEvidenceShadowPage' | 'commitProjectEvidenceShadowPage'
  >,
  milvus: Pick<ProjectEvidenceMilvusIndexService, 'upsert'>,
  config: AgentMilvusConfig,
  cancellationSignal = () => Context.current().cancellationSignal,
): ProjectEvidenceShadowActivities {
  return {
    async copyProjectEvidenceShadowPage(lease) {
      const signal = cancellationSignal();
      const wireLease = {
        generation: lease.generation,
        owner: lease.owner,
        epoch: lease.epoch,
      };
      let phase: 'prepare' | 'write' | 'commit' = 'prepare';
      try {
        signal.throwIfAborted();
        const page = await business.prepareProjectEvidenceShadowPage(wireLease);
        const vectors = page.vectors ?? [];
        if (page.generation !== lease.generation || vectors.length > 16) {
          throw new Error('Invalid shadow vector page');
        }
        if (!vectors.length) return { accepted: 0, stopped: false };
        const scope = {
          orgId: page.org_id,
          projectId: page.project_id,
          generation: page.generation,
          modelReleaseId: page.model_release_id,
          profile: page.profile,
        };
        const records = vectors.map((vector) => {
          const ref = vector.reference;
          if (!ref) throw new Error('Missing shadow vector source');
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
        phase = 'write';
        await milvus.upsert(config, scope, records, signal);
        signal.throwIfAborted();
        phase = 'commit';
        const result = await business.commitProjectEvidenceShadowPage({
          lease: wireLease,
          vector_ids: records.map((record) => record.vectorId),
        });
        if (result.accepted !== records.length)
          throw new Error('Incomplete shadow vector receipt');
        return { accepted: result.accepted, stopped: false };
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
        throw new Error(`Project evidence shadow page ${phase} failed`);
      }
    },
  };
}
