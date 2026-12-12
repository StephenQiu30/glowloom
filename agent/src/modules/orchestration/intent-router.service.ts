import { Injectable, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { GatewayDispatchIdentity } from '../gateway/gateway.types.js';
import type { PrivateVectorIndexService } from '../rag/private-vector-index.service.js';
import type { SkillIndexDocument } from '../rag/rag.types.js';
import type {
  ExecutionComplexity,
  GatewayTextGenerator,
  IntentClassification,
  IntentDomain,
  OrchestratorMode,
} from './orchestration.types.js';

const LLM_INTENT_TIMEOUT_MS = 3_000;
const CLARIFICATION_CONFIDENCE_THRESHOLD = 0.55;
const RULE_DIRECT_CONFIDENCE_THRESHOLD = 0.8;

const DOMAIN_PATTERNS: ReadonlyArray<{
  domain: Exclude<IntentDomain, 'qa_chat' | 'composite_workflow'>;
  pattern: RegExp;
  weight: number;
}> = [
  {
    domain: 'canvas_design',
    pattern:
      /(画布|节点|便签|思维导图|线索板|人物关系图|关系板|分场板|排版|连线|分组|放到画布|画到画布|创建场景|canvas)/i,
    weight: 0.9,
  },
  {
    domain: 'knowledge_research',
    pattern:
      /(核查|检查|连戏|伏笔|矛盾|一致|引用|证据|查一下|查查|梳理.*设定|检索|哪一集|第[一二三四五六七八九十百千0-9]+集|原文|资料库|知识库)/i,
    weight: 0.88,
  },
  {
    domain: 'memory_preference',
    pattern:
      /(记住.*(?:喜欢|习惯|偏好|风格|格式|以后|默认|统一)|以后(?:都|默认|统一)|后续(?:回复|输出).*统一|忘掉.*(?:偏好|习惯)|删除.*偏好)/i,
    weight: 0.92,
  },
  {
    domain: 'media_generation',
    pattern:
      /(生成.{0,12}(?:图片|图像|海报|定妆照|分镜图|剧照|场景图|角色图|视频|成片|画面|配音|音效|音乐)|生成(?:[一二三四五六七八九十百千万0-9两几多]+[张幅帧段条个])?分镜(?!表|脚本|大纲|台本|文案)|(?:做|拍|出|转)(?:一段|一条|个)?[0-9一二三四五六七八九十]*秒?(?:动态)?视频|生图|出图|画一张|出视频|图生视频|文生视频|首尾帧|图生图|让.{0,10}动起来|渲染.*镜|导出成片|报价|批量生成)/i,
    weight: 0.9,
  },
  {
    domain: 'script_creation',
    pattern:
      /(剧本|梗概|故事简介|分场|分镜|台词|对白|大纲|剧情|拆镜|改写|续写|重写|钩子|三幕|角色设定|人物小传|场次)/i,
    weight: 0.82,
  },
];

const COMPOSITE_CONNECTOR_RE =
  /(先[\s\S]{2,40}再|然后|接着|顺便|同时|并且|最后再|第一步[\s\S]{1,40}第二步|整理[\s\S]{1,30}(?:并|再|然后))/;

const AMBIGUOUS_WRITE_RE =
  /^(?:帮我|请帮我|麻烦)?(?:把|将)?(?:那一段|这一段|那一集|这一集|那一场|这一场|那个节点|这个节点|它|上面那个)?(?:重写|改写|修改|改一下|优化一下|删掉|调整一下)(?:得更[\u4e00-\u9fa5]{1,8})?(?:吧|一下)?[。！!？?]?$/;

const TARGET_LOCATOR_RE =
  /(第[一二三四五六七八九十百千0-9]+[集场镜幕]|「[^」]+」|《[^》]+》|画布|节点|角色|主角|男主|女主|开场|结尾|大纲|台词|分镜)/;

const llmIntentSchema = z.object({
  primaryDomain: z.enum([
    'qa_chat',
    'knowledge_research',
    'canvas_design',
    'script_creation',
    'media_generation',
    'memory_preference',
    'composite_workflow',
  ]),
  secondaryDomains: z
    .array(
      z.enum([
        'qa_chat',
        'knowledge_research',
        'canvas_design',
        'script_creation',
        'media_generation',
        'memory_preference',
        'composite_workflow',
      ]),
    )
    .default([]),
  complexity: z.enum(['direct', 'tool_loop', 'planned_dag']),
  confidence: z.number().min(0).max(1),
  needsClarification: z.boolean().default(false),
  clarificationQuestion: z.string().trim().max(200).optional(),
  missingSlots: z.array(z.string().trim().min(1)).max(4).default([]),
  rationale: z.string().trim().max(240).default('llm_classified'),
});

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return undefined;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export interface IntentRouteInput {
  goal: string;
  mode?: OrchestratorMode;
  explicitSkillNames?: readonly string[];
  hasDomainContract?: boolean;
  hasSelectionContext?: boolean;
  hasMediaPins?: boolean;
  hasRecentHistory?: boolean;
  recentHistory?: ReadonlyArray<{
    role: 'user' | 'assistant';
    content: string;
  }>;
  availableSkills?: readonly SkillIndexDocument[];
  identity?: GatewayDispatchIdentity;
  modelKey?: string;
  signal?: AbortSignal;
}

/**
 * Two-tier Intent Recognition & Complexity Router (Design 56 §4.1):
 *
 * 1. Explicit Skill / domain contract always takes precedence (`source: 'explicit'`);
 * 2. Fast deterministic multi-domain rule matcher (`< 5ms`) separates `direct`,
 *    `tool_loop`, and `planned_dag`, and flags ambiguous targetless writes;
 * 3. Optional lightweight LLM classifier (`reasoningEffort: 'none'`, 3s timeout)
 *    handles ambiguous/low-confidence natural language with zero-crash fallback;
 * 4. Optional semantic Skill recommendation via `PrivateVectorIndexService.searchSkills`.
 */
@Injectable()
export class IntentRouterService {
  constructor(
    @Optional() private readonly gateway?: GatewayTextGenerator,
    @Optional() private readonly privateVectorIndex?: PrivateVectorIndexService,
  ) {}

  async classify(input: IntentRouteInput): Promise<IntentClassification> {
    const mode = input.mode ?? 'auto';
    const goal = input.goal.trim();

    // 1. Explicit Skill or fixed domain contract always wins (BR-ORCH-01).
    if (
      input.hasDomainContract ||
      (input.explicitSkillNames?.length ?? 0) > 0
    ) {
      const ruleHints = this.classifyByRules(goal, input);
      const primaryDomain: IntentDomain =
        ruleHints.primaryDomain === 'qa_chat'
          ? 'script_creation'
          : ruleHints.primaryDomain;
      return {
        primaryDomain,
        secondaryDomains: ruleHints.secondaryDomains,
        complexity: 'tool_loop',
        confidence: 1,
        source: 'explicit',
        recommendedSkills: [...(input.explicitSkillNames ?? [])],
        needsClarification: false,
        missingSlots: [],
        rationale: 'explicit_skill_or_domain_contract',
      };
    }

    // 2. Deterministic rule routing (< 5ms).
    let classification = this.classifyByRules(goal, input);

    // 3. Lightweight LLM fallback when rule confidence is below threshold and mode === 'auto'.
    if (
      mode === 'auto' &&
      classification.confidence < RULE_DIRECT_CONFIDENCE_THRESHOLD &&
      !classification.needsClarification &&
      this.gateway &&
      input.identity &&
      input.modelKey &&
      input.modelKey !== 'default'
    ) {
      const llmResult = await this.classifyWithLlm(
        goal,
        input,
        this.gateway,
      ).catch(() => undefined);
      if (llmResult) {
        classification = llmResult;
      }
    }

    // 4. Semantic Skill recommendation when user did not explicitly pin a Skill.
    if (
      !classification.needsClarification &&
      classification.complexity !== 'direct' &&
      this.privateVectorIndex &&
      input.identity &&
      input.availableSkills &&
      input.availableSkills.length > 0 &&
      goal.length > 0
    ) {
      const hits = await this.privateVectorIndex
        .searchSkills({
          identity: input.identity,
          query: goal,
          embeddingVersion: 'v1',
          candidates: input.availableSkills,
          limit: 3,
          ...(input.signal ? { signal: input.signal } : {}),
        })
        .catch(() => []);
      if (hits.length > 0) {
        classification = {
          ...classification,
          recommendedSkills: hits.map((h) => h.metadata.name),
        };
      }
    }

    return classification;
  }

  classifyByRules(
    goal: string,
    input: Pick<
      IntentRouteInput,
      'hasSelectionContext' | 'hasRecentHistory' | 'recentHistory'
    > = {},
  ): IntentClassification {
    const trimmed = goal.trim();
    const matchedDomains: Array<{
      domain: Exclude<IntentDomain, 'qa_chat' | 'composite_workflow'>;
      weight: number;
    }> = [];

    for (const rule of DOMAIN_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        matchedDomains.push({ domain: rule.domain, weight: rule.weight });
      }
    }

    // Detect ambiguous targetless write/rewrite requests when no selection or recent history grounds them.
    const hasContextGrounding = Boolean(
      input.hasSelectionContext ||
      input.hasRecentHistory ||
      (input.recentHistory?.length ?? 0) > 0,
    );
    if (
      AMBIGUOUS_WRITE_RE.test(trimmed) &&
      !TARGET_LOCATOR_RE.test(trimmed) &&
      !hasContextGrounding
    ) {
      return {
        primaryDomain: 'script_creation',
        secondaryDomains: [],
        complexity: 'direct',
        confidence: 0.4,
        source: 'rule',
        recommendedSkills: [],
        needsClarification: true,
        clarificationQuestion:
          '请问具体要修改哪一集、哪一场戏或画布上的哪一个节点？请补充目标位置或直接粘贴原文片段，我再为你改写。',
        missingSlots: ['target_object'],
        rationale: 'ambiguous_targetless_write_request',
      };
    }

    const uniqueDomains = matchedDomains.map((m) => m.domain);
    const hasCompositeConnector = COMPOSITE_CONNECTOR_RE.test(trimmed);

    // Multi-domain composite task -> planned_dag.
    if (
      uniqueDomains.length >= 2 &&
      (hasCompositeConnector ||
        uniqueDomains.length >= 3 ||
        (uniqueDomains.includes('canvas_design') &&
          uniqueDomains.includes('knowledge_research')) ||
        (uniqueDomains.includes('media_generation') &&
          uniqueDomains.includes('knowledge_research')))
    ) {
      return {
        primaryDomain: 'composite_workflow',
        secondaryDomains: uniqueDomains,
        complexity: 'planned_dag',
        confidence: 0.9,
        source: 'rule',
        recommendedSkills: [],
        needsClarification: false,
        missingSlots: [],
        rationale: `multi_domain_composite:${uniqueDomains.join('+')}`,
      };
    }

    if (uniqueDomains.length >= 1) {
      const top = matchedDomains.sort((a, b) => b.weight - a.weight)[0]!;
      const secondary = uniqueDomains.filter((d) => d !== top.domain);
      const complexity: ExecutionComplexity =
        top.domain === 'memory_preference' && secondary.length === 0
          ? 'tool_loop'
          : 'tool_loop';
      return {
        primaryDomain: top.domain,
        secondaryDomains: secondary,
        complexity,
        confidence: top.weight,
        source: 'rule',
        recommendedSkills: [],
        needsClarification: false,
        missingSlots: [],
        rationale: `rule_domain_match:${top.domain}`,
      };
    }

    // Pure Q&A / conceptual question / short chat -> direct with zero planning overhead.
    const looksLikePureQuestion =
      trimmed.length <= 120 &&
      /(什么是|怎么理解|为什么|区别|原则|方法|介绍|解释|你好|嗨|谢谢|三幕|节拍|镜头语言|景别|你是谁|你是什么)/.test(
        trimmed,
      );
    return {
      primaryDomain: 'qa_chat',
      secondaryDomains: [],
      complexity: looksLikePureQuestion ? 'direct' : 'tool_loop',
      confidence: looksLikePureQuestion ? 0.86 : 0.65,
      source: 'rule',
      recommendedSkills: [],
      needsClarification: false,
      missingSlots: [],
      rationale: looksLikePureQuestion
        ? 'rule_direct_qa'
        : 'rule_default_qa_candidate',
    };
  }

  private async classifyWithLlm(
    goal: string,
    input: IntentRouteInput,
    gateway: GatewayTextGenerator,
  ): Promise<IntentClassification | undefined> {
    if (!input.identity || !input.modelKey) return undefined;
    const historySnippet = (input.recentHistory ?? [])
      .slice(-4)
      .map((t) => `[${t.role}] ${t.content.slice(0, 120)}`)
      .join('\n');
    const prompt = [
      `用户请求：${goal.slice(0, 600)}`,
      historySnippet ? `最近对话：\n${historySnippet}` : '',
      `当前是否有选区上下文：${input.hasSelectionContext ? '是' : '否'}`,
      '请判断主意图域(primaryDomain)、次意图域(secondaryDomains)、复杂度(direct=纯问答直答, tool_loop=单域工具循环, planned_dag=跨多域2-6步计划)、置信度(0..1)、是否缺必填目标需先澄清(needsClarification, 仅当写操作缺少明确目标且置信度<0.55时为true)。仅输出合法 JSON。',
    ]
      .filter(Boolean)
      .join('\n\n');

    const digest = createHash('sha256')
      .update(
        `${input.identity.orgId}:${input.identity.actorId}:${input.identity.runId ?? ''}:${input.modelKey}:${prompt}`,
      )
      .digest('hex');

    const res = await gateway.generateText({
      identity: input.identity,
      requestId: randomUUID(),
      idempotencyKey: `agent-orch/intent/${digest}`,
      modelKey: input.modelKey,
      systemPrompt:
        '你是 Glowloom 创作 Agent 意图路由器。仅返回 JSON：{"primaryDomain":"qa_chat|knowledge_research|canvas_design|script_creation|media_generation|memory_preference|composite_workflow","secondaryDomains":[],"complexity":"direct|tool_loop|planned_dag","confidence":0.85,"needsClarification":false,"missingSlots":[],"rationale":"..."}',
      messages: [{ role: 'user', content: prompt }],
      maxOutputTokens: 256,
      temperature: 0,
      reasoningEffort: 'none',
      timeoutMs: LLM_INTENT_TIMEOUT_MS,
      purpose: 'intent',
      ...(input.signal ? { signal: input.signal } : {}),
    });

    const parsed = llmIntentSchema.safeParse(extractJsonObject(res.text));
    if (!parsed.success) return undefined;
    const data = parsed.data;
    const needsClarification =
      data.needsClarification &&
      data.confidence < CLARIFICATION_CONFIDENCE_THRESHOLD &&
      data.missingSlots.length > 0;
    return {
      primaryDomain: data.primaryDomain,
      secondaryDomains: data.secondaryDomains,
      complexity: needsClarification ? 'direct' : data.complexity,
      confidence: data.confidence,
      source: 'llm',
      recommendedSkills: [],
      needsClarification,
      ...(needsClarification
        ? {
            clarificationQuestion:
              data.clarificationQuestion ||
              `请补充以下信息后再继续执行：${data.missingSlots.join('、')}。`,
          }
        : {}),
      missingSlots: data.missingSlots,
      rationale: data.rationale,
    };
  }
}
