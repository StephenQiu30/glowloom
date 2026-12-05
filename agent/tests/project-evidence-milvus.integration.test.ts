import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from '@jest/globals';
import { HttpClientService } from '../src/infrastructure/http/http-client.service.js';
import { PROJECT_EVIDENCE_COLLECTION } from '../src/infrastructure/milvus/milvus-collections.contracts.js';
import {
  ProjectEvidenceMilvusIndexService,
  type ProjectEvidenceVectorRecord,
} from '../src/infrastructure/milvus/project-evidence-milvus-index.service.js';

const origin = process.env.GLOWLOOM_TEST_AGENT_MILVUS_ORIGIN;
const dimensions = 1024;

async function provisionCollection(rawOrigin: string) {
  const endpoint = new URL(rawOrigin);
  if (
    endpoint.protocol !== 'http:' ||
    endpoint.hostname !== '127.0.0.1' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error('Expected an isolated loopback Milvus test instance');
  }
  async function post(operation: string, body: object): Promise<unknown> {
    const response = await fetch(
      new URL(`/v2/vectordb/collections/${operation}`, endpoint),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      },
    );
    expect(response.status).toBe(200);
    const result: unknown = await response.json();
    expect(result).toMatchObject({ code: 0 });
    return typeof result === 'object' && result && 'data' in result
      ? result.data
      : undefined;
  }

  const target = { collectionName: PROJECT_EVIDENCE_COLLECTION };
  const status = await post('has', target);
  if (
    !status ||
    typeof status !== 'object' ||
    !('has' in status) ||
    typeof status.has !== 'boolean'
  ) {
    throw new Error('Milvus did not report the test collection status');
  }
  if (!status.has) {
    const varchar = (fieldName: string, size: number) => ({
      fieldName,
      dataType: 'VarChar',
      elementTypeParams: { max_length: String(size) },
    });
    await post('create', {
      ...target,
      schema: {
        autoId: false,
        enableDynamicField: false,
        fields: [
          { ...varchar('id', 36), isPrimary: true },
          varchar('org_id', 36),
          varchar('project_id', 36),
          varchar('generation', 36),
          varchar('release_id', 36),
          varchar('profile', 128),
          varchar('kind', 80),
          varchar('source_id', 36),
          { fieldName: 'part', dataType: 'Int64' },
          varchar('source_version', 64),
          {
            fieldName: 'vector',
            dataType: 'FloatVector',
            elementTypeParams: { dim: String(dimensions) },
          },
        ],
      },
      indexParams: [
        {
          fieldName: 'vector',
          indexName: 'evidence_cosine',
          metricType: 'COSINE',
          indexType: 'FLAT',
        },
      ],
      params: { consistencyLevel: 'Strong' },
    });
  }
  await post('load', target);
}

(origin ? describe : describe.skip)(
  'Agent project evidence Milvus collection',
  () => {
    beforeAll(() => provisionCollection(origin ?? ''), 30_000);

    it('searches within the requested project and deletes only the selected vector', async () => {
      const milvus = new ProjectEvidenceMilvusIndexService(
        new HttpClientService(),
      );
      const config = { origin: origin ?? '', timeoutMs: 10_000 };
      const scope = {
        orgId: randomUUID(),
        projectId: randomUUID(),
        generation: randomUUID(),
        modelReleaseId: randomUUID(),
        profile: 'ark-251215-text-1024-asymmetric-v1',
      };
      const otherScope = { ...scope, projectId: randomUUID() };
      const vector = Array.from({ length: dimensions }, (_, i) =>
        i === 0 ? 1 : 0,
      );
      const record = (
        projectScope: typeof scope,
      ): ProjectEvidenceVectorRecord => ({
        ...projectScope,
        vectorId: randomUUID(),
        kind: 'canvas_node',
        sourceId: randomUUID(),
        part: 1,
        sourceVersion: 'a'.repeat(64),
        vector,
      });
      const first = record(scope);
      const second = record(scope);
      const otherProject = record(otherScope);
      try {
        await milvus.upsert(config, scope, [first, second]);
        await milvus.upsert(config, otherScope, [otherProject]);

        const hits = await milvus.search(config, scope, vector, 10);
        const unmatched = vector.map((_, index) => (index === 1 ? 1 : 0));
        expect(await milvus.search(config, scope, unmatched, 10)).toEqual([]);

        expect(hits.map((hit) => hit.vectorId).sort()).toEqual(
          [first.vectorId, second.vectorId].sort(),
        );
        expect(
          hits.find((hit) => hit.vectorId === first.vectorId)?.reference,
        ).toEqual({
          kind: first.kind,
          id: first.sourceId,
          part: first.part,
          version: first.sourceVersion,
        });

        await milvus.delete(config, scope, [
          first.vectorId,
          otherProject.vectorId,
        ]);
        expect(
          (await milvus.search(config, scope, vector, 10)).map(
            (hit) => hit.vectorId,
          ),
        ).toEqual([second.vectorId]);
        expect(
          (await milvus.search(config, otherScope, vector, 10)).map(
            (hit) => hit.vectorId,
          ),
        ).toEqual([otherProject.vectorId]);
        // A successful delete is not a write fence: the same old ID can
        // reappear. The next tombstone sweep must remove it again, not the replacement.
        await milvus.upsert(config, scope, [first]);
        expect(
          (await milvus.search(config, scope, vector, 10)).map(
            (hit) => hit.vectorId,
          ),
        ).toContain(first.vectorId);
        await milvus.delete(config, scope, [first.vectorId]);
        expect(
          (await milvus.search(config, scope, vector, 10)).map(
            (hit) => hit.vectorId,
          ),
        ).toEqual([second.vectorId]);
      } finally {
        await Promise.allSettled([
          milvus.delete(config, scope, [first.vectorId, second.vectorId]),
          milvus.delete(config, otherScope, [otherProject.vectorId]),
        ]);
      }
    }, 45_000);
  },
);
