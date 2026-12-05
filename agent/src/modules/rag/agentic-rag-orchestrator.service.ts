import { createHash } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { RunEvidence } from '../../infrastructure/go-business/project-evidence.client.js';
import { ProjectEvidenceIndexService } from './project-evidence-index.service.js';
import { RrfRerankerService } from './rrf-reranker.service.js';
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

const MAX_GO_QUERY_RUNES = 156;
const DEFAULT_MAX_SUB_QUERIES = 4;
const DEFAULT_PER_QUERY_LIMIT = 6;
const DEFAULT_MAX_OPENED_SOURCES = 6;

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
  next_after_part: z.number().int().optional(),
  script_index_pending: z.boolean().optional(),
  items: z.array(evidenceCandidateSchema).default([]),
});

function truncateRunes(value: string, maxRunes: number): string {
  const chars = [...value.trim().replace(/\s+/g, ' ')];
  return chars.length <= maxRunes
    ? chars.join('')
    : chars.slice(0, maxRunes).join('');
}

function extractEntityHints(question: string): string[] {
  const hints: string[] = [];
  // Quoted terms: 「...」 『...』 "..." '...'
  const quoteRe = /[「『"']([^「」『』"']{2,24})[」』"']/g;
  let match: RegExpExecArray | null;
  while ((match = quoteRe.exec(question)) !== null) {
    const token = match[1]?.trim();
    if (token) hints.push(token);
  }
  // Episode / scene locators: 第4集, 第7镜, 第3场
  const locatorRe = /第[一二三四五六七八九十百千0-9]+[集场镜幕]/g;
  while ((match = locatorRe.exec(question)) !== null) {
    hints.push(match[0]);
  }
  return [...new Set(hints)];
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

/** Keeps direct Pi search calls lexical after Agent vector retrieval takes ownership. */
export function forceLexicalProjectEvidenceSearch(
  tools: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...tools };
  for (const name of [
    'glowloom_search_project_evidence',
    'search_project_evidence',
  ]) {
    const raw = result[name];
    if (!isExecutableTool(raw)) continue;
    result[name] = {
      ...raw,
      execute(
        input: unknown,
        context?: { toolCallId?: string; abortSignal?: AbortSignal },
      ) {
        const args = z.record(z.string(), z.unknown()).parse(input);
        return raw.execute({ ...args, lexical_only: true }, context);
      },
    };
  }
  return result;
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
 * Coordinates multi-query planning (supporting + counter-evidence queries),
 * Go Control Plane authorized search via MCP, RRF deduplication & reranking,
 * version-pinned read-back, `RunEvidence` `[E1]` citation registration, and
 * explicit coverage/gap reporting ready for `ContextAssemblerService` L5.
 */
@Injectable()
export class AgenticRagOrchestratorService {
  constructor(
    private readonly reranker: RrfRerankerService,
    @Optional() private readonly projectIndex?: ProjectEvidenceIndexService,
  ) {}

  planQueries(request: AgenticRagRequest): string[] {
    const maxQueries = Math.max(
      1,
      Math.min(8, request.maxSubQueries ?? DEFAULT_MAX_SUB_QUERIES),
    );
    const queries: string[] = [];
    const seen = new Set<string>();

    const push = (raw: string) => {
      const normalized = truncateRunes(raw, MAX_GO_QUERY_RUNES);
      if (!normalized || seen.has(normalized) || queries.length >= maxQueries) {
        return;
      }
      seen.add(normalized);
      queries.push(normalized);
    };

    push(request.question);

    for (const alias of request.aliases ?? []) {
      push(alias);
    }

    const hints = extractEntityHints(request.question);
    for (const hint of hints) {
      push(hint);
    }

    if (request.includeCounterQuery && queries.length < maxQueries) {
      const primaryHint = request.aliases?.[0] ?? hints[0];
      if (primaryHint) {
        push(`${primaryHint} 未 还没 隐藏 揭示`);
      }
    }

    return queries;
  }

  async retrieve(
    gateway: ProjectEvidenceGateway,
    request: AgenticRagRequest,
    evidenceTracker = new RunEvidence(),
  ): Promise<AgenticRagResult> {
    const plannedQueries = this.planQueries(request);
    const perQueryLimit = Math.max(
      1,
      Math.min(12, request.perQueryLimit ?? DEFAULT_PER_QUERY_LIMIT),
    );
    const maxOpened = Math.max(
      1,
      Math.min(16, request.maxOpenedSources ?? DEFAULT_MAX_OPENED_SOURCES),
    );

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

    // 1. Exact shot-decision lookup when a shotId is explicitly targeted.
    if (request.shotId) {
      const shotResult = await gateway.search(
        { shot_id: request.shotId },
        request.signal,
      );
      this.recordSearchObservation(evidenceTracker, shotResult);
      searchedQueries.push(`shot:${request.shotId}`);
      if (shotResult.retrieval_mode) {
        retrievalModes.add(shotResult.retrieval_mode);
      }
      if (shotResult.script_index_pending) {
        scriptIndexPending = true;
      }
      if (shotResult.items.length > 0) {
        rankedLists.push({
          query: `shot:${request.shotId}`,
          weight: 1.5,
          items: shotResult.items.map((item) => ({ ...item, exact: true })),
        });
      }
    }

    // 2. Multi-query authorized Go MCP search.
    for (let idx = 0; idx < plannedQueries.length; idx += 1) {
      const query = plannedQueries[idx]!;
      const searchInput: ProjectEvidenceSearchToolInput = {
        query,
        limit: perQueryLimit,
        ...(request.episodeId ? { episode_id: request.episodeId } : {}),
        ...(request.kinds?.length ? { kinds: request.kinds } : {}),
        ...(request.projectEvidenceIndex ? { lexical_only: true } : {}),
      };
      const vectorSearch =
        projectIndex && this.projectIndex
          ? this.projectIndex
              .search({
                context: projectIndex.context,
                requestId: `${projectIndex.requestId}/query/${idx}`,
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
                semanticUnavailable = true;
                return undefined;
              })
          : Promise.resolve(undefined);
      if (projectIndex && !this.projectIndex) {
        semanticUnavailable = true;
      }
      const [result, vectorResult] = await Promise.all([
        gateway.search(searchInput, request.signal),
        vectorSearch,
      ]);
      this.recordSearchObservation(evidenceTracker, result);
      searchedQueries.push(query);

      if (result.retrieval_mode) {
        retrievalModes.add(result.retrieval_mode);
      }
      if (result.script_index_pending) {
        scriptIndexPending = true;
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
      if (vectorResult) {
        if (vectorResult.settlementStatus !== 'settled') {
          semanticUnavailable = true;
        } else if (
          projectIndex &&
          vectorResult.hits.length > 0 &&
          result.status !== 'unavailable'
        ) {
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
            retrievalModes.add('vector');
            rankedLists.push({
              query,
              weight: idx === 0 ? 1.25 : 1,
              items: accepted.map((candidate) => ({
                ...candidate,
                title: '',
                excerpt: '',
                retrievalMode: 'vector',
              })),
            });
          } catch {
            request.signal?.throwIfAborted();
            semanticUnavailable = true;
          }
        }
      }
    }

    // 3. RRF deduplication and fusion across sub-queries.
    const fused = this.reranker.fuse(rankedLists, { limit: maxOpened });

    // 4. Version-pinned authoritative read-back & [E1] citation assignment.
    const evidence: AgenticRagEvidenceItem[] = [];
    let staleOrUnavailableCount = 0;

    for (const candidate of fused) {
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
        staleOrUnavailableCount += 1;
        continue;
      }
      const verified = readResult.items[0]!;
      if (
        verified.kind !== candidate.kind ||
        verified.id !== candidate.id ||
        verified.part !== candidate.part ||
        verified.version !== candidate.version
      ) {
        staleOrUnavailableCount += 1;
        continue;
      }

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
      });
    }

    // 5. Explicit gap reporting for transparent "证据不足" disclosure.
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
