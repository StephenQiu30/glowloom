import {PauseRequested} from '@/common/errors/agent.errors.js';
import {createHash} from 'node:crypto';
import type {AgentTool, StreamFn} from '@/modules/pi/pi-runtime.types.js';
import {type Api, type Message, type Model} from '@earendil-works/pi-ai';
import type {Storage} from '@earendil-works/pi-durable';
import {z} from 'zod';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import {promptByRole} from '@/config/agent-prompts.config.js';
import type {PromptSnapshot} from '@/infrastructure/observability/prompt-registry.service.js';
import {ContextCompactorService} from '@/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '@/modules/context/token-budget.service.js';
import {
  createSkillTools,
  type SkillWorkspace,
} from '@/modules/skill/skill-definition.loader.js';
import type {DomainExpert} from '@/modules/skill/skill-domains.loader.js';
import {
  bindToolDelivery,
  isRepeatableLookup,
} from '@/modules/tool-calling/tool-delivery.helper.js';
import {delegationTools} from '@/modules/pi/pi-delegate.helper.js';
import {readerDialogue} from '@/modules/pi/pi-history.helper.js';
import {
  ToolPolicyService,
  allowsRole,
  canReplayRead,
} from '@/modules/tool-calling/tool-policy.service.js';
import type {
  PiLiveInputs,
  PiTurn,
} from '@/modules/pi/pi-conversation.helper.js';
import {runPiAgent} from '@/modules/pi/pi-turn-runner.runtime.js';
import type {PiSharedCounters} from '@/modules/pi/pi-guard-hooks.helper.js';
import {buildPiTools} from '@/modules/pi/pi-tool-bridge.helper.js';
import type {
  PiAgentRole,
  PiDelegationEvent,
  ObserveAgent,
  PiSubAgentAssignment,
  PromptRole,
} from '@/modules/pi/pi-runtime.types.js';
import type {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';

export {allowsRole};
export type {
  PiAgentRole,
  PiDelegationEvent,
  ObserveAgent,
  PiSubAgentAssignment,
};

const EXPERT_HISTORY_WINDOW_TURNS = 4;

export interface ScopedPiStreamFactoryInput {
  delegationId?: string;
  stepMs: number;
  chunkMs?: number;
  streaming?: boolean;
}

export interface ScopedPiOptions {
  prompts: PromptSnapshot;
  supportsPiTools?: boolean | undefined;
  /** Producer-only instructions (output schema / delivery contract) isolated from delegated experts. */
  producerInstructions?: string | undefined;
  /** Shared instructions (authorized evidence, constraints, gaps) visible to both producer and experts. */
  sharedInstructions?: string | undefined;
  workspace: SkillWorkspace | undefined;
  stageOnly: boolean | undefined;
  experts?: readonly DomainExpert[] | undefined;
  toolPolicy?: ToolPolicyService | undefined;
  contextCompactor?: ContextCompactorService | undefined;
  sessionKey?: string | undefined;
  storageFactory?: ((partitionKey: string) => Promise<Storage>) | undefined;
  streamFactory: (input: ScopedPiStreamFactoryInput) => {
    descriptor: Model<Api>;
    streamFn: StreamFn;
  };
}

export interface GenerateOptions {
  collaboration?: {
    experts: readonly (DomainExpert & {registryHash: string})[];
    run: (
      id: string,
      callId: string,
      task: string,
      signal: AbortSignal,
    ) => Promise<{text: string}>;
  };
  reviewFrames?: {type: 'image'; data: string; mimeType: 'image/jpeg'}[];
  currentCanvasId?: string;
  history?: readonly Message[];
  historyTurnSizes?: readonly number[];
  maxSteps: number;
  maxTotalTurns?: number;
  maxExpertSteps?: number;
  maxToolSteps?: number;
  maxInputTokens?: number;
  streaming?: boolean;
  includeSkillInventory?: boolean;
  /** The host has already supplied this turn's pinned instructions. */
  preloadedSkills?: boolean;
  runBudget?: RunLoopBudget;
  requireCanvasScene?: boolean;
  linkCanvasImage?: boolean;
  patchOnly?: boolean;
  delegation?: PiSubAgentAssignment;
  /** Validate the assigned step before publishing a successful expert event. */
  validateAssignedResult?: () => void;
  declaredTools?: readonly string[];
  stageAllowedTools?: readonly string[];
  abortSignal: AbortSignal;
  timeout?: {stepMs: number; chunkMs?: number};
  tools?: Record<string, unknown>;
  onSkillActivated?: (name: string) => Promise<void>;
  onSkillReferenceRead?: (name: string, path: string) => Promise<void>;
  recordDelegation?: (event: PiDelegationEvent) => Promise<void>;
  onEvent?: ObserveAgent;
  liveInputs?: PiLiveInputs;
}

export interface GenerateResult {
  contextUsage?: {
    inputTokens?: number;
    cacheReadTokens?: number;
    outputTokens?: number;
    historyTurns?: number;
    historyTrimmed?: boolean;
  };
  turns?: PiTurn[];
  text: string;
  truncated?: boolean;
}

export interface ScopedPiProducer {
  generate(goal: string, options: GenerateOptions): Promise<GenerateResult>;
}

function toolPolicyRole(role: PiAgentRole): PromptRole {
  return role === 'tool_operator' || role === 'workflow_worker'
    ? 'producer'
    : role;
}

export function createScopedPiProducer(
  runtime: ScopedPiOptions,
): ScopedPiProducer {
  const toolPolicy = runtime.toolPolicy ?? new ToolPolicyService();
  const contextCompactor =
    runtime.contextCompactor ??
    new ContextCompactorService(new TokenBudgetService());

  return {
    async generate(goal, options) {
      options.abortSignal.throwIfAborted();
      const maxProducerSteps = z
        .number()
        .int()
        .positive()
        .parse(options.maxSteps);
      const maxTotalTurns = Math.max(
        maxProducerSteps,
        options.maxTotalTurns ?? maxProducerSteps,
      );
      const maxExpertSteps = Math.max(
        1,
        Math.min(options.maxExpertSteps ?? 6, maxTotalTurns),
      );
      const maxToolSteps = Math.max(1, options.maxToolSteps ?? 32);

      const counters: PiSharedCounters = {
        writeUnknown: false,
        totalTurns: 0,
        totalToolCalls: 0,
      };

      const {stepMs = AGENT_RUNTIME_DEFAULTS.stepTimeoutMs, chunkMs} =
        options.timeout ?? {};
      const streaming = options.streaming ?? false;

      const createStream = (delegationId?: string) =>
        runtime.streamFactory({
          ...(delegationId ? {delegationId} : {}),
          stepMs,
          ...(chunkMs !== undefined ? {chunkMs} : {}),
          streaming,
        });

      const {descriptor, streamFn} = createStream(
        options.delegation?.delegationId,
      );
      const allowTools = runtime.supportsPiTools !== false;
      const workspaceSkills = allowTools
        ? runtime.workspace?.skills
        : undefined;
      const skillList = (await workspaceSkills?.list()) ?? [];
      const inventory =
        options.includeSkillInventory === false
          ? ''
          : skillList
              .map(skill => `- ${skill.name}: ${skill.description}`)
              .join('\n');

      const businessTools = allowTools ? (options.tools ?? {}) : {};
      const resources =
        workspaceSkills && skillList.length
          ? buildPiTools(
              createSkillTools(
                workspaceSkills,
                options.onSkillActivated,
                options.onSkillReferenceRead,
                skillList,
              ),
            )
          : [];

      const safeAfterAdvice = new Set(
        Object.entries(businessTools)
          .filter(([name, tool]) => canReplayRead(name, tool))
          .map(([name]) => name),
      );
      const readNames = new Set(
        Object.entries(businessTools)
          .filter(([name, tool]) => isRepeatableLookup(name, tool))
          .map(([name]) => name),
      );
      for (const tool of resources) readNames.add(tool.name);

      function businessToolsForRole(role: PiAgentRole) {
        return toolPolicy.filterTools(businessTools, {
          role: toolPolicyRole(role),
          ...(options.declaredTools
            ? {declaredTools: options.declaredTools}
            : {}),
          ...(options.stageAllowedTools
            ? {stageAllowedTools: options.stageAllowedTools}
            : {}),
        });
      }

      function toolsForRole(
        role: PiAgentRole,
        experts: AgentTool[] = [],
        readOnly = false,
      ) {
        const authorized = businessToolsForRole(role);
        const business = readOnly
          ? Object.fromEntries(
              Object.entries(authorized).filter(([name, tool]) =>
                canReplayRead(name, tool),
              ),
            )
          : authorized;
        const restrict = (skill: (typeof skillList)[number]) =>
          skill.toolScope
            ? toolPolicy.restrictSkill(
                business,
                skill.toolScope,
                toolPolicyRole(role),
              )
            : business;
        const delivery = bindToolDelivery({
          tools: business,
          skills: skillList,
          restrict,
          required:
            !!options.requireCanvasScene &&
            (role === 'producer' || !!options.delegation),
          patchOnly: !!options.patchOnly && role === 'producer',
          preload: role === 'producer' && !options.delegation,
          allowImageLink:
            !!options.linkCanvasImage &&
            !options.declaredTools &&
            !options.stageAllowedTools &&
            !readOnly,
          ...(options.currentCanvasId
            ? {canvasId: options.currentCanvasId}
            : {}),
        });
        const tools = buildPiTools(
          business,
          () => {
            counters.writeUnknown = true;
          },
          delivery,
        );
        const offered =
          options.preloadedSkills && role === 'producer'
            ? resources.filter(tool => tool.name !== 'skill_activate')
            : resources;
        const available = [...tools, ...offered, ...experts];
        let scoped = available;
        function applySkill(skill: (typeof skillList)[number]) {
          delivery.activate(skill);
          if (!skill.toolScope) return;
          const restricted = restrict(skill);
          scoped = scoped.filter(
            tool =>
              resources.includes(tool) || Object.hasOwn(restricted, tool.name),
          );
          return scoped;
        }
        return {available, delivery, applySkill};
      }

      const fullHistory = [...(options.history ?? [])];
      const assignedHistory =
        options.delegation?.historyPolicy === 'conversation' &&
        options.delegation.id === 'studio-script' &&
        options.delegation.role === 'scriptwriter'
          ? readerDialogue(
              fullHistory,
              options.historyTurnSizes ?? [],
              EXPERT_HISTORY_WINDOW_TURNS,
            )
          : [];
      const starts = fullHistory.flatMap((message, index) =>
        message.role === 'user' ? [index] : [],
      );
      const expertHistory = fullHistory.slice(
        starts.at(-EXPERT_HISTORY_WINDOW_TURNS) ?? 0,
      );

      function run(params: {
        role: PiAgentRole;
        instructions: string;
        task: string;
        tools: ReturnType<typeof toolsForRole>;
        signal: AbortSignal;
        previous: Message[];
        localMaxSteps: number;
        delegationId?: string;
      }) {
        const {
          role,
          instructions,
          task,
          previous,
          signal,
          localMaxSteps,
          delegationId,
          tools,
        } = params;
        const primary = role === 'producer' && !delegationId;
        return runPiAgent({
          descriptor,
          task,
          previous,
          historyTurnSizes: primary
            ? options.historyTurnSizes
            : previous === assignedHistory
              ? Array<number>(assignedHistory.length / 2).fill(2)
              : undefined,
          streamFn:
            delegationId && !options.delegation
              ? createStream(delegationId).streamFn
              : streamFn,
          available: tools.available,
          instructions: [
            instructions,
            primary ? runtime.producerInstructions : undefined,
            runtime.sharedInstructions,
            inventory && `可用的固定版本 Skill\n${inventory}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
          guard: {
            role,
            signal,
            skillList,
            readNames,
            safeAfterAdvice,
            maxTotalTurns,
            localMaxSteps,
            maxToolSteps,
            counters,
            delivery: tools.delivery,
            applySkill: tools.applySkill,
            ...(options.runBudget ? {runBudget: options.runBudget} : {}),
            ...(options.onSkillActivated
              ? {onSkillActivated: options.onSkillActivated}
              : {}),
          },
          compactor: contextCompactor,
          maxInputTokens: options.maxInputTokens,
          frames:
            primary || options.delegation?.delegationId === delegationId
              ? options.reviewFrames
              : undefined,
          liveInputs:
            primary || options.delegation?.delegationId === delegationId
              ? options.liveInputs
              : undefined,
          visible: primary && !runtime.stageOnly,
          delegationId,
          ...(runtime.sessionKey ? {sessionKey: runtime.sessionKey} : {}),
          ...(runtime.storageFactory
            ? {storageFactory: runtime.storageFactory}
            : {}),
          observe: options.onEvent,
        });
      }

      async function runSubAgent(
        assignment: PiSubAgentAssignment,
        task: string,
        signal: AbortSignal,
        previous: Message[],
      ) {
        const {id, role, delegationId, stepId} = assignment;
        const remote = options.collaboration?.experts.find(e => e.id === id);
        const startedAt = Date.now();
        const roleInstructions =
          role === 'tool_operator'
            ? '在当前步骤允许的工具中选择并执行命令。依据返回值说明结果与缺口。'
            : role === 'workflow_worker'
              ? '完成当前工作流交付步骤，按实际结果与回执报告。'
              : runtime.prompts[promptByRole[role]].text;
        const instructions = [roleInstructions, assignment.instructions]
          .filter(Boolean)
          .join('\n\n');
        const tools = toolsForRole(
          role,
          [],
          id.startsWith('studio-') && !options.delegation,
        );
        const {available} = tools;
        signal.throwIfAborted();
        const contracts = (remote ? [] : available)
          .map(({name, parameters, executionMode, description}) => ({
            name,
            parameters,
            executionMode,
            description,
          }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const identity = {
          expertId: id,
          role,
          delegationId,
          ...(stepId ? {stepId} : {}),
          toolNames: contracts.map(tool => tool.name),
          configurationDigest:
            remote?.registryHash ??
            createHash('sha256')
              .update(JSON.stringify({id, role, instructions, contracts}))
              .digest('hex'),
        };
        const budgetSnapshot = () =>
          options.runBudget
            ? {remainingBudget: options.runBudget.remaining()}
            : {};
        const start: PiDelegationEvent = {
          ...identity,
          type: 'delegation.start',
          ...budgetSnapshot(),
        };
        await options.recordDelegation?.(start);
        let status: Extract<
          PiDelegationEvent,
          {type: 'delegation.end'}
        >['status'] = 'failed';
        try {
          signal.throwIfAborted();
          if (remote) counters.externalAdvice = true;
          const result = remote
            ? {
                ...(await options.collaboration!.run(
                  id,
                  delegationId,
                  task,
                  signal,
                )),
                turns: [],
                truncated: false,
              }
            : await run({
                role,
                instructions,
                task,
                tools,
                signal,
                previous,
                localMaxSteps: maxExpertSteps,
                delegationId,
              });
          signal.throwIfAborted();
          if (options.delegation && !result.truncated) {
            if (!result.text.trim()) throw new Error('plan_step_output_empty');
            options.validateAssignedResult?.();
          }
          status = result.truncated ? 'truncated' : 'completed';
          return result;
        } catch (error) {
          if (error instanceof PauseRequested) status = 'waiting_input';
          throw error;
        } finally {
          if (signal.aborted) status = 'cancelled';
          const end: PiDelegationEvent = {
            ...identity,
            type: 'delegation.end',
            ...budgetSnapshot(),
            durationMs: Date.now() - startedAt,
            isError: status !== 'completed' && status !== 'waiting_input',
            status,
          };
          try {
            await options.recordDelegation?.(end);
          } catch {
            // Preserve the primary error when delegation telemetry cannot be persisted.
          }
        }
      }

      const roster =
        !allowTools || runtime.stageOnly || options.delegation
          ? []
          : [
              ...(runtime.experts ?? []),
              ...(options.collaboration?.experts ?? []).map(
                ({id, role, instructions}) => ({id, role, instructions}),
              ),
            ];
      const parallel =
        resources.length === 0 &&
        roster.every(({role}) =>
          Object.entries(businessToolsForRole(role)).every(([name, tool]) =>
            canReplayRead(name, tool),
          ),
        );
      const experts = delegationTools(
        roster,
        parallel,
        (assignment, task, signal) =>
          runSubAgent(
            assignment,
            task,
            signal
              ? AbortSignal.any([signal, options.abortSignal])
              : options.abortSignal,
            expertHistory,
          ),
      );

      const outcome = options.delegation
        ? await runSubAgent(
            options.delegation,
            goal,
            options.abortSignal,
            assignedHistory,
          )
        : await run({
            role: 'producer',
            instructions: runtime.stageOnly
              ? ''
              : runtime.prompts.producer.text,
            task: goal,
            tools: toolsForRole('producer', experts),
            signal: options.abortSignal,
            previous: fullHistory,
            localMaxSteps: maxProducerSteps,
          });

      return {
        text: outcome.text,
        turns: outcome.turns,
        ...('contextUsage' in outcome
          ? {
              contextUsage: {
                ...outcome.contextUsage,
                ...(options.delegation?.historyPolicy === 'conversation' &&
                assignedHistory.length / 2 <
                  (options.historyTurnSizes?.length ?? 0)
                  ? {historyTrimmed: true}
                  : {}),
              },
            }
          : {}),
        ...(outcome.truncated ? {truncated: true} : {}),
      };
    },
  };
}
