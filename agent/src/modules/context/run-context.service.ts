import type {Logger} from 'pino';
import type {RunIdentityHeaders} from '@/infrastructure/go-business/run-identity.types.js';
import type {AgentRunTracer} from '@/infrastructure/observability/prompt-registry.service.js';
import {ReasoningPolicyService} from '@/modules/reasoning/reasoning-policy.service.js';
import {ReasoningSanitizerService} from '@/modules/reasoning/reasoning-sanitizer.service.js';
import type {DomainSnapshot} from '@/modules/skill/skill-domains.loader.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import type {DynamicSkillRegistryService} from '@/modules/skill/skill-registry.service.js';
import {
  ContextAssemblerService,
  type ContextManifest,
} from '@/modules/context/context-assembler.service.js';
import type {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {ContextMemorySnapshotService} from '@/modules/context/context-memory-snapshot.service.js';
import {
  ensureSha256Hex,
  ContextCompactorService,
} from '@/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '@/modules/context/token-budget.service.js';
import type {SessionSummarizerService} from '@/modules/context/session-summarizer.service.js';
import {evidenceReviewInstructions} from '@/modules/context/run-evidence.store.js';

import {
  memorySourceRevision,
  type HistoryTurn,
} from '@/modules/context/summary-source.helper.js';
type History = HistoryTurn[];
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
  modelWindow?: number;
  outputLimit?: number;
  modelKey: string | undefined;
  promptDigest: string;
  packages: readonly PinnedSkill[];
  domain: DomainSnapshot | undefined;
  explicitlySelected: boolean;
  draftInstructions: string | undefined;
  memory: ContextMemoryRepository | undefined;
  dynamicSkills: Pick<DynamicSkillRegistryService, 'discover'>;
  loadHistory: (includeCurrent?: boolean) => Promise<History>;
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
      domain || this.options.project.invalidationRequested ? [] : loadHistory(),
      explicitlySelected || !packages.length
        ? []
        : dynamicSkills.discover(identity.projectId).catch(() => []),
    ]);
    const pins = new Map(packages.map(pkg => [pkg.name, pkg.digest]));
    const available = discoveredSkills.filter(
      pkg => pins.get(pkg.name) === pkg.digest,
    );
    const eligibleNames = new Set(available.map(pkg => pkg.name));
    const availableSkills = available.map(pkg => ({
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
      availableSkills,
      packages: explicitlySelected
        ? packages
        : packages.filter(pkg => eligibleNames.has(pkg.name)),
    };
  }

  async assemble(
    goal: string,
    question: string,
    snapshot: Awaited<ReturnType<RunContext['load']>>,
    missing: readonly string[],
    episode?: ContextManifest['verifiedEpisode'],
  ) {
    const {availableSkills} = snapshot;
    // A verified episode can use its own prior dialogue. Session summaries
    // and other sessions are not pinned to that episode. A failed read must
    // never silently reintroduce the source through an older answer.
    const rawHistory = snapshot.rawHistory.filter(turn =>
      episode === undefined
        ? !turn.episodeId
        : episode &&
          turn.episodeId === episode.id &&
          (!turn.episodeVersion || turn.episodeVersion === episode.version),
    );
    const allowSummaries =
      episode === undefined && rawHistory.length === snapshot.rawHistory.length;
    const {
      identity: mcpIdentity,
      sessionId,
      signal,
      domain,
      packages,
      explicitlySelected,
      modelKey,
      project: projectMemorySnapshot,
      trace: runTracer,
      draftInstructions,
    } = this.options;
    const {runId} = mcpIdentity;
    const skillInstructions = explicitlySelected
      ? packages.map(pkg => pkg.instructions).join('\n\n')
      : undefined;
    const output = domain?.contract.output;
    const isEvidenceReview = output?.type === 'evidence-review';
    const recentHistory = rawHistory.map(turn => ({
      role: turn.role,
      kind: turn.role,
      ...(turn.messages ? {messages: turn.messages} : {}),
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
            isEvidenceReview
              ? evidenceReviewInstructions(output.minEpisodes)
              : undefined,
            `交付类型 ${domain.contract.output.type}。要求：${domain.contract.output.description}`,
            missing.length
              ? `以下工具不可用，仅交付可完成的部分并指出证据缺口：${missing.join(', ')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n\n')
        : '');
    const reasoningEffort =
      domain?.reasoningEffort ??
      (isEvidenceReview
        ? 'high'
        : domain?.contract.output.type === 'canvas-cards'
          ? 'medium'
          : 'low');
    const contextWindow =
      this.options.modelWindow ??
      this.options.tokenBudget.resolveContextWindow(modelKey);
    const {budgetTokens} = this.options.reasoningPolicy.resolve({
      effort: reasoningEffort,
    });
    const reasoningBudgetTokens = Math.min(
      budgetTokens,
      Math.floor(contextWindow / 8),
    );
    const budgetedSkillInventoryText =
      !explicitlySelected && availableSkills.length > 0
        ? [
            '可用的固定版本 Skill（需要详细方法时按需调用 skill_activate / skill_read）：',
            ...availableSkills
              .slice(0, 16)
              .map(
                s =>
                  `- ${s.name}: ${s.description.replace(/\s+/g, ' ').slice(0, 120)}`,
              ),
          ].join('\n')
        : undefined;

    const common = {
      runId,
      modelKey: modelKey ?? 'default',
      budget: {
        contextWindow,
        // Reserve a bounded share on short-context models. Pass this same
        // ceiling to the dispatch plan, which can further lower it.
        reservedOutputTokens:
          this.options.outputLimit ??
          Math.min(8_192, Math.floor(contextWindow / 4)),
        reasoningBudgetTokens,
      },
      systemInstructions: '',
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
      ...(allowSummaries && memoryContext.summaries.length > 0
        ? {summaries: memoryContext.summaries}
        : {}),
      ...(allowSummaries && memoryContext.crossSessionMemories.length > 0
        ? {crossSessionMemories: memoryContext.crossSessionMemories}
        : {}),
      recentHistory,
    };
    const shared = this.options.assembler.assemble(common);
    // A selected authoring method can describe its own file format. Put the
    // host's draft format after it only for the producer, never its reviewers.
    const draftMethod = draftInstructions && skillInstructions?.trim();
    const context = baseInstructions
      ? this.options.assembler.assemble({
          ...common,
          ...(draftMethod
            ? {activeSkillInstructions: draftMethod + '\n\n' + baseInstructions}
            : {systemInstructions: baseInstructions}),
        })
      : shared;
    if (episode !== undefined) context.manifest.verifiedEpisode = episode;
    this.lastManifest = context.manifest;
    const persistContextAudit = () => {
      if (!this.options.memory) return;
      const write = this.options.memory
        .recordContextManifest(sessionId, reasoningEffort, context.manifest)
        .catch(() => undefined);
      // A follow-up can arrive immediately after completion. Do not race the
      // verified episode reference against admission of that next request.
      if (episode !== undefined) return write;
    };
    if (this.options.memory && allowSummaries) {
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
            history: rawHistory.map(turn => ({
              ...turn,
              content: this.options.sanitizer.redactForUi(turn.content),
            })),
            source: {
              ...mcpIdentity,
              sourceRevision: memorySourceRevision(projectMemorySnapshot),
            },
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
      episodeVerified: !!episode,
      summaryCount: shared.manifest.includedSummaryIds.length,
      baseInstructions,
      reasoningEffort,
      reasoningBudgetTokens,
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

  // A terminal run cannot authorize another paid model request. The stored
  // public conversation supplies the committed user text and stable positions.
  async persistPostRunMemory(): Promise<void> {
    const {memory, identity, sessionId, modelKey, promptDigest, project} =
      this.options;
    if (!memory || this.options.domain || project.invalidationRequested) return;
    try {
      const source = {
        ...identity,
        sourceRevision: memorySourceRevision(project),
      };
      const history = (await this.options.loadHistory(true)).map(turn => ({
        ...turn,
        content: this.options.sanitizer.redactForUi(turn.content),
      }));
      const common = {
        source,
        sessionId,
        actorId: identity.actorId,
        projectId: identity.projectId,
        modelKey: modelKey ?? 'default',
        promptDigest: ensureSha256Hex(promptDigest),
      };
      if (history.length >= 6) {
        await this.options.compactor.compactSessionIfNeeded({
          ...common,
          history,
          repository: memory,
          compactionRecommended:
            this.lastManifest?.compactionRecommended ?? false,
        });
      } else if (history.length >= 2) {
        const structured =
          this.options.compactor.deterministicExtractStructuredSummary(history);
        if (!structured.text) return;
        structured.shortSessionSnapshot = true;
        const prior = await memory.listActiveSummaries(sessionId, 8, source);
        if (prior.some(s => !s.shortSessionSnapshot)) return;
        const fromSeq = history[0]?.sequence ?? 1;
        const throughSeq = history.at(-1)?.sequence ?? history.length;
        if (prior.some(s => s.throughSeq > throughSeq)) return;
        await memory.saveContextSummary({
          ...common,
          fromSeq,
          throughSeq,
          inputDigest: ensureSha256Hex(
            JSON.stringify([
              source.sourceRevision,
              identity.runId,
              structured.text,
            ]),
          ),
          summaryJson: {...structured},
          evidenceRefs: [],
          supersedes: prior.map(s => s.id),
        });
      }
    } catch {
      // An unavailable memory store never changes the committed result.
    }
  }
}
