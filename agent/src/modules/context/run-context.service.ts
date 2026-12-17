import type {Logger} from 'pino';
import type {IntentClassification} from '../../common/intent.types.js';
import type {RunIdentityHeaders} from '../../infrastructure/go-business/run-identity.types.js';
import type {AgentRunTracer} from '../../infrastructure/observability/prompt-registry.service.js';
import type {GatewayProtocol} from '../gateway/business-gateway.provider.js';
import {ReasoningPolicyService} from '../reasoning/reasoning-policy.service.js';
import {ReasoningSanitizerService} from '../reasoning/reasoning-sanitizer.service.js';
import type {DomainSnapshot} from '../skill/skill-domains.loader.js';
import type {PinnedSkill} from '../skill/skill-definition.loader.js';
import type {DynamicSkillRegistryService} from '../skill/skill-registry.service.js';
import {
  ContextAssemblerService,
  type ContextManifest,
} from './context-assembler.service.js';
import type {ContextMemoryRepository} from './context-memory.repository.js';
import {ContextMemorySnapshotService} from './context-memory-snapshot.service.js';
import {
  ensureSha256Hex,
  ContextCompactorService,
} from './context-compactor.service.js';
import {TokenBudgetService} from './token-budget.service.js';
import type {SessionSummarizerService} from './session-summarizer.service.js';
import {evidenceReviewInstructions} from './run-evidence.store.js';

type History = Array<{role: 'assistant' | 'user'; content: string}>;
export function createContextServices(options: {
  reasoningPolicy?: ReasoningPolicyService;
  reasoningSanitizer?: ReasoningSanitizerService;
  contextAssembler?: ContextAssemblerService;
}) {
  const tokenBudget = new TokenBudgetService();
  const sanitizer =
    options.reasoningSanitizer ?? new ReasoningSanitizerService();
  return {
    tokenBudget,
    sanitizer,
    assembler:
      options.contextAssembler ??
      new ContextAssemblerService(tokenBudget, sanitizer),
    compactor: new ContextCompactorService(tokenBudget),
    reasoningPolicy: options.reasoningPolicy ?? new ReasoningPolicyService(),
  };
}

interface ContextOptions extends ReturnType<typeof createContextServices> {
  identity: RunIdentityHeaders & {runId: string};
  sessionId: string;
  signal: AbortSignal;
  modelKey: string | undefined;
  modelProtocol: GatewayProtocol | undefined;
  promptDigest: string;
  packages: readonly PinnedSkill[];
  domain: DomainSnapshot | undefined;
  explicitlySelected: boolean;
  draftInstructions: string | undefined;
  memory: ContextMemoryRepository | undefined;
  dynamicSkills: Pick<DynamicSkillRegistryService, 'discover'>;
  loadHistory: () => Promise<History>;
  summarizer: SessionSummarizerService | undefined;
  trace: AgentRunTracer | undefined;
  logger: Logger;
  project: ReturnType<typeof extractProjectMemorySnapshot>;
}
export function extractProjectMemorySnapshot(
  rawInput: Record<string, unknown> | undefined,
  rawManifest: Record<string, unknown>,
): {
  constraints: string[];
  version?: string;
  evidenceVersion?: string;
  invalidationRequested: boolean;
} {
  const sourceMemory = rawInput?.project_memory ?? rawManifest.project_memory;
  const rawVersion =
    rawInput?.project_memory_version ?? rawManifest.project_memory_version;
  const version =
    typeof rawVersion === 'string' && rawVersion.trim().length > 0
      ? rawVersion.trim()
      : undefined;
  const rawEvidenceVersion =
    rawInput?.project_evidence_version ?? rawManifest.project_evidence_version;
  const evidenceVersion =
    typeof rawEvidenceVersion === 'string' &&
    rawEvidenceVersion.trim().length > 0
      ? rawEvidenceVersion.trim()
      : undefined;
  const invalidationRequested =
    rawInput?.project_evidence_changed === true ||
    rawInput?.project_memory_changed === true ||
    rawManifest.project_evidence_changed === true ||
    rawManifest.project_memory_changed === true;

  const constraints: string[] = [];
  if (Array.isArray(sourceMemory)) {
    for (const item of sourceMemory) {
      if (typeof item === 'string' && item.trim()) {
        constraints.push(item.trim());
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        const key = typeof obj.key === 'string' ? obj.key.trim() : '';
        const statement =
          typeof obj.statement === 'string' ? obj.statement.trim() : '';
        if (statement) {
          const shotPrefix =
            typeof obj.shot_id === 'string' && obj.shot_id.trim()
              ? '镜头约定'
              : '项目约定';
          constraints.push(
            key
              ? `${shotPrefix} [${key}]：${statement}`
              : `${shotPrefix}：${statement}`,
          );
        }
      }
    }
  }
  return {
    constraints,
    ...(version ? {version} : {}),
    ...(evidenceVersion ? {evidenceVersion} : {}),
    invalidationRequested,
  };
}

// A run owns its input snapshot. Only generated manifests are retained after each turn.
export class RunContext {
  private lastManifest: ContextManifest | undefined;
  private readonly snapshots: ContextMemorySnapshotService;
  constructor(private readonly options: ContextOptions) {
    this.snapshots = new ContextMemorySnapshotService(
      options.memory,
      options.logger,
    );
  }
  get constraints() {
    return this.options.project.constraints;
  }
  async load() {
    const {
      identity,
      explicitlySelected,
      packages,
      domain,
      loadHistory,
      dynamicSkills,
    } = this.options;
    const [rawHistory, discoveredSkills] = await Promise.all([
      domain ? [] : loadHistory(),
      explicitlySelected
        ? []
        : dynamicSkills.discover(identity.projectId).catch(() => []),
    ]);
    const pins = new Map(packages.map(pkg => [pkg.name, pkg.digest]));
    const available = discoveredSkills.filter(
      pkg => pins.get(pkg.name) === pkg.digest,
    );
    const eligibleNames = new Set(available.map(pkg => pkg.name));
    const routerSkillCandidates = available.map(pkg => ({
      skillId: pkg.name,
      name: pkg.name,
      title: pkg.runtime.title ?? pkg.catalogTitle ?? pkg.name,
      description: pkg.description,
      version: pkg.runtime.version,
      deliveryKind: pkg.runtime.deliveryKind,
      ...(pkg.runtime.studioPhrases.length > 0
        ? {triggers: pkg.runtime.studioPhrases}
        : {}),
    }));

    return {
      rawHistory,
      routerSkillCandidates,
      packages: explicitlySelected
        ? packages
        : packages.filter(pkg => eligibleNames.has(pkg.name)),
    };
  }

  async assemble(
    goal: string,
    question: string,
    snapshot: Awaited<ReturnType<RunContext['load']>>,
    intentClassification: IntentClassification | undefined,
    missing: readonly string[],
  ) {
    const {rawHistory, routerSkillCandidates} = snapshot;
    const {
      identity: mcpIdentity,
      sessionId,
      signal,
      domain,
      packages,
      explicitlySelected,
      modelKey,
      modelProtocol,
      project: projectMemorySnapshot,
      trace: runTracer,
      draftInstructions,
    } = this.options;
    const {runId} = mcpIdentity;
    const skillInstructions = explicitlySelected
      ? packages.map(pkg => pkg.instructions).join('\n\n')
      : undefined;
    const isEvidenceReview = domain?.contract.output.type === 'evidence-review';
    const recentHistory = rawHistory.map(turn => ({
      role: turn.role,
      kind: turn.role,
      content: turn.content,
    }));
    const preRetrieveStart = new Date();
    const memoryContext = await this.snapshots.read(
      sessionId,
      mcpIdentity,
      question,
      signal,
      projectMemorySnapshot,
    );
    const preRetrieveEnd = new Date();
    runTracer?.recordSpan('context.memory', {
      startTime: preRetrieveStart,
      endTime: preRetrieveEnd,
      output: {
        l1Summaries: memoryContext.summaries.length,
        l2Preferences: memoryContext.preferences.length,
        l2CrossSession: memoryContext.crossSessionMemories.length,
      },
    });

    const baseInstructions =
      draftInstructions ??
      (domain
        ? [
            isEvidenceReview ? evidenceReviewInstructions : undefined,
            `交付类型 ${domain.contract.output.type}。要求：${domain.contract.output.description}`,
            missing.length
              ? `以下工具不可用，仅交付可完成的部分并指出证据缺口：${missing.join(', ')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n\n')
        : '');
    const recommendedSkillHint =
      intentClassification?.recommendedSkills.length && !explicitlySelected
        ? `意图路由推荐参考技能：${intentClassification.recommendedSkills.join('、')}`
        : '';
    const reasoningEffort =
      domain?.reasoningEffort ??
      (isEvidenceReview
        ? 'high'
        : domain?.contract.output.type === 'canvas-cards'
          ? 'medium'
          : 'low');
    const resolvedReasoning = this.options.reasoningPolicy.resolve({
      protocol: modelProtocol ?? 'openai-compatible',
      effort: reasoningEffort,
    });
    const budgetedSkillInventoryText =
      !explicitlySelected &&
      intentClassification?.complexity !== 'direct' &&
      routerSkillCandidates.length > 0
        ? (() => {
            const recommendedSet = new Set(
              intentClassification?.recommendedSkills ?? [],
            );
            const ordered = [
              ...routerSkillCandidates.filter(s => recommendedSet.has(s.name)),
              ...routerSkillCandidates.filter(s => !recommendedSet.has(s.name)),
            ].slice(0, 16);
            return [
              '可用的固定版本 Skill（需要详细方法时按需调用 skill_activate / skill_read）：',
              ...ordered.map(
                s =>
                  `- ${s.name}: ${s.description.replace(/\s+/g, ' ').slice(0, 120)}`,
              ),
            ].join('\n');
          })()
        : undefined;

    const common = {
      runId,
      modelKey: modelKey ?? 'default',
      budget: {
        contextWindow: this.options.tokenBudget.resolveContextWindow(modelKey),
        reservedOutputTokens: 8_192,
        reasoningBudgetTokens: resolvedReasoning.budgetTokens,
      },
      systemInstructions: recommendedSkillHint,
      ...(skillInstructions
        ? {activeSkillInstructions: skillInstructions}
        : {}),
      ...(budgetedSkillInventoryText
        ? {skillInventoryText: budgetedSkillInventoryText}
        : {}),
      currentGoal: goal,
      ...(projectMemorySnapshot.constraints.length > 0
        ? {confirmedConstraints: projectMemorySnapshot.constraints}
        : {}),
      ...(projectMemorySnapshot.version
        ? {projectMemoryVersion: projectMemorySnapshot.version}
        : {}),
      ...(projectMemorySnapshot.evidenceVersion
        ? {projectEvidenceVersion: projectMemorySnapshot.evidenceVersion}
        : {}),
      ...(memoryContext.preferences.length > 0
        ? {
            preferences: memoryContext.preferences,
            preferenceKeys: memoryContext.preferenceKeys,
          }
        : {}),
      ...(memoryContext.summaries.length > 0
        ? {summaries: memoryContext.summaries}
        : {}),
      ...(memoryContext.crossSessionMemories.length > 0
        ? {crossSessionMemories: memoryContext.crossSessionMemories}
        : {}),
      recentHistory,
    };
    const shared = this.options.assembler.assemble(common);
    const context = baseInstructions
      ? this.options.assembler.assemble({
          ...common,
          systemInstructions: [baseInstructions, recommendedSkillHint]
            .filter(Boolean)
            .join('\n\n'),
        })
      : shared;
    this.lastManifest = context.manifest;
    const persistContextAudit = () => {
      if (!this.options.memory) return;
      void this.options.memory
        .recordContextManifest(sessionId, reasoningEffort, context.manifest)
        .catch(() => undefined);
    };
    if (this.options.memory) {
      if (context.manifest.compactionRecommended && rawHistory.length >= 6) {
        const summarize = this.buildSessionSummarizer(
          mcpIdentity,
          modelKey ?? 'default',
        );
        void this.options.compactor
          .compactSessionIfNeeded({
            sessionId: sessionId,
            actorId: mcpIdentity.actorId,
            projectId: mcpIdentity.projectId,
            modelKey: modelKey ?? 'default',
            promptDigest: ensureSha256Hex(this.options.promptDigest),
            history: rawHistory,
            evidenceRefs: context.manifest.includedEvidenceCitations,
            compactionRecommended: true,
            repository: this.options.memory,
            ...(summarize ? {summarize} : {}),
          })
          .catch(() => undefined);
      }
    }

    return {
      context,
      packages: snapshot.packages,
      sharedInstructions: shared.systemPrompt,
      baseInstructions,
      reasoningEffort,
      resolvedReasoning,
      persistContextAudit,
    };
  }
  private buildSessionSummarizer(
    identity: {
      actorId: string;
      orgId: string;
      scopeId: string;
      projectId: string;
    },
    modelKey: string,
  ): ((transcript: string) => Promise<string>) | undefined {
    const provider = this.options.summarizer;
    if (!provider || !modelKey || modelKey === 'default') return undefined;
    return transcript =>
      provider.summarizeSessionTranscript({
        identity,
        modelKey,
        transcript,
      });
  }

  async persistPostRunMemory(
    goal: string,
    assistantText: string,
    evidenceSources: unknown[],
  ): Promise<void> {
    const {memory, identity, sessionId, modelKey, promptDigest} = this.options;
    if (!memory) return;
    const params = {
      runId: identity.runId,
      sessionId,
      identity: {
        actorId: identity.actorId,
        orgId: identity.orgId,
        projectId: identity.projectId,
        scopeId: identity.scopeId,
      },
      goal,
      assistantText,
      evidenceSources,
      evidenceCitations: this.lastManifest?.includedEvidenceCitations ?? [],
      compactionRecommended: this.lastManifest?.compactionRecommended ?? false,
      promptDigest: ensureSha256Hex(promptDigest),
      modelKey: modelKey ?? 'default',
    };
    try {
      const cleanGoal = this.options.sanitizer
        .redactForUi(params.goal.trim())
        .slice(0, 240);
      const cleanReply = this.options.sanitizer
        .redactForUi(params.assistantText.trim())
        .slice(0, 600);
      if (cleanGoal && cleanReply) {
        const priorHistory = await this.options.loadHistory().catch(() => []);
        const history = [
          ...priorHistory,
          {role: 'user' as const, content: cleanGoal},
          {role: 'assistant' as const, content: cleanReply},
        ];
        if (history.length >= 6 || params.compactionRecommended) {
          const summarize = this.buildSessionSummarizer(
            params.identity,
            params.modelKey,
          );
          await this.options.compactor.compactSessionIfNeeded({
            sessionId: params.sessionId,
            actorId: params.identity.actorId,
            projectId: params.identity.projectId,
            modelKey: params.modelKey,
            promptDigest: ensureSha256Hex(params.promptDigest),
            history,
            ...(params.evidenceCitations?.length
              ? {evidenceRefs: params.evidenceCitations}
              : {}),
            ...(params.compactionRecommended
              ? {compactionRecommended: true}
              : {}),
            repository: memory,
            ...(summarize ? {summarize} : {}),
          });
        } else if (history.length >= 2) {
          // Maintain a single compact snapshot for short sessions (2..5 turns) so
          // cross-session L2-B recall works immediately in new sessions without
          // duplicating recent turns inside the active session's L1 prompt.
          const existing = await memory
            .listActiveSummaries(params.sessionId, 8)
            .catch(() => []);
          const priorSnapshots = existing.filter(s => s.shortSessionSnapshot);
          const structured =
            this.options.compactor.deterministicExtractStructuredSummary(
              history,
              params.evidenceCitations,
            );
          structured.shortSessionSnapshot = true;
          const summaryText =
            structured.text ||
            `用户诉求：${cleanGoal}\n助手结论：${cleanReply}`;
          structured.text = summaryText;
          const inputDigest = ensureSha256Hex(
            `${params.sessionId}:${params.runId}:${summaryText}`,
          );
          const promptDigest = ensureSha256Hex(params.promptDigest);
          await memory.saveContextSummary({
            sessionId: params.sessionId,
            actorId: params.identity.actorId,
            projectId: params.identity.projectId,
            fromSeq: 1,
            throughSeq: history.length,
            inputDigest,
            summaryJson: structured as unknown as Record<string, unknown>,
            evidenceRefs: params.evidenceSources,
            modelKey: params.modelKey,
            promptDigest,
          });
          if (priorSnapshots.length)
            await memory.invalidateSummaryIds(priorSnapshots.map(s => s.id));
        }
      }
    } catch {
      // Best-effort session compaction must never affect run completion.
    }
  }
}
