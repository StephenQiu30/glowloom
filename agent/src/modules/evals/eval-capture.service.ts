import { Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { AgentError } from '../../common/errors/agent.errors.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import { EvalRepository } from './eval.repository.js';
import type { EvalCaseRecord } from './eval.types.js';

export const captureRunCaseSchema = z.object({
  datasetId: z.uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  expectations: z.record(z.string(), z.unknown()).default({}),
  rubric: z.record(z.string(), z.unknown()).default({}),
});
export type CaptureRunCaseInput = z.infer<typeof captureRunCaseSchema>;

/**
 * One-click production bad-case capture into dynamic `eval_cases` (Design 58 §4.3).
 * Sanitizes and snapshots an existing `ServiceRun` + `ContextManifest` directly
 * into Agent's PostgreSQL eval dataset — zero manual JSON editing.
 */
@Injectable()
export class EvalCaptureService {
  constructor(
    private readonly repository: EvalRepository,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async captureFromRun(
    runId: string,
    raw: CaptureRunCaseInput,
  ): Promise<EvalCaseRecord> {
    const input = captureRunCaseSchema.parse(raw);
    let goal = '';
    let replyText = '';
    let allowedCitations: string[] = [];
    let orchestrationSummary: Record<string, unknown> = {};

    if (this.prisma) {
      const run = await this.prisma.client.serviceRun.findUnique({
        where: { id: runId },
        include: {
          contextManifest: true,
          publicMessages: {
            where: { kind: 'assistant' },
            orderBy: { seq: 'desc' },
            take: 1,
          },
        },
      });
      if (!run) {
        throw new AgentError('not_found', `Run ${runId} not found`, 404);
      }
      goal = run.goal;
      replyText = run.publicMessages[0]?.content ?? '';
      const manifestObj =
        run.contextManifest?.manifest &&
        typeof run.contextManifest.manifest === 'object'
          ? (run.contextManifest.manifest as Record<string, unknown>)
          : {};
      if (Array.isArray(manifestObj.includedEvidenceCitations)) {
        allowedCitations = manifestObj.includedEvidenceCitations.filter(
          (item): item is string => typeof item === 'string',
        );
      }
      if (
        manifestObj.orchestration &&
        typeof manifestObj.orchestration === 'object'
      ) {
        orchestrationSummary = manifestObj.orchestration as Record<
          string,
          unknown
        >;
      }
    }

    return this.repository.createCase({
      datasetId: input.datasetId,
      title:
        input.title ?? `线上回流 · ${goal.slice(0, 48) || runId.slice(0, 8)}`,
      tags: [...new Set(['captured', ...input.tags])],
      sourceType: 'captured_from_run',
      sourceRunId: runId,
      input: {
        goal,
        replyText,
        candidateAnswer: replyText,
        allowedCitations,
        orchestrationSummary,
      },
      expectations: input.expectations,
      rubric: input.rubric,
      active: true,
    });
  }
}
