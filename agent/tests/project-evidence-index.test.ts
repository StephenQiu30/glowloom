import { describe, expect, it } from '@jest/globals';
import type { AgentMilvusConfig } from '../src/infrastructure/milvus/milvus-client.service.js';
import {
  ProjectEvidenceMilvusIndexService,
  type ProjectEvidenceVectorHit,
  type ProjectEvidenceVectorRecord,
  type ProjectEvidenceVectorScope,
} from '../src/infrastructure/milvus/project-evidence-milvus-index.service.js';
import type {
  ProjectEvidenceEmbeddingProvider,
  ProjectEvidenceIndexContext,
} from '../src/modules/rag/rag.types.js';
import {
  ProjectEvidenceIndexService,
  type ProjectEvidenceIndexPassage,
} from '../src/modules/rag/project-evidence-index.service.js';

const context: ProjectEvidenceIndexContext = {
  identity: {
    actorId: '00000000-0000-4000-8000-000000000101',
    orgId: '00000000-0000-4000-8000-000000000102',
    scopeId: '00000000-0000-4000-8000-000000000103',
    projectId: '00000000-0000-4000-8000-000000000104',
  },
  generation: '00000000-0000-4000-8000-000000000105',
  modelReleaseId: '00000000-0000-4000-8000-000000000106',
  profile: 'project-evidence-profile-v1',
  modelKey: 'test-embedding',
};

const passage: ProjectEvidenceIndexPassage = {
  vectorId: '00000000-0000-4000-8000-000000000201',
  reference: {
    kind: 'canvas_node',
    id: '00000000-0000-4000-8000-000000000202',
    part: 1,
    version: 'a'.repeat(64),
  },
  text: 'authorised source passage',
};

const scope: ProjectEvidenceVectorScope = {
  orgId: context.identity.orgId,
  projectId: '00000000-0000-4000-8000-000000000104',
  generation: context.generation,
  modelReleaseId: context.modelReleaseId,
  profile: context.profile,
};

describe('ProjectEvidenceIndexService', () => {
  it('embeds single passages with stable billable keys and persists only settled vectors', async () => {
    const config: AgentMilvusConfig = { origin: 'https://milvus.example.test' };
    const embedCalls: Parameters<
      ProjectEvidenceEmbeddingProvider['embed']
    >[0][] = [];
    let settlementStatus: 'settled' | 'reconciliation_required' = 'settled';
    const embeddingProvider: ProjectEvidenceEmbeddingProvider = {
      async embed(input) {
        embedCalls.push(input);
        return { vector: [0.25, 0.75], settlementStatus };
      },
    };
    const upserts: Array<{
      scope: ProjectEvidenceVectorScope;
      records: readonly ProjectEvidenceVectorRecord[];
    }> = [];
    const milvus = {
      async upsert(
        _config: AgentMilvusConfig,
        vectorScope: ProjectEvidenceVectorScope,
        records: readonly ProjectEvidenceVectorRecord[],
      ) {
        upserts.push({ scope: vectorScope, records });
      },
      async search(): Promise<ProjectEvidenceVectorHit[]> {
        return [];
      },
      async delete() {},
    } as unknown as ProjectEvidenceMilvusIndexService;
    const service = new ProjectEvidenceIndexService(
      milvus,
      embeddingProvider,
      config,
    );

    const first = await service.indexPassages({
      context,
      requestId: 'workflow-pass-1',
      passages: [passage],
    });
    settlementStatus = 'reconciliation_required';
    const second = await service.indexPassages({
      context,
      requestId: 'workflow-pass-1',
      passages: [passage],
    });

    expect(first).toEqual([
      {
        vectorId: passage.vectorId,
        settlementStatus: 'settled',
        indexed: true,
      },
    ]);
    expect(second).toEqual([
      {
        vectorId: passage.vectorId,
        settlementStatus: 'reconciliation_required',
        indexed: false,
      },
    ]);
    expect(embedCalls).toHaveLength(2);
    expect(embedCalls[0]?.projectEvidence).toMatchObject({
      purpose: 'document',
      sourceReference: passage.reference,
    });
    expect(embedCalls[0]?.idempotencyKey).toMatch(
      /^project-rag\/doc\/[a-f0-9]{64}$/,
    );
    expect(embedCalls[1]?.idempotencyKey).toBe(embedCalls[0]?.idempotencyKey);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toEqual({
      scope,
      records: [
        {
          ...scope,
          vectorId: passage.vectorId,
          kind: passage.reference.kind,
          sourceId: passage.reference.id,
          part: passage.reference.part,
          sourceVersion: passage.reference.version,
          vector: [0.25, 0.75],
        },
      ],
    });
    expect(upserts[0]?.records[0]).not.toHaveProperty('text');
  });

  it('embeds a query with query-purpose billing before reading project vectors', async () => {
    const config: AgentMilvusConfig = { origin: 'https://milvus.example.test' };
    const embedCalls: Parameters<
      ProjectEvidenceEmbeddingProvider['embed']
    >[0][] = [];
    const embeddingProvider: ProjectEvidenceEmbeddingProvider = {
      async embed(input) {
        embedCalls.push(input);
        return { vector: [0.5, 0.5], settlementStatus: 'settled' };
      },
    };
    const expectedHits: ProjectEvidenceVectorHit[] = [
      {
        vectorId: passage.vectorId,
        score: 0.91,
        reference: passage.reference,
      },
    ];
    const searches: Array<{
      scope: ProjectEvidenceVectorScope;
      vector: readonly number[];
      limit: number;
    }> = [];
    const milvus = {
      async upsert() {},
      async search(
        _config: AgentMilvusConfig,
        vectorScope: ProjectEvidenceVectorScope,
        vector: readonly number[],
        limit: number,
      ) {
        searches.push({ scope: vectorScope, vector, limit });
        return expectedHits;
      },
      async delete() {},
    } as unknown as ProjectEvidenceMilvusIndexService;
    const service = new ProjectEvidenceIndexService(
      milvus,
      embeddingProvider,
      config,
    );

    const result = await service.search({
      context,
      requestId: 'run-query-1',
      idempotencyKey: 'rag/query/run-query-1/0',
      query: 'how does the ship arrive?',
      limit: 6,
    });

    expect(embedCalls[0]?.projectEvidence).toMatchObject({
      purpose: 'query',
      generation: context.generation,
      modelReleaseId: context.modelReleaseId,
    });
    expect(embedCalls[0]?.projectEvidence.sourceReference).toBeUndefined();
    expect(result).toEqual({ hits: expectedHits, settlementStatus: 'settled' });
    expect(searches).toEqual([{ scope, vector: [0.5, 0.5], limit: 6 }]);
  });

  it('batches settled vectors into a single Milvus upsert while skipping unsettled passages', async () => {
    const config: AgentMilvusConfig = { origin: 'https://milvus.example.test' };
    const passage2: ProjectEvidenceIndexPassage = {
      ...passage,
      vectorId: '00000000-0000-4000-8000-000000000203',
      reference: { ...passage.reference, part: 2 },
      text: 'second authorised passage',
    };
    const passage3: ProjectEvidenceIndexPassage = {
      ...passage,
      vectorId: '00000000-0000-4000-8000-000000000204',
      reference: { ...passage.reference, part: 3 },
      text: 'unsettled passage',
    };
    const embeddingProvider: ProjectEvidenceEmbeddingProvider = {
      async embed(input) {
        if (input.text === 'unsettled passage') {
          return {
            vector: [0.1, 0.9],
            settlementStatus: 'reconciliation_required',
          };
        }
        return { vector: [0.6, 0.4], settlementStatus: 'settled' };
      },
    };
    const upserts: Array<readonly ProjectEvidenceVectorRecord[]> = [];
    const milvus = {
      async upsert(
        _config: AgentMilvusConfig,
        _vectorScope: ProjectEvidenceVectorScope,
        records: readonly ProjectEvidenceVectorRecord[],
      ) {
        upserts.push(records);
      },
      async search(): Promise<ProjectEvidenceVectorHit[]> {
        return [];
      },
      async delete() {},
    } as unknown as ProjectEvidenceMilvusIndexService;

    const service = new ProjectEvidenceIndexService(
      milvus,
      embeddingProvider,
      config,
    );
    const outcomes = await service.indexPassages({
      context,
      requestId: 'workflow-batch-1',
      passages: [passage, passage2, passage3],
    });

    expect(outcomes).toEqual([
      {
        vectorId: passage.vectorId,
        settlementStatus: 'settled',
        indexed: true,
      },
      {
        vectorId: passage2.vectorId,
        settlementStatus: 'settled',
        indexed: true,
      },
      {
        vectorId: passage3.vectorId,
        settlementStatus: 'reconciliation_required',
        indexed: false,
      },
    ]);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]?.map((r) => r.vectorId)).toEqual([
      passage.vectorId,
      passage2.vectorId,
    ]);
  });
});
