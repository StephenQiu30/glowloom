import type { Logger } from 'pino';
import type { RunEvidence } from './run-evidence.store.js';
import { runIdentifier } from '../../infrastructure/identity/run-identifier.helper.js';
import type { AgenticRagOrchestratorService } from './agentic-rag-orchestrator.service.js';
import type {
  AgenticRagRequest,
  ProjectEvidenceGateway,
  ProjectEvidenceIndexContext,
  ValidateProjectEvidenceCandidates,
} from './rag.types.js';

/** Collects authorized project observations for the current Agent Run. */
export class RunPerceptionService {
  constructor(
    private readonly orchestrator: AgenticRagOrchestratorService,
    private readonly validateCandidates: ValidateProjectEvidenceCandidates,
    private readonly logger: Logger,
  ) {}

  async observe(input: {
    runId: string;
    question: string;
    recentHistory: NonNullable<AgenticRagRequest['recentHistory']>;
    evidenceReview: boolean;
    gateway: ProjectEvidenceGateway;
    evidence: RunEvidence;
    identity: NonNullable<AgenticRagRequest['identity']>;
    modelKey?: string;
    indexContext?: ProjectEvidenceIndexContext;
    signal: AbortSignal;
  }) {
    const {
      runId,
      question,
      recentHistory,
      evidenceReview,
      gateway,
      evidence,
      identity,
      modelKey,
      indexContext,
      signal,
    } = input;
    signal.throwIfAborted();
    try {
      const result = await this.orchestrator.retrieve(
        gateway,
        {
          question,
          recentHistory: recentHistory.slice(-6),
          maxSubQueries: evidenceReview ? 4 : 3,
          perQueryLimit: 6,
          maxOpenedSources: evidenceReview ? 6 : 4,
          includeCounterQuery: evidenceReview,
          identity,
          ...(modelKey ? { modelKey } : {}),
          ...(indexContext
            ? {
                projectEvidenceIndex: {
                  context: indexContext,
                  validateCandidates: this.validateCandidates,
                  requestId: runIdentifier(runId, 'project:rag'),
                  idempotencyKeyPrefix: runIdentifier(
                    runId,
                    'project:rag:query',
                  ),
                },
              }
            : {}),
          signal,
        },
        evidence,
      );
      if (result.failedSearchCount) {
        this.logger.warn(
          {
            runId,
            code: 'project_rag_search_degraded',
            failedSearchCount: result.failedSearchCount,
          },
          'Some project searches failed',
        );
      }
      return result;
    } catch {
      signal.throwIfAborted();
      this.logger.warn(
        { runId, code: 'project_rag_retrieval_unavailable' },
        'Project RAG retrieval failed; continuing with available tools',
      );
      return undefined;
    }
  }
}
