import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Langfuse } from 'langfuse';
import type { Logger } from 'pino';
import { z } from 'zod';

export const promptByRole = {
  producer: 'producer',
  scriptwriter: 'scriptwriter',
  asset_director: 'asset-director',
  production: 'production',
  continuity_reviewer: 'continuity-reviewer',
} as const;
const promptNames = Object.values(promptByRole);
const hostInstructions: Record<(typeof promptNames)[number], string> = {
  producer:
    '你是 Glowloom 的创作助手。围绕本轮目标组织答复，依据已提供的材料说明证据和缺口；操作结果以工具回执为准。',
  scriptwriter: '根据本轮提供的材料提出文本候选并标明依据。',
  'asset-director': '核对创作资料的引用、规格和待确认项。',
  production: '依据输入与工具回执整理可执行的制作建议。',
  'continuity-reviewer':
    '独立核查材料中的陈述与证据。列出矛盾和待核实项，保持只读。',
};
const promptRevisionSchema = z.object({
  text: z.string().min(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  remoteVersion: z.number().int().positive().optional(),
});
export const promptSnapshotSchema = z.record(
  z.enum(promptNames),
  promptRevisionSchema,
);
export type PromptSnapshot = z.infer<typeof promptSnapshotSchema>;
type PromptRevision = z.infer<typeof promptRevisionSchema>;

export interface LangfuseConfig {
  baseUrl: string;
  publicKey: string;
  secretKey: string;
}

export interface AgentRunTracer {
  recordSpan(
    name: string,
    data: {
      startTime?: Date;
      endTime?: Date;
      input?: unknown;
      output?: unknown;
      metadata?: Record<string, unknown>;
    },
  ): void;
  recordScore?(name: string, value: number, comment?: string): void;
  finish(output: Record<string, unknown>): void;
}

const NOOP_RUN_TRACER: AgentRunTracer = {
  recordSpan() {
    // No-op when Langfuse is disabled.
  },
  recordScore() {
    // No-op when Langfuse is disabled.
  },
  finish() {
    // No-op when Langfuse is disabled.
  },
};

interface CachedPrompt {
  revision: PromptRevision;
  expiresAt: number;
}

const promptTtlMs = 60_000;

export class PromptRegistry {
  private readonly client: Langfuse | undefined;
  private readonly cache = new Map<string, CachedPrompt>();
  private readonly promptsDir: string | undefined;

  constructor(
    config: LangfuseConfig | undefined,
    private readonly logger: Logger,
    promptsDir?: string,
  ) {
    this.promptsDir = promptsDir;
    if (config) {
      this.client = new Langfuse({
        baseUrl: config.baseUrl,
        publicKey: config.publicKey,
        secretKey: config.secretKey,
      });
    }
  }

  async resolve(name: string, fallbackText?: string): Promise<string> {
    return (await this.resolveRevision(name, fallbackText)).text;
  }

  async validateLocal(): Promise<void> {
    const directory = this.promptsDir;
    if (!directory) return;
    await Promise.all(
      promptNames.map(async (name) => {
        const file = path.join(directory, `${name}.md`);
        if (!(await readFile(file, 'utf8')).trim()) {
          throw new Error(`Required local prompt is empty: ${file}`);
        }
      }),
    );
  }

  async snapshot(): Promise<PromptSnapshot> {
    const revisions = await Promise.all(
      promptNames.map(
        async (name) => [name, await this.resolveRevision(name)] as const,
      ),
    );
    return promptSnapshotSchema.parse(Object.fromEntries(revisions));
  }

  private async resolveRevision(
    name: string,
    fallbackText?: string,
  ): Promise<PromptRevision> {
    const now = Date.now();
    const cached = this.cache.get(name);
    if (cached && cached.expiresAt > now) {
      return cached.revision;
    }

    if (this.client) {
      try {
        const prompt = await this.client.getPrompt(name, undefined, {
          cacheTtlSeconds: 60,
          type: 'text',
        });
        const compiled = prompt.compile({});
        if (compiled.trim().length > 0) {
          return this.cacheRevision(name, compiled, now, prompt.version);
        }
      } catch (error: unknown) {
        this.logger.warn(
          {
            promptName: name,
            err: error instanceof Error ? error.message : String(error),
          },
          'Langfuse prompt fetch failed; falling back to local prompt',
        );
      }
    }

    const local = await this.readLocalPrompt(name, fallbackText);
    return this.cacheRevision(name, local, now);
  }

  private cacheRevision(
    name: string,
    text: string,
    now: number,
    remoteVersion?: number,
  ): PromptRevision {
    const revision = {
      text,
      digest: createHash('sha256').update(text).digest('hex'),
      ...(remoteVersion === undefined ? {} : { remoteVersion }),
    };
    this.cache.set(name, { revision, expiresAt: now + promptTtlMs });
    return revision;
  }

  startRunTrace(input: {
    runId: string;
    sessionId: string;
    actorId: string;
    orgId?: string;
    projectId: string;
    goal: string;
    modelKey?: string;
  }): AgentRunTracer {
    if (!this.client) {
      return NOOP_RUN_TRACER;
    }
    try {
      const trace = this.client.trace({
        id: input.runId,
        name: 'agent.run',
        userId: input.actorId,
        sessionId: input.sessionId,
        input: { goal: input.goal.slice(0, 500) },
        metadata: {
          projectId: input.projectId,
          ...(input.orgId ? { orgId: input.orgId } : {}),
          ...(input.modelKey ? { modelKey: input.modelKey } : {}),
        },
      });
      return {
        recordSpan(name, data) {
          try {
            trace.span({
              name,
              ...(data.startTime ? { startTime: data.startTime } : {}),
              ...(data.endTime ? { endTime: data.endTime } : {}),
              ...(data.input !== undefined ? { input: data.input } : {}),
              ...(data.output !== undefined ? { output: data.output } : {}),
              ...(data.metadata ? { metadata: data.metadata } : {}),
            });
          } catch {
            // Telemetry failures must never impact runtime execution.
          }
        },
        recordScore(name, value, comment) {
          try {
            trace.score({
              name,
              value,
              ...(comment ? { comment } : {}),
            });
          } catch {
            // Telemetry failures must never impact runtime execution.
          }
        },
        finish(output) {
          try {
            trace.update({
              output,
            });
          } catch {
            // Ignore telemetry errors.
          }
        },
      };
    } catch {
      return NOOP_RUN_TRACER;
    }
  }

  recordTraceScore(input: {
    traceId: string;
    name: string;
    value: number;
    comment?: string;
  }): void {
    if (!this.client) return;
    try {
      this.client.score({
        traceId: input.traceId,
        name: input.name,
        value: input.value,
        ...(input.comment ? { comment: input.comment } : {}),
      });
    } catch {
      // Ignore telemetry errors.
    }
  }

  async shutdown(): Promise<void> {
    if (this.client) {
      await this.client.shutdownAsync();
    }
  }

  private async readLocalPrompt(
    name: string,
    fallbackText?: string,
  ): Promise<string> {
    const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '');
    const fallback =
      fallbackText ??
      hostInstructions[promptNames.find((id) => id === safeName) ?? 'producer'];
    if (!this.promptsDir) return fallback;
    const filePath = path.join(this.promptsDir, `${safeName}.md`);
    try {
      return (await readFile(filePath, 'utf8')).trim();
    } catch {
      return fallback;
    }
  }
}
