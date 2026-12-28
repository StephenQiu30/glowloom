import {
  opaqueId,
  projectMeasurements,
  recordDatasetRun,
  type SuiteObservation,
} from '@/infrastructure/observability/trace-projection.helper.js';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {Langfuse} from 'langfuse';
import type {Logger} from 'pino';
import {z} from 'zod';

import {promptNames, hostInstructions} from '@/config/agent-prompts.config.js';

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
      promptNames.map(async name => {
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
        async name => [name, await this.resolveRevision(name)] as const,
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
      ...(remoteVersion === undefined ? {} : {remoteVersion}),
    };
    this.cache.set(name, {revision, expiresAt: now + promptTtlMs});
    return revision;
  }

  startRunTrace(input: {runId: string}): AgentRunTracer {
    if (!this.client) {
      return NOOP_RUN_TRACER;
    }
    try {
      const id = opaqueId('run', input.runId);
      const trace = this.client.trace({id, name: 'agent.run'});
      return {
        recordSpan(name, data) {
          try {
            trace.span({
              name:
                name === 'plan.step' || name === 'context.memory'
                  ? name
                  : 'tool.call',
              ...(data.startTime ? {startTime: data.startTime} : {}),
              ...(data.endTime ? {endTime: data.endTime} : {}),
              output: projectMeasurements(data.output),
              metadata: projectMeasurements(data.metadata),
            });
          } catch {
            // Telemetry failures must never impact runtime execution.
          }
        },
        recordScore(name, value) {
          if (
            !Number.isFinite(value) ||
            ![
              'fabricated_citations',
              'evidence_hit_count',
              'replan_count',
              'critic_adjusted',
            ].includes(name)
          )
            return;
          try {
            trace.score({id: opaqueId(id, name), name, value});
          } catch {
            // Telemetry failures must never impact runtime execution.
          }
        },
        finish(output) {
          try {
            trace.update({output: projectMeasurements(output)});
          } catch {
            // Ignore telemetry errors.
          }
        },
      };
    } catch {
      return NOOP_RUN_TRACER;
    }
  }

  recordOutcome(runId: string, event: string) {
    if (
      !this.client ||
      !['run.completed', 'run.failed', 'run.cancelled'].includes(event)
    )
      return;
    try {
      const traceId = opaqueId('run', runId);
      const trace = this.client.trace({
        id: traceId,
        name: 'agent.run',
        output: {status: event.slice(4)},
      });
      trace.score({
        id: opaqueId(traceId, 'completed'),
        name: 'run.completed',
        value: event === 'run.completed' ? 1 : 0,
      });
    } catch {
      /* Best effort, even for failures before runtime initialization. */
    }
  }

  private readonly pending = new Set<Promise<void>>();
  recordEvaluation(event: SuiteObservation) {
    if (!this.client || this.pending.size >= 4) return;
    const task = recordDatasetRun(this.client, event)
      .catch(() => {
        this.logger.warn('Evaluation telemetry unavailable');
      })
      .finally(() => this.pending.delete(task));
    this.pending.add(task);
  }
  async shutdown(): Promise<void> {
    await Promise.allSettled(this.pending);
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
      hostInstructions[promptNames.find(id => id === safeName) ?? 'producer'];
    if (!this.promptsDir) return fallback;
    const filePath = path.join(this.promptsDir, `${safeName}.md`);
    try {
      return (await readFile(filePath, 'utf8')).trim();
    } catch {
      return fallback;
    }
  }
}
