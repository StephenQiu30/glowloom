import { runIdentifier } from '../../infrastructure/go-business/run-identity.types.js';
import { createHash } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { RunEvidence } from '../../infrastructure/go-business/project-evidence.client.js';
import { ProjectEvidenceIndexService } from './project-evidence-index.service.js';
import { QueryOptimizerService } from './query-optimizer.service.js';
import { RrfRerankerService } from './rrf-reranker.service.js';
import { SemanticRerankerService } from './semantic-reranker.service.js';
import type {
  AgenticRagEvidenceItem,
  AgenticRagRequest,
  AgenticRagResult,
  EvidenceCandidate,
  ProjectEvidenceGateway,
  ProjectEvidenceReadToolInput,
  ProjectEvidenceSearchToolInput,
  ProjectEvidenceToolResult,
} from './rag.types.js';

const DEFAULT_PER_QUERY_LIMIT = 6;
const DEFAULT_MAX_OPENED_SOURCES = 6;
const MAX_READ_POOL = 16;

const mcpEnvelopeSchema = z.object({
  isError: z.boolean().optional(),
  content: z
    .array(z.object({ type: z.literal('text'), text: z.string() }))
    .min(1),
});

const evidenceCandidateSchema = z.object({
  kind: z.string().min(1),
  id: z.string().uuid(),
  part: z.number().int().min(1).max(10000),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string(),
  excerpt: z.string(),
  draft: z.boolean().optional(),
  start: z.number().optional(),
  end: z.number().optional(),
});

const projectEvidenceToolResultSchema = z.object({
  status: z.enum(['ok', 'ambiguous', 'no_match', 'unavailable', 'changed']),
  retrieval_mode: z.string().optional(),
  semantic_eligible: z.boolean().optional(),
  next_after_part: z.number().int().optional(),
  script_index_pending: z.boolean().optional(),
  items: z.array(evidenceCandidateSchema).default([]),
});

function candidateKey(item: {
  kind: string;
  id: string;
  part: number;
  version: string;
}): string {
  return `${item.kind}:${item.id}:${item.part}:${item.version}`;
}

function parseToolEnvelope(raw: unknown): ProjectEvidenceToolResult {
  const env = mcpEnvelopeSchema.safeParse(raw);
  if (env.success) {
    if (env.data.isError) {
      return { status: 'unavailable', items: [] };
    }
    try {
      const parsed: unknown = JSON.parse(env.data.content[0]!.text);
      const wrapped = z
        .object({
          status: z.literal('completed'),
          result: projectEvidenceToolResultSchema,
        })
        .safeParse(parsed);
      if (wrapped.success) {
        return wrapped.data.result as ProjectEvidenceToolResult;
      }
      const direct = projectEvidenceToolResultSchema.safeParse(parsed);
      if (direct.success) {
        return direct.data as ProjectEvidenceToolResult;
      }
    } catch {
      return { status: 'unavailable', items: [] };
    }
  }
  const direct = projectEvidenceToolResultSchema.safeParse(raw);
  if (direct.success) {
    return direct.data as ProjectEvidenceToolResult;
  }
  return { status: 'unavailable', items: [] };
}

interface ExecutableMcpTool {
  execute(
    input: unknown,
    context?: { toolCallId?: string; abortSignal?: AbortSignal },
  ): Promise<unknown>;
}

function isExecutableTool(value: unknown): value is ExecutableMcpTool {
  return (
    typeof value === 'object' &&
    value !== null &&
    'execute' in value &&
    typeof (value as { execute?: unknown }).execute === 'function'
  );
}

/**
 * Adapts discovered Go MCP tools (`search_project_evidence` & `read_project_evidence`)
 * into a typed `ProjectEvidenceGateway` with zero direct DB/Milvus bypass.
 */
export function createMcpProjectEvidenceGateway(
  tools: Record<string, unknown>,
  callPrefix = 'rag',
): ProjectEvidenceGateway | undefined {
  const searchTool =
    tools.glowloom_search_project_evidence ?? tools.search_project_evidence;
  const readTool =
    tools.glowloom_read_project_evidence ?? tools.read_project_evidence;
  if (!isExecutableTool(searchTool) || !isExecutableTool(readTool)) {
    return undefined;
  }
  let seq = 0;
  return {
    async search(
      input: ProjectEvidenceSearchToolInput,
      signal?: AbortSignal,
    ): Promise<ProjectEvidenceToolResult> {
      seq += 1;
      const raw = await searchTool.execute(input, {
        toolCallId: `${callPrefix}-search-${seq}`,
        ...(signal ? { abortSignal: signal } : {}),
      });
      return parseToolEnvelope(raw);
    },
    async read(
      input: ProjectEvidenceReadToolInput,
      signal?: AbortSignal,
    ): Promise<ProjectEvidenceToolResult> {
      seq += 1;
      const raw = await readTool.execute(input, {
        toolCallId: `${callPrefix}-read-${seq}`,
        ...(signal ? { abortSignal: signal } : {}),
      });
      return parseToolEnvelope(raw);
    },
  };
}

/**
 * Agentic RAG Orchestrator (Design 50 §4.4 & Design 53 §4.5).
 *
 * Coordinates:
 * 1. Query optimization (coreference resolution, entity/locator extraction,
 *    optional LLM rewrite, and counter-evidence query planning);
 * 2. Parallel multi-query Go Control Plane authorized search + Agent Milvus
 *    vector search with real-time ACL candidate validation;
 * 3. Two-stage reranking: RRF deduplication/fusion over a wider candidate pool,
 *    parallel version-pinned read-back via Go, followed by second-stage
 *    semantic cross-reranking on authorized text;
 * 4. Ordered `RunEvidence` `[E1]` citation registration and explicit gap
 *    reporting ready for `ContextAssemblerService` L5.
 */
@Injectable()
export class AgenticRagOrchestratorService {
  private readonly optimizer: QueryOptimizerService;
  private readonly semanticReranker: SemanticRerankerService;

  constructor(
    private readonly reranker: RrfRerankerService,
    @Optional() private readonly projectIndex?: ProjectEvidenceIndexService,
    @Optional() queryOptimizer?: QueryOptimizerService,
    @Optional() semanticReranker?: SemanticRerankerService,
  ) {
    this.optimizer = queryOptimizer ?? new QueryOptimizerService();
    this.semanticReranker = semanticReranker ?? new SemanticRerankerService();
  }

  planQueries(request: AgenticRagRequest): string[] {
    return this.optimizer.planSync({
      question: request.question,
      ...(request.aliases ? { aliases: request.aliases } : {}),
      ...(request.recentHistory
        ? { recentHistory: request.recentHistory }
        : {}),
      ...(request.maxSubQueries !== undefined
        ? { maxSubQueries: request.maxSubQueries }
        : {}),
      ...(request.includeCounterQuery !== undefined
        ? { includeCounterQuery: request.includeCounterQuery }
        : {}),
    }).queries;
  }

  async retrieve(
    gateway: ProjectEvidenceGateway,
    request: AgenticRagRequest,
    evidenceTracker = new RunEvidence(),
  ): Promise<AgenticRagResult> {
    const queryPlan = await this.optimizer.optimize({
      question: request.question,
      ...(request.aliases ? { aliases: request.aliases } : {}),
      ...(request.recentHistory
        ? { recentHistory: request.recentHistory }
        : {}),
      ...(request.maxSubQueries !== undefined
        ? { maxSubQueries: request.maxSubQueries }
        : {}),
      ...(request.includeCounterQuery !== undefined
        ? { includeCounterQuery: request.includeCounterQuery }
        : {}),
      ...(request.identity ? { identity: request.identity } : {}),
      ...(request.modelKey ? { modelKey: request.modelKey } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    const plannedQueries = queryPlan.queries;
    const perQueryLimit = Math.max(
      1,
      Math.min(12, request.perQueryLimit ?? DEFAULT_PER_QUERY_LIMIT),
    );
    const maxOpened = Math.max(
      1,
      Math.min(16, request.maxOpenedSources ?? DEFAULT_MAX_OPENED_SOURCES),
    );
    const useSemanticRerank = request.rerankMode !== 'rrf_only';
    const rrfPoolLimit = useSemanticRerank
      ? Math.min(MAX_READ_POOL, Math.max(maxOpened * 2, maxOpened + 2))
      : maxOpened;

    const rankedLists: Array<{
      query: string;
      weight: number;
      items: EvidenceCandidate[];
    }> = [];
    const retrievalModes = new Set<string>();
    const ambiguousCandidates: EvidenceCandidate[] = [];
    const searchedQueries: string[] = [];
    let scriptIndexPending = false;
    let semanticUnavailable = false;
    const projectIndex =
      !request.episodeId && !request.shotId
        ? request.projectEvidenceIndex
        : undefined;

    // 1. Exact shot-decision lookup + 2. Parallel multi-query Go MCP + Milvus search.
    const shotTask = request.shotId
      ? gateway
          .search({ shot_id: request.shotId }, request.signal)
          .then((shotResult) => ({ shotId: request.shotId!, shotResult }))
      : Promise.resolve(undefined);

    const subQueryTasks = plannedQueries.map(async (query, idx) => {
      const searchInput: ProjectEvidenceSearchToolInput = {
        query,
        limit: perQueryLimit,
        ...(request.episodeId ? { episode_id: request.episodeId } : {}),
        ...(request.kinds?.length ? { kinds: request.kinds } : {}),
      };
      const result = await gateway.search(searchInput, request.signal);
      let vectorUnavailable = false;
      let vectorCandidates: EvidenceCandidate[] = [];

      if (
        projectIndex &&
        result.semantic_eligible === true &&
        (result.status === 'ok' || result.status === 'no_match')
      ) {
        if (!this.projectIndex) {
          vectorUnavailable = true;
        } else {
          const vectorResult = await this.projectIndex
            .search({
              context: projectIndex.context,
              requestId: runIdentifier(projectIndex.requestId, `query:${idx}`),
              idempotencyKey: `project-rag/query/${createHash('sha256')
                .update(
                  JSON.stringify([
                    projectIndex.idempotencyKeyPrefix,
                    idx,
                    query,
                  ]),
                )
                .digest('hex')}`,
              query,
              limit: perQueryLimit,
              ...(request.signal ? { signal: request.signal } : {}),
            })
            .catch(() => {
              request.signal?.throwIfAborted();
              vectorUnavailable = true;
              return undefined;
            });

          if (vectorResult) {
            if (vectorResult.settlementStatus !== 'settled') {
              vectorUnavailable = true;
            } else if (vectorResult.hits.length > 0) {
              try {
                const vectorIds = [
                  ...new Set(vectorResult.hits.map((hit) => hit.vectorId)),
                ];
                const candidates = await projectIndex.validateCandidates({
                  context: projectIndex.context,
                  vectorIds,
                  kinds: request.kinds ?? [],
                });
                const requestedIds = new Set(vectorIds);
                const accepted = candidates.filter(({ vectorId }) =>
                  requestedIds.delete(vectorId),
                );
                vectorCandidates = accepted.map((candidate) => ({
                  ...candidate,
                  title: '',
                  excerpt: '',
                  retrievalMode: 'vector',
                }));
              } catch {
                request.signal?.throwIfAborted();
                vectorUnavailable = true;
              }
            }
          }
        }
      }

      return {
        idx,
        query,
        result,
        vectorCandidates,
        vectorUnavailable,
      };
    });

    const [shotOutcome, subQueryOutcomes] = await Promise.all([
      shotTask,
      Promise.all(subQueryTasks),
    ]);

    if (shotOutcome) {
      const { shotId, shotResult } = shotOutcome;
      this.recordSearchObservation(evidenceTracker, shotResult);
      searchedQueries.push(`shot:${shotId}`);
      if (shotResult.retrieval_mode) {
        retrievalModes.add(shotResult.retrieval_mode);
      }
      if (shotResult.script_index_pending) {
        scriptIndexPending = true;
      }
      if (shotResult.items.length > 0) {
        rankedLists.push({
          query: `shot:${shotId}`,
          weight: 1.5,
          items: shotResult.items.map((item) => ({ ...item, exact: true })),
        });
      }
    }

    for (const outcome of subQueryOutcomes) {
      const { idx, query, result, vectorCandidates, vectorUnavailable } =
        outcome;
      this.recordSearchObservation(evidenceTracker, result);
      searchedQueries.push(query);

      if (result.retrieval_mode) {
        retrievalModes.add(result.retrieval_mode);
      }
      if (result.script_index_pending) {
        scriptIndexPending = true;
      }
      if (vectorUnavailable) {
        semanticUnavailable = true;
      }
      if (result.status === 'ambiguous') {
        ambiguousCandidates.push(...result.items);
      }
      if (result.items.length > 0) {
        rankedLists.push({
          query,
          weight: idx === 0 ? 1.25 : 1,
          items: result.items,
        });
      }
      if (vectorCandidates.length > 0) {
        retrievalModes.add('vector');
        rankedLists.push({
          query,
          weight: idx === 0 ? 1.25 : 1,
          items: vectorCandidates,
        });
      }
    }

    // 3. Stage 1 Rerank: RRF deduplication & fusion across sub-queries.
    const fused = this.reranker.fuse(rankedLists, { limit: rrfPoolLimit });

    // 4. Parallel version-pinned authoritative read-back via Go Control Plane.
    const readOutcomes = await Promise.all(
      fused.map(async (candidate) => {
        const readResult = await gateway.read(
          {
            kind: candidate.kind,
            id: candidate.id,
            part: candidate.part,
            version: candidate.version,
            ...(candidate.vectorId ? { vector_id: candidate.vectorId } : {}),
          },
          request.signal,
        );
        if (readResult.status !== 'ok' || readResult.items.length !== 1) {
          return { ok: false as const };
        }
        const verified = readResult.items[0]!;
        if (
          verified.kind !== candidate.kind ||
          verified.id !== candidate.id ||
          verified.part !== candidate.part ||
          verified.version !== candidate.version
        ) {
          return { ok: false as const };
        }
        return {
          ok: true as const,
          key: candidateKey(verified),
          candidate,
          verified,
          readResult,
        };
      }),
    );

    let staleOrUnavailableCount = 0;
    const verifiedPool: Array<{
      key: string;
      candidate: (typeof fused)[number];
      verified: EvidenceCandidate;
      readResult: ProjectEvidenceToolResult;
    }> = [];
    for (const outcome of readOutcomes) {
      if (!outcome.ok) {
        staleOrUnavailableCount += 1;
        continue;
      }
      verifiedPool.push(outcome);
    }

    // 4b. Self-RAG / CRAG second-pass refinement when Pass 1 yielded zero
    // verified evidence and relaxed entity/locator fallback queries are available.
    if (
      verifiedPool.length === 0 &&
      request.enableSelfRagRefinement !== false
    ) {
      const alreadySearched = new Set(
        searchedQueries.map((q) => q.toLowerCase()),
      );
      const fallbackQueries = [
        ...queryPlan.entityHints,
        ...queryPlan.locatorHints,
        ...(request.aliases ?? []),
      ]
        .map((q) => q.trim())
        .filter((q) => q.length >= 2 && !alreadySearched.has(q.toLowerCase()))
        .slice(0, 2);

      if (fallbackQueries.length > 0) {
        const refinedLists: Array<{
          query: string;
          weight: number;
          items: EvidenceCandidate[];
        }> = [];
        for (const fallbackQuery of fallbackQueries) {
          searchedQueries.push(fallbackQuery);
          const refinedRes = await gateway
            .search(
              {
                query: fallbackQuery,
                ...(request.episodeId ? { episode_id: request.episodeId } : {}),
                ...(request.kinds ? { kinds: request.kinds } : {}),
                limit: perQueryLimit,
              },
              request.signal,
            )
            .catch((): ProjectEvidenceToolResult => ({
              status: 'unavailable',
              items: [],
            }));
          this.recordSearchObservation(evidenceTracker, refinedRes);
          if (refinedRes.retrieval_mode) {
            retrievalModes.add(refinedRes.retrieval_mode);
          }
          if (refinedRes.items.length > 0) {
            refinedLists.push({
              query: fallbackQuery,
              weight: 0.9,
              items: refinedRes.items,
            });
          }
        }
        if (refinedLists.length > 0) {
          const refinedFused = this.reranker.fuse(refinedLists, {
            limit: rrfPoolLimit,
          });
          const refinedReads = await Promise.all(
            refinedFused.map(async (candidate) => {
              const readResult = await gateway.read(
                {
                  kind: candidate.kind,
                  id: candidate.id,
                  part: candidate.part,
                  version: candidate.version,
                },
                request.signal,
              );
              if (readResult.status !== 'ok' || readResult.items.length !== 1) {
                return { ok: false as const };
              }
              const verified = readResult.items[0]!;
              if (
                verified.kind !== candidate.kind ||
                verified.id !== candidate.id ||
                verified.part !== candidate.part ||
                verified.version !== candidate.version
              ) {
                return { ok: false as const };
              }
              return {
                ok: true as const,
                key: candidateKey(verified),
                candidate,
                verified,
                readResult,
              };
            }),
          );
          for (const outcome of refinedReads) {
            if (outcome.ok) {
              verifiedPool.push(outcome);
            } else {
              staleOrUnavailableCount += 1;
            }
          }
        }
      }
    }

    // 5. Stage 2 Rerank: Semantic cross-reranking on verified text, then assign [E1] citations in final rank order.
    let selectedEntries: Array<{
      entry: (typeof verifiedPool)[number];
      semanticScore?: number;
      rerankMode: 'provider' | 'local_cross' | 'rrf';
    }>;

    if (useSemanticRerank && verifiedPool.length > 0) {
      const reranked = await this.semanticReranker.rerank({
        query: queryPlan.primaryQuery,
        documents: verifiedPool.map(({ key, candidate, verified }) => ({
          key,
          title: verified.title,
          excerpt: verified.excerpt,
          rrfScore: candidate.rrfScore,
          ...(candidate.exact ? { exact: true } : {}),
          matchedQueries: candidate.matchedQueries,
        })),
        entityHints: queryPlan.entityHints,
        locatorHints: queryPlan.locatorHints,
        ...(request.includeCounterQuery !== undefined
          ? { includeCounterQuery: request.includeCounterQuery }
          : {}),
        topK: maxOpened,
        ...(request.identity ? { identity: request.identity } : {}),
        ...(request.modelKey ? { modelKey: request.modelKey } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const byKey = new Map(verifiedPool.map((item) => [item.key, item]));
      selectedEntries = reranked
        .map((scored) => {
          const entry = byKey.get(scored.key);
          if (!entry) return undefined;
          return {
            entry,
            semanticScore: scored.semanticScore,
            rerankMode: scored.mode,
          };
        })
        .filter(
          (
            item,
          ): item is {
            entry: (typeof verifiedPool)[number];
            semanticScore: number;
            rerankMode: 'provider' | 'local_cross';
          } => item !== undefined,
        );
    } else {
      selectedEntries = verifiedPool.slice(0, maxOpened).map((entry) => ({
        entry,
        rerankMode: 'rrf' as const,
      }));
    }

    const evidence: AgenticRagEvidenceItem[] = [];
    for (const { entry, semanticScore, rerankMode } of selectedEntries) {
      const { verified, candidate, readResult } = entry;
      const observed = evidenceTracker.observe('read_project_evidence', {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'completed',
              result: readResult,
            }),
          },
        ],
      }) as { citation?: string };

      const citation =
        observed?.citation ??
        evidenceTracker.sources.find(
          (src) =>
            src.kind === verified.kind &&
            src.id === verified.id &&
            src.part === verified.part &&
            src.version === verified.version,
        )?.key;

      if (!citation) {
        staleOrUnavailableCount += 1;
        continue;
      }

      evidence.push({
        citation,
        kind: verified.kind,
        id: verified.id,
        part: verified.part,
        title: verified.title,
        version: verified.version,
        excerpt: verified.excerpt,
        rrfScore: candidate.rrfScore,
        ...(semanticScore !== undefined ? { semanticScore } : {}),
        rerankMode,
      });
    }

    // 6. Explicit gap reporting for transparent "证据不足" disclosure.
    const gaps: string[] = [];
    if (scriptIndexPending) {
      gaps.push('剧本索引仍在更新中，当前结果可能未覆盖最新分集正文。');
    }
    if (semanticUnavailable) {
      gaps.push('项目语义检索暂不可用，已保留 Go 授权词法结果。');
    }
    if (ambiguousCandidates.length > 0) {
      gaps.push(
        `检索到 ${ambiguousCandidates.length} 条同名或歧义候选，需按来源类型与版本进一步确认。`,
      );
    }
    if (staleOrUnavailableCount > 0) {
      gaps.push(
        `有 ${staleOrUnavailableCount} 条候选在回源核验时已换版、撤回或失权，已自动过滤。`,
      );
    }
    if (evidence.length === 0) {
      gaps.push('在当前已授权项目资料范围内未找到可验证的匹配原文证据。');
    }

    return {
      evidence,
      searchedQueries,
      retrievalModes: [...retrievalModes],
      ambiguousCandidates,
      staleOrUnavailableCount,
      scriptIndexPending,
      gaps,
      queryPlan,
    };
  }

  private recordSearchObservation(
    tracker: RunEvidence,
    result: ProjectEvidenceToolResult,
  ): void {
    tracker.observe('search_project_evidence', {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result,
          }),
        },
      ],
    });
  }
}
