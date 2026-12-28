import {
  normalizeMemoryText,
  preferenceIntent,
} from '@/modules/context/context-memory-hygiene.helper.js';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {
  ContextMemoryRepository,
  UserPreferenceRecord,
} from '@/modules/context/context-memory.repository.js';
import type {ReasoningSanitizerService} from '@/modules/reasoning/reasoning-sanitizer.service.js';

interface Identity {
  actorId: string;
  orgId?: string;
  projectId: string;
}
export interface UserPreferenceView {
  id: string;
  scope: 'actor' | 'project';
  project_id?: string;
  pref_key: string;
  pref_value: string;
  source_run_id?: string;
  updated_at: string;
}

export interface UpsertUserPreferenceInput {
  expected_id?: string;
  expected_updated_at?: string;
  create_only?: boolean;
  scope: 'actor' | 'project';
  pref_key: string;
  pref_value: string;
  source_run_id?: string;
}

type PreferenceUpdate = {
  action: 'saved' | 'deleted';
  preference: UserPreferenceView;
};
const saveSchema = z.object({
  scope: z
    .enum(['project', 'actor'])
    .default('project')
    .describe(
      'project 表示仅对当前项目生效的个人偏好；actor 表示跨项目全局偏好',
    ),
  pref_key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('简短偏好主题键，例如 分镜比例、输出风格、对白节奏'),
  pref_value: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe('从用户原话摘录连续的偏好内容，禁止补写、转述或包含敏感凭据'),
});
const forgetSchema = z.object({
  pref_key: z.string().trim().min(1).max(64).describe('要删除的偏好主题键'),
  scope: z
    .enum(['project', 'actor'])
    .optional()
    .describe('省略时仅删除当前项目偏好，明确要求全局时选择 actor'),
});

export class UserPreferencesService {
  constructor(
    private readonly contextMemory: ContextMemoryRepository | undefined,
    private readonly reasoningSanitizer: ReasoningSanitizerService,
  ) {}
  private toPreferenceView(record: UserPreferenceRecord): UserPreferenceView {
    return {
      id: record.id,
      scope: record.scope,
      ...(record.projectId ? {project_id: record.projectId} : {}),
      pref_key: record.key,
      pref_value: record.value,
      ...(record.sourceRunId ? {source_run_id: record.sourceRunId} : {}),
      updated_at: record.updatedAt.toISOString(),
    };
  }

  async listUserPreferences(identity: Identity): Promise<{
    actor_preferences: UserPreferenceView[];
    project_preferences: UserPreferenceView[];
  }> {
    if (!this.contextMemory) {
      return {actor_preferences: [], project_preferences: []};
    }
    const orgId = identity.orgId ?? identity.actorId;
    const records = await this.contextMemory.listActivePreferences({
      actorId: identity.actorId,
      orgId,
      projectId: identity.projectId,
    });
    return {
      actor_preferences: records
        .filter(r => r.scope === 'actor')
        .map(r => this.toPreferenceView(r)),
      project_preferences: records
        .filter(r => r.scope === 'project')
        .map(r => this.toPreferenceView(r)),
    };
  }

  async upsertUserPreference(
    identity: Identity,
    input: UpsertUserPreferenceInput,
  ): Promise<{preference: UserPreferenceView}> {
    if (!this.contextMemory) {
      throw new AgentError(
        'internal_error',
        'Context memory repository is unavailable',
        503,
      );
    }
    const orgId = identity.orgId ?? identity.actorId;
    const sanitizedValue = this.reasoningSanitizer.redactForUi(
      input.pref_value.trim(),
    );
    const saved = await this.contextMemory.upsertPreference({
      actorId: identity.actorId,
      orgId,
      projectId: identity.projectId,
      scope: input.scope,
      key: input.pref_key,
      ...(input.expected_id ? {expectedId: input.expected_id} : {}),
      ...(input.expected_updated_at
        ? {expectedUpdatedAt: input.expected_updated_at}
        : {}),
      ...(input.create_only ? {createOnly: true} : {}),
      value: sanitizedValue,
      ...(input.source_run_id ? {sourceRunId: input.source_run_id} : {}),
    });
    return {preference: this.toPreferenceView(saved)};
  }

  async deleteUserPreference(
    identity: Identity,
    preferenceId: string,
    expectedUpdatedAt?: string,
  ): Promise<{deleted: boolean; id: string}> {
    if (!this.contextMemory) {
      throw new AgentError(
        'internal_error',
        'Context memory repository is unavailable',
        503,
      );
    }
    const orgId = identity.orgId ?? identity.actorId;
    const result = await this.contextMemory.softDeletePreference({
      id: preferenceId,
      ...(expectedUpdatedAt !== undefined ? {expectedUpdatedAt} : {}),
      projectId: identity.projectId,
      actorId: identity.actorId,
      orgId,
    });
    return result;
  }

  tools(
    identity: Identity,
    runId: string,
    authorGoal: string,
    onUpdate: (update: PreferenceUpdate) => void,
  ) {
    const intent = preferenceIntent(authorGoal);
    if (!this.contextMemory || !intent) return {};
    const scopeError = () =>
      new AgentError('unauthorized', '仅能按创作者原文和范围修改个人偏好', 403);
    if (intent.action === 'save')
      return {
        remember_user_preference: {
          description:
            '仅在创作者明确表达长期持久偏好（例如“以后都按……”“记住我喜欢……”“后续回复统一……”）时调用，用于保存个人偏好（不会修改团队项目约定）。一次性临时要求请勿调用。',
          inputSchema: saveSchema,
          mcp: {
            _meta: {
              roles: ['producer'],
              effect: 'write' as const,
            },
          },
          execute: async (rawArgs: unknown) => {
            const parsed = saveSchema.parse(rawArgs);
            const value = normalizeMemoryText(parsed.pref_value);
            if (
              parsed.scope !== intent.scope ||
              !intent.source.includes(value) ||
              !/[\p{L}\p{N}]/u.test(value) ||
              !/[\p{L}\p{N}]/u.test(parsed.pref_key) ||
              /(?:密码|密钥|api[_ -]?key|authorization:|bearer\s)/i.test(
                parsed.pref_key,
              )
            )
              throw scopeError();
            const {preference} = await this.upsertUserPreference(identity, {
              ...parsed,
              source_run_id: runId,
            });
            if (preference.source_run_id !== runId)
              return {status: 'unchanged', preference};
            onUpdate({action: 'saved', preference});
            return {status: 'saved', preference};
          },
        },
      };
    return {
      forget_user_preference: {
        description: '当创作者明确要求忘掉或删除之前保存的某条个人偏好时调用。',
        inputSchema: forgetSchema,
        mcp: {
          _meta: {
            roles: ['producer'],
            effect: 'write' as const,
          },
        },
        execute: async (rawArgs: unknown) => {
          const parsed = forgetSchema.parse(rawArgs);
          if (
            (parsed.scope && parsed.scope !== intent.scope) ||
            !intent.source.toLowerCase().includes(parsed.pref_key.toLowerCase())
          )
            throw scopeError();
          const listed = await this.listUserPreferences(identity);
          const candidates = [
            ...(intent.scope !== 'actor' ? listed.project_preferences : []),
            ...(intent.scope !== 'project' ? listed.actor_preferences : []),
          ].filter(
            item =>
              item.pref_key.toLowerCase() === parsed.pref_key.toLowerCase(),
          );
          const deletedItems: UserPreferenceView[] = [];
          for (const candidate of candidates) {
            const res = await this.deleteUserPreference(
              identity,
              candidate.id,
              candidate.updated_at,
            );
            if (res.deleted) {
              deletedItems.push(candidate);
              onUpdate({action: 'deleted', preference: candidate});
            }
          }
          return {
            status: deletedItems.length > 0 ? 'deleted' : 'not_found',
            deleted: deletedItems,
          };
        },
      },
    };
  }
}
