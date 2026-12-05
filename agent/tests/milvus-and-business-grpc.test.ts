import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from '@jest/globals';
import { buildBusinessGrpcMetadata } from '../src/infrastructure/go-business/business-grpc.service.js';
import { HttpClientService } from '../src/infrastructure/http/http-client.service.js';
import { AgentMilvusClientService } from '../src/infrastructure/milvus/milvus-client.service.js';
import { runWithTraceContext } from '../src/infrastructure/observability/trace-context.store.js';

describe('Agent private MilvusModule & GoBusiness gRPC metadata', () => {
  it('blocks both project evidence collections and enforces tenant/version filters on private collections', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const mockMilvus = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      capturedBody = JSON.parse(
        Buffer.concat(chunks).toString('utf8'),
      ) as Record<string, unknown>;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 0,
          data: [{ id: 'skill-1', distance: 0.91, name: 'short-drama-review' }],
        }),
      );
    });
    mockMilvus.listen(0, '127.0.0.1');
    await once(mockMilvus, 'listening');
    const addr = mockMilvus.address();
    const origin =
      typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

    try {
      const milvus = new AgentMilvusClientService(new HttpClientService());

      for (const collection of ['project_evidence', 'agent_project_evidence']) {
        await expect(
          milvus.search(
            { origin },
            {
              collection,
              orgId: 'org-1',
              embeddingVersion: 'doubao-v1',
              vector: [0.1, 0.2],
              limit: 5,
            },
          ),
        ).rejects.toThrow(/Disallowed Milvus collection/);
      }
      expect(capturedBody).toBeUndefined();

      const hits = await milvus.search(
        { origin, token: 'milvus-token' },
        {
          collection: 'agent_skill_index',
          orgId: 'org-1',
          actorId: 'actor-9',
          embeddingVersion: 'doubao-v1',
          vector: [0.1, 0.2],
          limit: 5,
          outputFields: ['name'],
        },
      );
      expect(hits).toHaveLength(1);
      expect(hits[0]?.id).toBe('skill-1');
      expect(capturedBody?.filter).toBe(
        'org_id == "org-1" && embedding_version == "doubao-v1" && actor_id == "actor-9"',
      );
    } finally {
      mockMilvus.close();
    }
  });

  it('builds AgentBusiness gRPC metadata with auth, audience, and AsyncLocalStorage traceparent', () => {
    const traceparent =
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const meta = runWithTraceContext({ traceparent }, () =>
      buildBusinessGrpcMetadata('business-token-secret-32-chars-minimum'),
    );
    expect(meta.get('authorization')).toEqual([
      'Bearer business-token-secret-32-chars-minimum',
    ]);
    expect(meta.get('x-agent-audience')).toEqual(['agent-business']);
    expect(meta.get('traceparent')).toEqual([traceparent]);
  });
});
