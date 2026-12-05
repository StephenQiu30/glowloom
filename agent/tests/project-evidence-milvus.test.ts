import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from '@jest/globals';
import { HttpClientService } from '../src/infrastructure/http/http-client.service.js';
import { ProjectEvidenceMilvusIndexService } from '../src/infrastructure/milvus/project-evidence-milvus-index.service.js';

const scope = {
  orgId: '00000000-0000-4000-8000-000000000101',
  projectId: '00000000-0000-4000-8000-000000000102',
  generation: '00000000-0000-4000-8000-000000000103',
  modelReleaseId: '00000000-0000-4000-8000-000000000104',
  profile: 'project-evidence-profile-v1',
};

const record = {
  ...scope,
  vectorId: '00000000-0000-4000-8000-000000000201',
  kind: 'canvas_node',
  sourceId: '00000000-0000-4000-8000-000000000202',
  part: 1,
  sourceVersion: 'a'.repeat(64),
  vector: [0.25, 0.75],
};

describe('ProjectEvidenceMilvusIndexService', () => {
  it('uses a fixed project collection, writes references only, filters every scope field, and deletes by exact IDs', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
        string,
        unknown
      >;
      calls.push({ path: req.url ?? '', body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          req.url?.endsWith('/search')
            ? {
                code: 0,
                data: [
                  {
                    id: record.vectorId,
                    distance: 0.88,
                    org_id: scope.orgId,
                    project_id: scope.projectId,
                    generation: scope.generation,
                    release_id: scope.modelReleaseId,
                    profile: scope.profile,
                    kind: record.kind,
                    source_id: record.sourceId,
                    part: record.part,
                    source_version: record.sourceVersion,
                  },
                ],
              }
            : { code: 0 },
        ),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    const origin =
      typeof address === 'object' && address
        ? `http://127.0.0.1:${address.port}`
        : '';
    const milvus = new ProjectEvidenceMilvusIndexService(
      new HttpClientService(),
    );

    try {
      await milvus.upsert({ origin }, scope, [record]);
      const hits = await milvus.search({ origin }, scope, [0.1, 0.9], 6);
      await milvus.delete({ origin }, scope, [record.vectorId]);

      expect(calls.map((call) => call.path)).toEqual([
        '/v2/vectordb/entities/upsert',
        '/v2/vectordb/entities/search',
        '/v2/vectordb/entities/delete',
      ]);
      expect(calls[0]?.body.collectionName).toBe('agent_project_evidence');
      const written = (
        calls[0]?.body.data as Array<Record<string, unknown>>
      )[0];
      expect(written).toMatchObject({
        id: record.vectorId,
        org_id: scope.orgId,
        project_id: scope.projectId,
        generation: scope.generation,
        release_id: scope.modelReleaseId,
        profile: scope.profile,
        kind: record.kind,
        source_id: record.sourceId,
        part: record.part,
        source_version: record.sourceVersion,
        vector: record.vector,
      });
      expect(written).not.toHaveProperty('text');
      expect(written).not.toHaveProperty('excerpt');
      expect(calls[1]?.body.filter).toBe(
        `org_id == "${scope.orgId}" && project_id == "${scope.projectId}" && generation == "${scope.generation}" && release_id == "${scope.modelReleaseId}" && profile == "${scope.profile}"`,
      );
      expect(hits).toEqual([
        {
          vectorId: record.vectorId,
          score: 0.88,
          reference: {
            kind: record.kind,
            id: record.sourceId,
            part: record.part,
            version: record.sourceVersion,
          },
        },
      ]);
      expect(calls[2]?.body.filter).toBe(
        `org_id == "${scope.orgId}" && project_id == "${scope.projectId}" && generation == "${scope.generation}" && release_id == "${scope.modelReleaseId}" && profile == "${scope.profile}" && id in ["${record.vectorId}"]`,
      );
    } finally {
      server.close();
    }
  });

  it('rejects source text and mismatched scope before sending any vector write', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0 }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    const origin =
      typeof address === 'object' && address
        ? `http://127.0.0.1:${address.port}`
        : '';
    const milvus = new ProjectEvidenceMilvusIndexService(
      new HttpClientService(),
    );

    try {
      await expect(
        milvus.upsert({ origin }, scope, [
          { ...record, projectId: '00000000-0000-4000-8000-000000000999' },
        ]),
      ).rejects.toThrow(/scope/i);
      await expect(
        milvus.upsert({ origin }, scope, [
          { ...record, text: 'must not persist' } as typeof record,
        ]),
      ).rejects.toThrow(/unknown|text/i);
    } finally {
      server.close();
    }
  });
});
