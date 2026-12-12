import { describe, expect, it, jest } from '@jest/globals';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { RunEvidence } from '../src/modules/rag/run-evidence.store.js';
import { HttpClientService } from '../src/infrastructure/http/http-client.service.js';
import { AgentMilvusClientService } from '../src/infrastructure/milvus/milvus-client.service.js';
import { ContextAssemblerService } from '../src/modules/context/context-assembler.service.js';
import { TokenBudgetService } from '../src/modules/context/token-budget.service.js';
import {
  AgenticRagOrchestratorService,
  createMcpProjectEvidenceGateway,
} from '../src/modules/rag/agentic-rag-orchestrator.service.js';
import {
  KNOWLEDGE_PARSER_VERSION,
  KnowledgeIngestActivityService,
  type KnowledgeCommitBridge,
  type KnowledgeCommitPayload,
} from '../src/modules/rag/knowledge-ingest-activity.service.js';
import { PrivateVectorIndexService } from '../src/modules/rag/private-vector-index.service.js';
import { ProjectEvidenceIndexService } from '../src/modules/rag/project-evidence-index.service.js';
import { QueryOptimizerService } from '../src/modules/rag/query-optimizer.service.js';
import { RagEvaluatorService } from '../src/modules/rag/rag-evaluator.service.js';
import type {
  EvidenceCandidate,
  ProjectEvidenceGateway,
  RagEmbeddingProvider,
  RagQueryRewriteProvider,
  RagSemanticRerankProvider,
} from '../src/modules/rag/rag.types.js';
import { RrfRerankerService } from '../src/modules/rag/rrf-reranker.service.js';
import { ScriptChunkerService } from '../src/modules/rag/script-chunker.service.js';
import { SemanticRerankerService } from '../src/modules/rag/semantic-reranker.service.js';
import { ReasoningSanitizerService } from '../src/modules/reasoning/reasoning-sanitizer.service.js';

const VER_A = 'a'.repeat(64);
const VER_B = 'b'.repeat(64);
const VER_C = 'c'.repeat(64);
const ID_1 = '00000000-0000-4000-8000-000000000001';
const ID_2 = '00000000-0000-4000-8000-000000000002';
const ID_3 = '00000000-0000-4000-8000-000000000003';

async function startMockMilvus(
  handler: (
    path: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ) => void,
): Promise<{ origin: string; close(): Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
        string,
        unknown
      >;
      handler(req.url ?? '', body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Agent RAG Service (Design 50 & Design 53)', () => {
  describe('ScriptChunkerService', () => {
    it('chunks by scene boundary with exact character offsets, speakers, and negation polarity', () => {
      const script = [
        '第3场 内景 古宅书房 夜',
        '△林晚将银戒藏进袖口，遮住内圈刻字。',
        '林晚（内心）：我还没把戒指给阿兄，绝不能提前暴露。',
        '沈砚（画外音）：有人来了吗？',
        '',
        '第6场 外景 长桥 日',
        '林晚：这枚戒指内圈刻着旧族徽，今天才第一次让你看见。',
      ].join('\n');

      const chunker = new ScriptChunkerService();
      const result = chunker.chunk(script, { strategy: 'scene_boundary' });

      expect(result.chunks).toHaveLength(2);
      expect(result.chunks[0]!.sceneNumber).toBe('3');
      expect(result.chunks[0]!.hasNegation).toBe(true);
      expect(result.chunks[0]!.speakers).toEqual(['林晚', '沈砚']);
      expect(
        script.slice(
          result.chunks[0]!.startOffset,
          result.chunks[0]!.endOffset,
        ),
      ).toBe(result.chunks[0]!.text);

      const innerLine = result.chunks[0]!.lines.find(
        (l) => l.kind === 'inner_monologue',
      );
      expect(innerLine?.speaker).toBe('林晚');
      expect(innerLine?.polarity).toBe('negative');

      const voLine = result.chunks[0]!.lines.find(
        (l) => l.kind === 'voiceover',
      );
      expect(voLine?.speaker).toBe('沈砚');
      expect(voLine?.polarity).toBe('uncertain');

      expect(result.chunks[1]!.sceneNumber).toBe('6');
      expect(result.facts.some((f) => f.polarity === 'negative')).toBe(true);
      expect(result.childChunks.length).toBeGreaterThanOrEqual(2);
      expect(result.childChunks[0]!.parentChunkIndex).toBe(1);
      expect(result.childChunks[0]!.contextualPrefix).toContain('第3场');
      expect(result.childChunks[0]!.contextualPrefix).toContain('林晚');
      expect(result.entities).toEqual(
        expect.arrayContaining(['林晚', '沈砚', '银戒', '戒指', '刻字']),
      );
    });

    it('supports markdown_section strategy for supplemental project_text documents', () => {
      const markdown = [
        '# 道具设定',
        '「银戒」内圈刻有旧族徽，第6集才首次揭示。',
        '',
        '## 角色关系',
        '林晚与阿兄在第3集尚未完成交接。',
      ].join('\n');

      const chunker = new ScriptChunkerService();
      const result = chunker.chunk(markdown, { strategy: 'markdown_section' });

      expect(result.chunks).toHaveLength(2);
      expect(result.chunks[0]!.sceneHeading).toBe('# 道具设定');
      expect(result.chunks[1]!.sceneHeading).toBe('## 角色关系');
      expect(result.childChunks[0]!.contextualText).toContain('# 道具设定');
      expect(result.entities).toEqual(expect.arrayContaining(['银戒', '族徽']));
    });
  });

  describe('QueryOptimizerService', () => {
    it('resolves deictic references from recent history and reserves a slot for counter-evidence queries', async () => {
      const optimizer = new QueryOptimizerService();
      const plan = await optimizer.optimize({
        question: '请帮我核查一下他有没有提前把它交出去？',
        recentHistory: [
          { role: 'user', content: '我们刚才在看第4集的「银戒」设定。' },
          { role: 'assistant', content: '第4集林晚一直把银戒藏在袖口里。' },
        ],
        maxSubQueries: 3,
        includeCounterQuery: true,
      });

      expect(plan.resolvedFromHistory).toBe(true);
      expect(plan.primaryQuery).toContain('银戒');
      expect(plan.hasCounterQuery).toBe(true);
      expect(plan.queries.some((q) => q.includes('隐藏 揭示'))).toBe(true);
    });

    it('uses an injected rewrite provider and falls back cleanly on error', async () => {
      const okProvider: RagQueryRewriteProvider = {
        rewrite: jest.fn<RagQueryRewriteProvider['rewrite']>(async () => [
          '林晚 银戒 刻字 首次揭示',
        ]),
      };
      const okOptimizer = new QueryOptimizerService(okProvider);
      const llmPlan = await okOptimizer.optimize({
        question: '戒指刻字什么时候曝光？',
        maxSubQueries: 3,
      });
      expect(llmPlan.strategy).toBe('llm_rewrite');
      expect(llmPlan.queries).toContain('林晚 银戒 刻字 首次揭示');

      const failingProvider: RagQueryRewriteProvider = {
        rewrite: jest.fn<RagQueryRewriteProvider['rewrite']>(async () => {
          throw new Error('upstream timeout');
        }),
      };
      const fallbackOptimizer = new QueryOptimizerService(failingProvider);
      const fallbackPlan = await fallbackOptimizer.optimize({
        question: '戒指刻字什么时候曝光？',
        maxSubQueries: 2,
      });
      expect(fallbackPlan.strategy).toBe('rule_optimized');
      expect(fallbackPlan.queries[0]).toBe('戒指刻字什么时候曝光？');
    });
  });

  describe('RrfRerankerService', () => {
    it('fuses multi-query hits, deduplicates by versioned identity, and boosts exact matches', () => {
      const reranker = new RrfRerankerService();
      const itemA: EvidenceCandidate = {
        kind: 'scene',
        id: ID_1,
        part: 1,
        version: VER_A,
        title: '第3场 书房',
        excerpt: '林晚藏起戒指',
      };
      const itemB: EvidenceCandidate = {
        kind: 'scene',
        id: ID_2,
        part: 1,
        version: VER_B,
        title: '第6场 长桥',
        excerpt: '戒指刻字首次揭示',
        exact: true,
      };

      const fused = reranker.fuse([
        { query: '戒指刻字', items: [itemA, itemB] },
        { query: '林晚 隐藏 戒指', items: [itemB, itemA] },
      ]);

      expect(fused).toHaveLength(2);
      expect(fused[0]!.id).toBe(ID_2); // exact boost breaks tie
      expect(fused[0]!.matchedQueries).toEqual(['戒指刻字', '林晚 隐藏 戒指']);
    });

    it('preserves vectorId and merges non-empty title/excerpt across vector and lexical hits', () => {
      const reranker = new RrfRerankerService();
      const vectorHit: EvidenceCandidate = {
        kind: 'character',
        id: ID_1,
        part: 1,
        version: VER_A,
        title: '',
        excerpt: '',
        vectorId: '00000000-0000-4000-8000-000000000999',
        retrievalMode: 'vector',
      };
      const lexicalHit: EvidenceCandidate = {
        kind: 'character',
        id: ID_1,
        part: 1,
        version: VER_A,
        title: '林晚',
        excerpt: '林晚是主角，随身佩戴银戒。',
        retrievalMode: 'lexical',
      };

      const fused = reranker.fuse([
        { query: '林晚 银戒', items: [vectorHit] },
        { query: '林晚 银戒', items: [lexicalHit] },
      ]);

      expect(fused).toHaveLength(1);
      expect(fused[0]!.vectorId).toBe('00000000-0000-4000-8000-000000000999');
      expect(fused[0]!.title).toBe('林晚');
      expect(fused[0]!.excerpt).toBe('林晚是主角，随身佩戴银戒。');
      expect(fused[0]!.retrievalMode).toBe('hybrid');
    });
  });

  describe('SemanticRerankerService', () => {
    it('promotes counter-evidence and high semantic overlap documents over generic RRF ties', async () => {
      const reranker = new SemanticRerankerService();
      const ranked = await reranker.rerank({
        query: '第4集 林晚 银戒刻字 是否提前泄露',
        entityHints: ['林晚', '银戒', '刻字'],
        locatorHints: ['第4集'],
        includeCounterQuery: true,
        documents: [
          {
            key: 'generic',
            title: '第4集 街道背景',
            excerpt: '街市上人来人往，天色渐暗。',
            rrfScore: 0.02,
          },
          {
            key: 'counter',
            title: '第4集 书房',
            excerpt: '林晚把银戒藏进袖口，未展示内圈刻字，尚未向任何人揭示。',
            rrfScore: 0.018,
          },
        ],
      });

      expect(ranked[0]!.key).toBe('counter');
      expect(ranked[0]!.mode).toBe('local_cross');
    });

    it('supports an external semantic rerank provider with automatic fallback', async () => {
      const provider: RagSemanticRerankProvider = {
        rerank: jest.fn<RagSemanticRerankProvider['rerank']>(async () => [
          { key: 'doc-b', score: 0.98 },
          { key: 'doc-a', score: 0.12 },
        ]),
      };
      const reranker = new SemanticRerankerService(provider);
      const ranked = await reranker.rerank({
        query: '谁拿走了钥匙',
        documents: [
          { key: 'doc-a', title: 'A', excerpt: '无关文本', rrfScore: 0.05 },
          {
            key: 'doc-b',
            title: 'B',
            excerpt: '阿宁把钥匙放回包里',
            rrfScore: 0.02,
          },
        ],
      });

      expect(ranked[0]!.key).toBe('doc-b');
      expect(ranked[0]!.mode).toBe('provider');
    });
  });

  describe('AgenticRagOrchestratorService', () => {
    it('retains verified siblings when a search and a read fail independently', async () => {
      const rag = new AgenticRagOrchestratorService(new RrfRerankerService());
      const good = {
        kind: 'character',
        id: ID_1,
        version: VER_A,
        part: 1,
        title: '林舟',
        excerpt: '纸船',
      };
      const gateway: ProjectEvidenceGateway = {
        async search(input) {
          if (input.shot_id) throw new Error('unavailable');
          return {
            status: 'ok',
            items: [good, { ...good, id: ID_2, title: '未核验' }],
          };
        },
        async read(input) {
          if (input.id === ID_2) throw new Error('unavailable');
          return { status: 'ok', items: [good] };
        },
      };
      const tracker = new RunEvidence();
      const result = await rag.retrieve(
        gateway,
        { question: '纸船', shotId: ID_2 },
        tracker,
      );
      expect(result.evidence.map((e) => e.citation)).toEqual(['E1']);
      expect(tracker.sources.map((s) => s.id)).toEqual([ID_1]);
      expect(result.staleOrUnavailableCount).toBe(1);
      expect(result.failedSearchCount).toBeGreaterThan(0);
      expect(result.gaps.join('')).toContain('检索请求未完成');
    });

    it('does not turn a failed search into proof of absence or a review receipt', async () => {
      const rag = new AgenticRagOrchestratorService(new RrfRerankerService());
      const tracker = new RunEvidence();
      const result = await rag.retrieve(
        {
          search: async () => ({ status: 'unavailable', items: [] }),
          read: async () => {
            throw new Error('unexpected');
          },
        },
        { question: '纸船' },
        tracker,
      );
      expect(result.gaps.join('')).not.toContain('未找到');
      expect(() => tracker.review('{}')).toThrow('尚未取得项目检索回执');
    });

    it('propagates cancellation during retrieval', async () => {
      const controller = new AbortController();
      const rag = new AgenticRagOrchestratorService(new RrfRerankerService());
      await expect(
        rag.retrieve(
          {
            search: async () => {
              controller.abort(new Error('cancelled'));
              return { status: 'no_match', items: [] };
            },
            read: async () => {
              throw new Error('unexpected');
            },
          },
          { question: '纸船', signal: controller.signal },
        ),
      ).rejects.toThrow('cancelled');
    });

    it('plans supporting + counter queries, fuses via RRF, reads pinned versions into [E1], filters stale reads, and feeds ContextAssembler L5', async () => {
      const orchestrator = new AgenticRagOrchestratorService(
        new RrfRerankerService(),
      );
      const validItem: EvidenceCandidate = {
        kind: 'episode_passage',
        id: ID_1,
        part: 2,
        version: VER_A,
        title: '第3集 书房遮挡',
        excerpt: '林晚将戒指藏入袖口，未展示刻字。',
      };
      const revokedItem: EvidenceCandidate = {
        kind: 'episode_passage',
        id: ID_2,
        part: 1,
        version: VER_B,
        title: '第4集 已撤回草案',
        excerpt: '不应进入上下文',
      };

      const gateway: ProjectEvidenceGateway = {
        search: jest.fn<ProjectEvidenceGateway['search']>(async () => ({
          status: 'ok' as const,
          retrieval_mode: 'hybrid',
          items: [validItem, revokedItem],
        })),
        read: jest.fn<ProjectEvidenceGateway['read']>(async (ref) => {
          if (ref.id === ID_1 && ref.version === VER_A) {
            return { status: 'ok' as const, items: [validItem] };
          }
          return { status: 'unavailable' as const, items: [] };
        }),
      };

      const tracker = new RunEvidence();
      const ragResult = await orchestrator.retrieve(
        gateway,
        {
          question: '核查第4集是否提前泄露「戒指刻字」？',
          aliases: ['银戒'],
          includeCounterQuery: true,
        },
        tracker,
      );

      expect(ragResult.searchedQueries.length).toBeGreaterThanOrEqual(3);
      expect(ragResult.retrievalModes).toEqual(['hybrid']);
      expect(ragResult.evidence).toHaveLength(1);
      expect(ragResult.evidence[0]!.citation).toBe('E1');
      expect(ragResult.staleOrUnavailableCount).toBe(1);
      expect(ragResult.gaps.some((g) => g.includes('已换版、撤回或失权'))).toBe(
        true,
      );

      // Verify direct integration with RunEvidence review gate & ContextAssembler L5.
      const reviewed = tracker.review(
        JSON.stringify({
          findings: [
            {
              judgment: 'supported',
              statement: '第3集林晚已明确遮挡戒指刻字。',
              citations: ['E1'],
            },
          ],
        }),
      );
      expect(reviewed).toContain('[E1]');

      const assembler = new ContextAssemblerService(
        new TokenBudgetService(),
        new ReasoningSanitizerService(),
      );
      const assembled = assembler.assemble({
        runId: ID_3,
        modelKey: 'gpt-4o',
        budget: {
          contextWindow: 8000,
          reservedOutputTokens: 1000,
          reasoningBudgetTokens: 0,
        },
        systemInstructions: '你是连戏审稿专家。',
        currentGoal: '核查戒指刻字是否提前泄露',
        evidence: ragResult.evidence,
      });
      expect(assembled.manifest.includedEvidenceCitations).toEqual(['E1']);
      expect(assembled.systemPrompt).toContain('[E1] 第3集 书房遮挡');
    });

    it('combines Go lexical results with Agent vectors and re-reads every candidate through Go', async () => {
      const lexicalItem: EvidenceCandidate = {
        kind: 'character',
        id: ID_1,
        part: 1,
        version: VER_A,
        title: '林晚',
        excerpt: '词法候选正文',
      };
      const vectorItem: EvidenceCandidate = {
        kind: 'character',
        id: ID_2,
        part: 1,
        version: VER_B,
        title: '陆舟',
        excerpt: 'Agent 向量候选正文',
      };
      const vectorId = '00000000-0000-4000-8000-000000000203';
      const staleVectorId = '00000000-0000-4000-8000-000000000204';
      const vectorChecks: string[][] = [];
      let semanticEligible = true;
      const gateway: ProjectEvidenceGateway = {
        search: jest.fn<ProjectEvidenceGateway['search']>(async (input) => {
          expect(input).not.toHaveProperty('lexical_only');
          return {
            status: 'ok',
            retrieval_mode: 'lexical',
            semantic_eligible: semanticEligible,
            items: [lexicalItem],
          };
        }),
        read: jest.fn<ProjectEvidenceGateway['read']>(async (ref) => {
          const item = ref.id === ID_2 ? vectorItem : lexicalItem;
          return { status: 'ok', items: [item] };
        }),
      };
      const vectorQueries: string[] = [];
      const projectIndex = {
        search: jest.fn<ProjectEvidenceIndexService['search']>(
          async (input) => {
            expect(input.requestId).toMatch(/^[a-f0-9-]{36}$/);
            vectorQueries.push(input.query);
            return {
              hits: [
                {
                  vectorId,
                  score: 0.93,
                  reference: {
                    kind: vectorItem.kind,
                    id: ID_1, // Milvus locator payload is not authoritative.
                    part: vectorItem.part,
                    version: vectorItem.version,
                  },
                },
                {
                  vectorId: staleVectorId,
                  score: 0.91,
                  reference: {
                    kind: 'character',
                    id: ID_1,
                    part: 9,
                    version: VER_C,
                  },
                },
              ],
              settlementStatus: 'settled',
            };
          },
        ),
      } as unknown as ProjectEvidenceIndexService;
      const orchestrator = new AgenticRagOrchestratorService(
        new RrfRerankerService(),
        projectIndex,
      );

      const request: Parameters<AgenticRagOrchestratorService['retrieve']>[1] =
        {
          question: '戒指刻字被谁看见？',
          maxSubQueries: 1,
          projectEvidenceIndex: {
            async validateCandidates({ vectorIds }) {
              vectorChecks.push([...vectorIds]);
              return [
                {
                  vectorId,
                  kind: vectorItem.kind,
                  id: vectorItem.id,
                  part: vectorItem.part,
                  version: vectorItem.version,
                },
              ];
            },
            context: {
              identity: {
                actorId: '00000000-0000-4000-8000-000000000301',
                orgId: '00000000-0000-4000-8000-000000000302',
                scopeId: '00000000-0000-4000-8000-000000000303',
                projectId: '00000000-0000-4000-8000-000000000304',
              },
              generation: '00000000-0000-4000-8000-000000000305',
              modelReleaseId: '00000000-0000-4000-8000-000000000306',
              profile: 'project-evidence-profile-v1',
              modelKey: 'test-embedding',
            },
            requestId: '00000000-0000-4000-8000-000000000307',
            idempotencyKeyPrefix:
              'rag/run/00000000-0000-4000-8000-000000000307',
          },
        };
      const result = await orchestrator.retrieve(gateway, request);

      expect(vectorQueries).toEqual(['戒指刻字被谁看见？']);
      expect(result.retrievalModes).toEqual(['lexical', 'vector']);
      expect(result.evidence.map((item) => item.id).sort()).toEqual([
        ID_1,
        ID_2,
      ]);
      expect(vectorChecks).toEqual([[vectorId, staleVectorId]]);
      expect(gateway.read).toHaveBeenCalledWith(
        {
          kind: vectorItem.kind,
          id: vectorItem.id,
          part: vectorItem.part,
          version: vectorItem.version,
          vector_id: vectorId,
        },
        undefined,
      );
      expect(gateway.read).toHaveBeenCalledTimes(2);
      semanticEligible = false;
      await orchestrator.retrieve(gateway, { ...request, question: '林晚' });
      expect(projectIndex.search).toHaveBeenCalledTimes(1);
    });

    it('adapts Go MCP evidence tools into a typed ProjectEvidenceGateway', async () => {
      const mcpGateway = createMcpProjectEvidenceGateway({
        glowloom_search_project_evidence: {
          execute: jest.fn(async () => ({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'completed',
                  result: {
                    status: 'ok',
                    retrieval_mode: 'lexical',
                    items: [
                      {
                        kind: 'character',
                        id: ID_1,
                        part: 1,
                        version: VER_C,
                        title: '林晚',
                        excerpt: '主角人物设定',
                      },
                    ],
                  },
                }),
              },
            ],
          })),
        },
        glowloom_read_project_evidence: {
          execute: jest.fn(async () => ({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'completed',
                  result: {
                    status: 'ok',
                    items: [
                      {
                        kind: 'character',
                        id: ID_1,
                        part: 1,
                        version: VER_C,
                        title: '林晚',
                        excerpt: '主角人物设定完整正文',
                      },
                    ],
                  },
                }),
              },
            ],
          })),
        },
      });
      expect(mcpGateway).toBeDefined();
      const orchestrator = new AgenticRagOrchestratorService(
        new RrfRerankerService(),
      );
      const out = await orchestrator.retrieve(mcpGateway!, {
        question: '林晚人物设定',
      });
      expect(out.evidence).toHaveLength(1);
      expect(out.evidence[0]!.excerpt).toBe('主角人物设定完整正文');
    });
  });

  describe('PrivateVectorIndexService', () => {
    it('indexes/searches/deletes strictly in agent_* Milvus collections and falls back to lexical scoring when offline', async () => {
      const seenCollections: string[] = [];
      const seenDeletes: string[] = [];
      const milvusServer = await startMockMilvus((reqPath, body, res) => {
        seenCollections.push(String(body.collectionName ?? ''));
        if (reqPath.endsWith('/entities/upsert')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 0 }));
          return;
        }
        if (reqPath.endsWith('/entities/search')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              code: 0,
              data: [
                {
                  id: 'org-1:skill-1:1.0.0',
                  distance: 0.92,
                  skill_id: 'skill-1',
                  name: 'drama-scene-shots',
                },
              ],
            }),
          );
          return;
        }
        if (reqPath.endsWith('/entities/delete')) {
          seenDeletes.push(String(body.filter ?? ''));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 0 }));
          return;
        }
        res.writeHead(404);
        res.end();
      });

      const embedProvider: RagEmbeddingProvider = {
        embed: jest.fn<RagEmbeddingProvider['embed']>(async ({ values }) =>
          values.map(() => [0.25, 0.75]),
        ),
      };
      const milvusClient = new AgentMilvusClientService(
        new HttpClientService(),
      );
      const privateIndex = new PrivateVectorIndexService(
        milvusClient,
        embedProvider,
        { origin: milvusServer.origin },
      );

      const identity = {
        actorId: 'actor-1',
        orgId: 'org-1',
        scopeId: 'scope-1',
      };
      const skills = [
        {
          skillId: 'skill-1',
          name: 'drama-scene-shots',
          title: '一场三镜拆解',
          description: '把单场剧本拆解成三张分镜卡片',
          version: '1.0.0',
        },
        {
          skillId: 'skill-2',
          name: 'episode-hook-review',
          title: '集尾钩子审稿',
          description: '检查短剧每集结尾悬念节奏',
          version: '1.0.0',
        },
      ];

      try {
        const upserted = await privateIndex.indexSkills({
          identity,
          embeddingVersion: 'v1',
          skills,
        });
        expect(upserted).toEqual({ indexed: 2, mode: 'vector' });

        const hits = await privateIndex.searchSkills({
          identity,
          query: '拆成三张分镜',
          embeddingVersion: 'v1',
          candidates: skills,
        });
        expect(hits).toHaveLength(1);
        expect(hits[0]!.mode).toBe('vector');
        expect(hits[0]!.metadata.name).toBe('drama-scene-shots');

        await privateIndex.deleteMemory({ orgId: 'org-1', ids: ['mem-1'] });
        expect(seenCollections).toEqual([
          'agent_skill_index',
          'agent_skill_index',
          'agent_memory_index',
        ]);
        expect(seenDeletes[0]).toContain('org_id == "org-1"');
        expect(seenDeletes[0]).toContain('"mem-1"');
      } finally {
        await milvusServer.close();
      }

      // Offline graceful lexical fallback + strict tenant isolation.
      const offlineIndex = new PrivateVectorIndexService(milvusClient);
      const fallbackHits = await offlineIndex.searchMemory({
        identity,
        query: '偏好 冷色调 电影感',
        embeddingVersion: 'v1',
        fallbackDocs: [
          {
            id: 'mem-mine',
            orgId: 'org-1',
            actorId: 'actor-1',
            kind: 'preference',
            text: '画面风格偏好冷色调电影感构图',
          },
          {
            id: 'mem-other-user',
            orgId: 'org-1',
            actorId: 'actor-2',
            kind: 'preference',
            text: '画面风格偏好冷色调电影感构图',
          },
        ],
      });
      expect(fallbackHits).toHaveLength(1);
      expect(fallbackHits[0]!.id).toBe('mem-mine');
      expect(fallbackHits[0]!.mode).toBe('lexical_fallback');
    });
  });

  describe('KnowledgeIngestActivityService & RagEvaluatorService', () => {
    it('executes parseAndEmbedEpisode and idempotent commitKnowledgeCandidate', async () => {
      let committedPayload: KnowledgeCommitPayload | undefined;
      const bridge: KnowledgeCommitBridge = {
        loadEpisodeSource: jest.fn<KnowledgeCommitBridge['loadEpisodeSource']>(
          async (req) => ({
            ...req,
            text: '第1场 内景 咖啡馆 日\n阿宁：我还没把钥匙交给老板。\n△阿宁把钥匙放回包里。',
            identity: {
              actorId: 'actor-1',
              orgId: 'org-1',
              scopeId: 'scope-1',
              projectId: req.projectId,
            },
          }),
        ),
        commitCandidate: jest.fn<KnowledgeCommitBridge['commitCandidate']>(
          async (payload) => {
            committedPayload = payload;
            return { committed: true };
          },
        ),
      };
      const embedder: RagEmbeddingProvider = {
        embed: jest.fn<RagEmbeddingProvider['embed']>(async ({ values }) =>
          values.map(() => [0.5, 0.5]),
        ),
      };
      const activities = new KnowledgeIngestActivityService(
        new ScriptChunkerService(),
        bridge,
        embedder,
      );

      const summary = await activities.parseAndEmbedEpisode({
        projectId: ID_1,
        sourceId: ID_2,
        sourceVersion: VER_A,
        episodeId: ID_3,
        embeddingProfile: 'embed-v1',
      });
      expect(summary.chunkCount).toBe(1);
      expect(summary.factCount).toBeGreaterThanOrEqual(1);

      const commit = await activities.commitKnowledgeCandidate({
        projectId: ID_1,
        sourceId: ID_2,
        sourceVersion: VER_A,
        summaries: [summary],
      });
      expect(commit.committed).toBe(true);
      expect(committedPayload?.parserVersion).toBe(KNOWLEDGE_PARSER_VERSION);
      expect(committedPayload?.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
      expect(committedPayload?.episodes[0]?.embeddings).toEqual([[0.5, 0.5]]);
      expect(committedPayload?.episodes[0]?.childChunks?.length).toBe(1);
    });

    it('rebuilds episode knowledge deterministically if commitKnowledgeCandidate runs on a different worker', async () => {
      let committedPayload: KnowledgeCommitPayload | undefined;
      const bridge: KnowledgeCommitBridge = {
        loadEpisodeSource: jest.fn<KnowledgeCommitBridge['loadEpisodeSource']>(
          async (req) => ({
            ...req,
            text: '第2场 外景 码头 夜\n陈默：我还没把密信交给船长。',
            identity: {
              actorId: 'actor-1',
              orgId: 'org-1',
              scopeId: 'scope-1',
              projectId: req.projectId,
            },
          }),
        ),
        commitCandidate: jest.fn<KnowledgeCommitBridge['commitCandidate']>(
          async (payload) => {
            committedPayload = payload;
            return { committed: true };
          },
        ),
      };
      const embedder: RagEmbeddingProvider = {
        embed: jest.fn<RagEmbeddingProvider['embed']>(async ({ values }) =>
          values.map(() => [0.2, 0.8]),
        ),
      };
      const workerA = new KnowledgeIngestActivityService(
        new ScriptChunkerService(),
        bridge,
        embedder,
      );
      const workerB = new KnowledgeIngestActivityService(
        new ScriptChunkerService(),
        bridge,
        embedder,
      );

      const summary = await workerA.parseAndEmbedEpisode({
        projectId: ID_1,
        sourceId: ID_2,
        sourceVersion: VER_B,
        episodeId: ID_3,
        embeddingProfile: 'embed-v1',
      });

      // Simulate worker restart / cross-worker dispatch by committing on fresh workerB.
      const commit = await workerB.commitKnowledgeCandidate({
        projectId: ID_1,
        sourceId: ID_2,
        sourceVersion: VER_B,
        embeddingProfile: 'embed-v1',
        summaries: [summary],
      });

      expect(commit.committed).toBe(true);
      expect(committedPayload?.episodes[0]?.chunks.length).toBe(1);
      expect(
        committedPayload?.episodes[0]?.facts.length,
      ).toBeGreaterThanOrEqual(1);
      expect(committedPayload?.episodes[0]?.embeddings).toEqual([[0.2, 0.8]]);
    });

    it('computes Recall@K, MRR, false-positive rate, fabricated citations, and ACL leaks', () => {
      const evaluator = new RagEvaluatorService();
      const report = evaluator.evaluate([
        {
          caseId: 'c1',
          question: '第3集谁拿着戒指',
          answerable: true,
          expectedRefs: ['e1', 'e2'],
          retrievedRefs: ['e2', 'e3', 'e1'],
          citedRefs: ['e2'],
          openedRefs: ['e2', 'e1'],
          unauthorizedRefs: ['secret-1'],
        },
        {
          caseId: 'c2',
          question: '第9集结局是什么（未写）',
          answerable: false,
          expectedRefs: [],
          retrievedRefs: [],
          citedRefs: [],
          openedRefs: [],
        },
      ]);

      expect(report.recallAtK).toBe(1);
      expect(report.mrr).toBe(1);
      expect(report.falsePositiveRate).toBe(0);
      expect(report.fabricatedCitationCount).toBe(0);
      expect(report.aclLeakCount).toBe(0);
    });
  });
});
