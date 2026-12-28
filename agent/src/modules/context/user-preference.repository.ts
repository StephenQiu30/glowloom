import {randomUUID} from 'node:crypto';
import {Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {normalizeMemoryText} from '@/modules/context/context-memory-hygiene.helper.js';

export const MAX_ACTOR_PREFERENCES = 50;
export const MAX_PROJECT_PREFERENCES = 30;
export const MAX_PREF_KEY_LENGTH = 64;
export const MAX_PREF_VALUE_LENGTH = 500;

export interface UserPreferenceRecord {
  id: string;
  actorId: string;
  orgId: string;
  projectId?: string;
  scope: 'actor' | 'project';
  key: string;
  value: string;
  sourceRunId?: string;
  updatedAt: Date;
}

/**
 * Resolves effective creator preferences where `project` scope overrides
 * `actor` scope for the same key (Design 55 §3 & §4.3.1).
 */
export function resolveEffectivePreferences(
  records: readonly UserPreferenceRecord[],
): UserPreferenceRecord[] {
  const byKey = new Map<string, UserPreferenceRecord>();
  for (const record of records) {
    if (record.scope === 'actor') {
      byKey.set(record.key.toLowerCase(), record);
    }
  }
  for (const record of records) {
    if (record.scope === 'project') {
      byKey.set(record.key.toLowerCase(), record);
    }
  }
  return [...byKey.values()];
}

/**
 * Focused persistence store for `agent.user_preferences`.
 */
export class UserPreferenceStore {
  constructor(private readonly db: PrismaClient) {}

  async listActivePreferences(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
  }): Promise<UserPreferenceRecord[]> {
    const rows = await this.db.userPreference.findMany({
      where: {
        actorId: input.actorId,
        orgId: input.orgId,
        deletedAt: null,
      },
      orderBy: {updatedAt: 'desc'},
      select: {
        id: true,
        actorId: true,
        orgId: true,
        projectId: true,
        scope: true,
        prefKey: true,
        prefValue: true,
        sourceRunId: true,
        updatedAt: true,
      },
    });

    return rows
      .filter(
        row =>
          row.scope === 'actor' ||
          (row.scope === 'project' &&
            input.projectId !== undefined &&
            row.projectId === input.projectId),
      )
      .map(row => ({
        id: row.id,
        actorId: row.actorId,
        orgId: row.orgId,
        ...(row.projectId ? {projectId: row.projectId} : {}),
        scope: row.scope as 'actor' | 'project',
        key: row.prefKey,
        value: row.prefValue,
        ...(row.sourceRunId ? {sourceRunId: row.sourceRunId} : {}),
        updatedAt: row.updatedAt,
      }));
  }

  async upsertPreference(input: {
    expectedId?: string;
    expectedUpdatedAt?: string;
    createOnly?: boolean;
    actorId: string;
    orgId: string;
    projectId?: string;
    scope: 'actor' | 'project';
    key: string;
    value: string;
    sourceRunId?: string;
  }): Promise<UserPreferenceRecord> {
    const key = normalizeMemoryText(input.key).normalize('NFC');
    const value = normalizeMemoryText(input.value);
    if (!key || Array.from(key).length > MAX_PREF_KEY_LENGTH) {
      throw new AgentError(
        'invalid_request',
        `Preference key must be 1..${MAX_PREF_KEY_LENGTH} characters`,
        400,
      );
    }
    if (!value || Array.from(value).length > MAX_PREF_VALUE_LENGTH) {
      throw new AgentError(
        'invalid_request',
        `Preference value must be 1..${MAX_PREF_VALUE_LENGTH} characters`,
        400,
      );
    }
    const targetProjectId =
      input.scope === 'project' ? input.projectId?.trim() : undefined;
    if (input.scope === 'project' && !targetProjectId) {
      throw new AgentError(
        'invalid_request',
        'projectId is required for project-scoped preference',
        400,
      );
    }

    return this.db.$transaction(async tx => {
      // A scope lock covers both the quota and the partial unique index for an active key.
      const partition = [
        input.orgId,
        input.actorId,
        input.scope,
        targetProjectId ?? '',
      ].join('/');
      await tx.$queryRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${partition},0))::text`,
      );
      const scope = {
        actorId: input.actorId,
        orgId: input.orgId,
        projectId: targetProjectId ?? null,
        scope: input.scope,
        deletedAt: null,
      };
      const existing = await tx.userPreference.findFirst({
        where: {...scope, prefKey: key},
      });
      if (
        (input.createOnly && existing) ||
        ((input.expectedId !== undefined ||
          input.expectedUpdatedAt !== undefined) &&
          (!existing ||
            existing.id !== input.expectedId ||
            !input.expectedUpdatedAt ||
            existing.updatedAt.getTime() !==
              Date.parse(input.expectedUpdatedAt)))
      ) {
        throw new AgentError(
          'revision_conflict',
          '偏好已变更，请刷新后再编辑。',
          409,
        );
      }
      if (input.sourceRunId) {
        const source = await tx.serviceRun.findFirst({
          where: {
            id: input.sourceRunId,
            status: 'running',
            session: {
              actorId: input.actorId,
              orgId: input.orgId,
              archivedAt: null,
              ...(input.projectId ? {projectId: input.projectId} : {}),
            },
          },
          select: {id: true},
        });
        if (!source)
          throw new AgentError('unauthorized', '偏好来源已失效', 403);
      }
      if (!existing) {
        const limit =
          input.scope === 'project'
            ? MAX_PROJECT_PREFERENCES
            : MAX_ACTOR_PREFERENCES;
        if ((await tx.userPreference.count({where: scope})) >= limit)
          throw new AgentError(
            'preference_limit_exceeded',
            `个人偏好已达上限（${limit} 条），请先删除旧偏好。`,
            409,
          );
      }
      const data = {
        prefValue: value,
        sourceRunId: input.sourceRunId ?? null,
        // One visible millisecond identifies one revision, even for same-tick edits.
        updatedAt: new Date(
          Math.max(Date.now(), (existing?.updatedAt.getTime() ?? 0) + 1),
        ),
      };
      const row = existing
        ? existing.prefValue === value
          ? existing
          : await tx.userPreference.update({
              where: {id: existing.id, deletedAt: null},
              data,
            })
        : await tx.userPreference.create({
            data: {id: randomUUID(), ...scope, prefKey: key, ...data},
          });
      return {
        id: row.id,
        actorId: row.actorId,
        orgId: row.orgId,
        ...(row.projectId ? {projectId: row.projectId} : {}),
        scope: input.scope,
        key: row.prefKey,
        value: row.prefValue,
        ...(row.sourceRunId ? {sourceRunId: row.sourceRunId} : {}),
        updatedAt: row.updatedAt,
      };
    });
  }

  async softDeletePreference(input: {
    expectedUpdatedAt?: string;
    projectId: string;
    id: string;
    actorId: string;
    orgId: string;
  }): Promise<{deleted: boolean; id: string}> {
    const expected =
      input.expectedUpdatedAt === undefined
        ? undefined
        : Date.parse(input.expectedUpdatedAt);
    if (expected !== undefined && !Number.isFinite(expected))
      throw new AgentError('invalid_request', '偏好版本无效。', 400);
    const result = await this.db.userPreference.updateMany({
      where: {
        id: input.id,
        ...(expected !== undefined
          ? {updatedAt: {gte: new Date(expected), lt: new Date(expected + 1)}}
          : {}),
        OR: [
          {scope: 'actor', projectId: null},
          {scope: 'project', projectId: input.projectId},
        ],
        actorId: input.actorId,
        orgId: input.orgId,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    if (expected !== undefined && !result.count)
      throw new AgentError(
        'revision_conflict',
        '偏好已变更或已删除，请刷新后核对。',
        409,
      );
    return {deleted: result.count > 0, id: input.id};
  }
}
