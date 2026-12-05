import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { HttpClientService } from '../http/http-client.service.js';
import type { AgentMilvusConfig } from './milvus-client.service.js';
import { PROJECT_EVIDENCE_COLLECTION } from './milvus-collections.contracts.js';

// Preserve the project COSINE profile's lower bound before Go authorization.
const minProjectEvidenceScore = 0.4;

export interface ProjectEvidenceVectorScope {
  orgId: string;
  projectId: string;
  generation: string;
  modelReleaseId: string;
  profile: string;
}

export interface ProjectEvidenceVectorRecord extends ProjectEvidenceVectorScope {
  vectorId: string;
  kind: string;
  sourceId: string;
  part: number;
  sourceVersion: string;
  vector: number[];
}

export interface ProjectEvidenceVectorHit {
  vectorId: string;
  score: number;
  reference: {
    kind: string;
    id: string;
    part: number;
    version: string;
  };
}

const scopeSchema = z.strictObject({
  orgId: z.uuid(),
  projectId: z.uuid(),
  generation: z.uuid(),
  modelReleaseId: z.uuid(),
  profile: z.string().min(1).max(128),
});

const vectorRecordSchema = z.strictObject({
  vectorId: z.uuid(),
  orgId: z.uuid(),
  projectId: z.uuid(),
  generation: z.uuid(),
  modelReleaseId: z.uuid(),
  profile: z.string().min(1).max(128),
  kind: z.string().min(1).max(80),
  sourceId: z.uuid(),
  part: z.number().int().min(1).max(10000),
  sourceVersion: z.string().regex(/^[a-f0-9]{64}$/),
  vector: z.array(z.number().finite()).min(1).max(8192),
});

const searchResponseSchema = z.object({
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

const writeResponseSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
});

function escapeFilterValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function checkedScope(
  scope: ProjectEvidenceVectorScope,
): ProjectEvidenceVectorScope {
  const parsed = scopeSchema.safeParse(scope);
  if (!parsed.success) throw new Error('Invalid project evidence vector scope');
  return parsed.data;
}

function scopeFilter(scope: ProjectEvidenceVectorScope): string {
  return [
    `org_id == "${escapeFilterValue(scope.orgId)}"`,
    `project_id == "${escapeFilterValue(scope.projectId)}"`,
    `generation == "${escapeFilterValue(scope.generation)}"`,
    `release_id == "${escapeFilterValue(scope.modelReleaseId)}"`,
    `profile == "${escapeFilterValue(scope.profile)}"`,
  ].join(' && ');
}

/**
 * Fixed-collection adapter for project evidence vectors. The only persisted
 * evidence fields are stable locators, version filters, and vectors; source text
 * is rejected by the strict record schema and is never sent to Milvus.
 */
@Injectable()
export class ProjectEvidenceMilvusIndexService {
  constructor(private readonly httpClient: HttpClientService) {}

  private headers(config: AgentMilvusConfig): Record<string, string> {
    return config.token ? { Authorization: `Bearer ${config.token}` } : {};
  }

  async upsert(
    config: AgentMilvusConfig,
    rawScope: ProjectEvidenceVectorScope,
    input: readonly ProjectEvidenceVectorRecord[],
    signal?: AbortSignal,
  ): Promise<void> {
    const scope = checkedScope(rawScope);
    const records = input.map((item) => vectorRecordSchema.parse(item));
    if (
      records.some(
        (record) =>
          record.orgId !== scope.orgId ||
          record.projectId !== scope.projectId ||
          record.generation !== scope.generation ||
          record.modelReleaseId !== scope.modelReleaseId ||
          record.profile !== scope.profile,
      )
    ) {
      throw new Error(
        'Project evidence vector record scope does not match batch',
      );
    }
    if (records.length === 0) return;

    const response = await this.httpClient.requestJson({
      method: 'POST',
      url: `${config.origin}/v2/vectordb/entities/upsert`,
      headers: this.headers(config),
      timeoutMs: config.timeoutMs ?? 10_000,
      ...(signal ? { signal } : {}),
      schema: writeResponseSchema,
      body: {
        collectionName: PROJECT_EVIDENCE_COLLECTION,
        data: records.map((record) => ({
          id: record.vectorId,
          org_id: record.orgId,
          project_id: record.projectId,
          generation: record.generation,
          release_id: record.modelReleaseId,
          profile: record.profile,
          kind: record.kind,
          source_id: record.sourceId,
          part: record.part,
          source_version: record.sourceVersion,
          vector: record.vector,
        })),
      },
    });
    if (!response || response.code !== 0) {
      throw new Error(
        `Project evidence Milvus upsert failed: ${response?.message ?? String(response?.code ?? 'empty')}`,
      );
    }
  }

  async search(
    config: AgentMilvusConfig,
    rawScope: ProjectEvidenceVectorScope,
    vector: readonly number[],
    limit: number,
  ): Promise<ProjectEvidenceVectorHit[]> {
    const scope = checkedScope(rawScope);
    const queryVector = z
      .array(z.number().finite())
      .min(1)
      .max(8192)
      .parse(vector);
    const response = await this.httpClient.requestJson({
      method: 'POST',
      url: `${config.origin}/v2/vectordb/entities/search`,
      headers: this.headers(config),
      timeoutMs: config.timeoutMs ?? 5_000,
      schema: searchResponseSchema,
      body: {
        collectionName: PROJECT_EVIDENCE_COLLECTION,
        data: [queryVector],
        annsField: 'vector',
        consistencyLevel: 'Strong',
        limit: Math.max(1, Math.min(50, Math.trunc(limit))),
        filter: scopeFilter(scope),
        outputFields: [
          'org_id',
          'project_id',
          'generation',
          'release_id',
          'profile',
          'kind',
          'source_id',
          'part',
          'source_version',
        ],
      },
    });
    if (!response || response.code !== 0) {
      throw new Error(
        `Project evidence Milvus search failed: ${response?.message ?? String(response?.code ?? 'empty')}`,
      );
    }

    const hits: ProjectEvidenceVectorHit[] = [];
    for (const item of response.data) {
      if (item.distance < minProjectEvidenceScore) continue;
      const entity = item as Record<string, unknown>;
      if (
        entity.org_id !== scope.orgId ||
        entity.project_id !== scope.projectId ||
        entity.generation !== scope.generation ||
        entity.release_id !== scope.modelReleaseId ||
        entity.profile !== scope.profile
      ) {
        continue;
      }
      const reference = z
        .object({
          kind: z.string().min(1),
          id: z.uuid(),
          part: z.number().int().min(1).max(10000),
          version: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .safeParse({
          kind: entity.kind,
          id: entity.source_id,
          part: entity.part,
          version: entity.source_version,
        });
      if (!reference.success) continue;
      hits.push({
        vectorId: item.id,
        score: item.distance,
        reference: reference.data,
      });
    }
    return hits;
  }

  async delete(
    config: AgentMilvusConfig,
    rawScope: ProjectEvidenceVectorScope,
    vectorIds: readonly string[],
  ): Promise<void> {
    const scope = checkedScope(rawScope);
    const ids = z
      .array(z.uuid())
      .max(500)
      .parse([...vectorIds]);
    if (ids.length === 0) return;
    const idFilter = ids.map((id) => `"${escapeFilterValue(id)}"`).join(', ');
    const response = await this.httpClient.requestJson({
      method: 'POST',
      url: `${config.origin}/v2/vectordb/entities/delete`,
      headers: this.headers(config),
      timeoutMs: config.timeoutMs ?? 10_000,
      schema: writeResponseSchema,
      body: {
        collectionName: PROJECT_EVIDENCE_COLLECTION,
        filter: `${scopeFilter(scope)} && id in [${idFilter}]`,
      },
    });
    if (!response || response.code !== 0) {
      throw new Error(
        `Project evidence Milvus delete failed: ${response?.message ?? String(response?.code ?? 'empty')}`,
      );
    }
  }
}
