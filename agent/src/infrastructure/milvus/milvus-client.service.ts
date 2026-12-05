import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { HttpClientService } from '../http/http-client.service.js';
import { PROJECT_EVIDENCE_COLLECTION } from './milvus-collections.contracts.js';

export interface AgentMilvusConfig {
  origin: string;
  token?: string;
  timeoutMs?: number;
}

export interface AgentMilvusSearchInput {
  collection: string;
  orgId: string;
  actorId?: string;
  embeddingVersion: string;
  vector: number[];
  limit: number;
  outputFields?: string[];
}

export interface AgentMilvusHit {
  id: string;
  distance: number;
  entity: Record<string, unknown>;
}

const milvusSearchResponseSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  data: z
    .array(
      z
        .object({
          id: z.union([z.string(), z.number()]).transform(String),
          distance: z.number(),
        })
        .passthrough(),
    )
    .default([]),
});

const milvusWriteResponseSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
});

function assertPrivateAgentCollection(collection: string): void {
  if (
    !/^agent_[a-z][a-z0-9_]{1,60}$/.test(collection) ||
    collection === PROJECT_EVIDENCE_COLLECTION
  ) {
    throw new Error(
      `Disallowed Milvus collection "${collection}": the private index client cannot access project evidence collections.`,
    );
  }
}

function escapeFilterValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Agent-private Milvus v2 REST client (e.g. `agent_skill_index`,
 * `agent_memory_index`). Strictly isolated from Go's `project_evidence`
 * collection, enforces tenant/version filters, and performs zero runtime DDL.
 */
@Injectable()
export class AgentMilvusClientService {
  constructor(private readonly httpClient: HttpClientService) {}

  private headers(token?: string): Record<string, string> {
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async search(
    config: AgentMilvusConfig,
    input: AgentMilvusSearchInput,
  ): Promise<AgentMilvusHit[]> {
    assertPrivateAgentCollection(input.collection);
    const filters = [
      `org_id == "${escapeFilterValue(input.orgId)}"`,
      `embedding_version == "${escapeFilterValue(input.embeddingVersion)}"`,
    ];
    if (input.actorId) {
      filters.push(`actor_id == "${escapeFilterValue(input.actorId)}"`);
    }

    const res = await this.httpClient.requestJson({
      method: 'POST',
      url: `${config.origin}/v2/vectordb/entities/search`,
      headers: this.headers(config.token),
      timeoutMs: config.timeoutMs ?? 5_000,
      schema: milvusSearchResponseSchema,
      body: {
        collectionName: input.collection,
        data: [input.vector],
        limit: Math.max(1, Math.min(50, input.limit)),
        filter: filters.join(' && '),
        ...(input.outputFields?.length
          ? { outputFields: input.outputFields }
          : {}),
      },
    });
    if (!res || res.code !== 0) {
      throw new Error(
        `Milvus search failed: ${res?.message ?? String(res?.code ?? 'empty')}`,
      );
    }
    return res.data.map(({ id, distance, ...entity }) => ({
      id,
      distance,
      entity,
    }));
  }

  async upsert(
    config: AgentMilvusConfig,
    collection: string,
    records: ReadonlyArray<Record<string, unknown>>,
  ): Promise<void> {
    assertPrivateAgentCollection(collection);
    if (records.length === 0) return;
    const res = await this.httpClient.requestJson({
      method: 'POST',
      url: `${config.origin}/v2/vectordb/entities/upsert`,
      headers: this.headers(config.token),
      timeoutMs: config.timeoutMs ?? 10_000,
      schema: milvusWriteResponseSchema,
      body: {
        collectionName: collection,
        data: records,
      },
    });
    if (!res || res.code !== 0) {
      throw new Error(
        `Milvus upsert failed: ${res?.message ?? String(res?.code ?? 'empty')}`,
      );
    }
  }

  async delete(
    config: AgentMilvusConfig,
    input: {
      collection: string;
      orgId: string;
      ids?: readonly string[];
      extraFilter?: string;
    },
  ): Promise<void> {
    assertPrivateAgentCollection(input.collection);
    const filters = [`org_id == "${escapeFilterValue(input.orgId)}"`];
    if (input.ids && input.ids.length > 0) {
      const escaped = input.ids
        .map((id) => `"${escapeFilterValue(id)}"`)
        .join(', ');
      filters.push(`id in [${escaped}]`);
    }
    if (input.extraFilter && input.extraFilter.trim().length > 0) {
      filters.push(`(${input.extraFilter.trim()})`);
    }
    const res = await this.httpClient.requestJson({
      method: 'POST',
      url: `${config.origin}/v2/vectordb/entities/delete`,
      headers: this.headers(config.token),
      timeoutMs: config.timeoutMs ?? 10_000,
      schema: milvusWriteResponseSchema,
      body: {
        collectionName: input.collection,
        filter: filters.join(' && '),
      },
    });
    if (!res || res.code !== 0) {
      throw new Error(
        `Milvus delete failed: ${res?.message ?? String(res?.code ?? 'empty')}`,
      );
    }
  }
}
