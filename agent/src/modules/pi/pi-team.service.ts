import type {RunIdentityHeaders} from '../../infrastructure/go-business/run-identity.types.js';
import type {DomainExpert} from '../skill/skill-domains.loader.js';
import type {GatewayOrchestratorService} from '../gateway/gateway-orchestrator.service.js';
import type {ReasoningEffort} from '../reasoning/reasoning.types.js';
import {
  createOrchestratorStreamFn,
  piModelFromKey,
} from './pi-gateway.adapter.js';
import {
  createScopedPiProducer,
  type ScopedPiProducer,
} from './pi-producer.service.js';
import {
  canvasStageStepId,
  createCanvasWorkflow,
  type CanvasStageRunner,
  type CanvasWorkflow,
} from '../orchestration/pipelines/canvas-delivery.workflow.js';
import {
  createGatewayModel,
  type CreateGatewayModelOptions,
  type GatewayProviderConfig,
} from '../gateway/business-gateway.provider.js';
import type {
  PromptRegistry,
  PromptSnapshot,
} from '../../infrastructure/observability/prompt-registry.service.js';
import type {
  SkillRegistry,
  SkillWorkspace,
} from '../skill/skill-definition.loader.js';
import type {
  PipelineRegistry,
  DynamicStageExecutor,
} from '../orchestration/pipelines/pipeline-engine.service.js';
import type {ContextCompactorService} from '../context/context-compactor.service.js';
import type {ToolPolicyService} from '../tool-calling/tool-policy.service.js';

export interface AgentTeamOptions {
  gatewayConfig: GatewayProviderConfig;
  prompts: PromptRegistry;
  skills: SkillRegistry;
  pipelines: PipelineRegistry;
  pipelineStageExecutor?: DynamicStageExecutor;
  toolPolicy?: ToolPolicyService;
  contextCompactor?: ContextCompactorService;
  defaultModelFactory?: (
    identity: RunIdentityHeaders,
    options?: CreateGatewayModelOptions | string,
  ) => ReturnType<typeof createGatewayModel>;
}

export interface ScopedProducerExtraOptions {
  producerInstructions?: string;
  sharedInstructions?: string;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
}

export class CanvasNodeExecutionError extends Error {
  constructor(
    readonly nodeId: string,
    cause: Error,
  ) {
    super('Canvas workflow node failed', {cause});
  }
}

export interface AgentTeam {
  snapshotPrompts(): Promise<PromptSnapshot>;
  attachGatewayOrchestrator?(orchestrator: GatewayOrchestratorService): void;
  runCanvasWorkflow(
    runId: string,
    graph: CanvasWorkflow,
    execute: CanvasStageRunner,
    signal: AbortSignal,
  ): Promise<string>;
  createScopedProducer(
    identity: RunIdentityHeaders,
    prompts: PromptSnapshot,
    modelOptions?: CreateGatewayModelOptions | string,
    extraInstructions?: string,
    workspace?: SkillWorkspace,
    stageOnly?: boolean,
    experts?: readonly DomainExpert[],
    scopedExtra?: ScopedProducerExtraOptions,
  ): Promise<ScopedPiProducer>;
}

export function createAgentTeam(options: AgentTeamOptions): AgentTeam {
  let gatewayOrchestrator: GatewayOrchestratorService | undefined;

  const modelFactory =
    options.defaultModelFactory ??
    ((
      identity: RunIdentityHeaders,
      modelOptions?: CreateGatewayModelOptions | string,
    ) => createGatewayModel(options.gatewayConfig, identity, modelOptions));

  return {
    snapshotPrompts: () => options.prompts.snapshot(),
    attachGatewayOrchestrator(orchestrator: GatewayOrchestratorService) {
      gatewayOrchestrator = orchestrator;
    },
    async runCanvasWorkflow(runId, graph, execute, signal) {
      const workflow = createCanvasWorkflow(graph, execute);
      const run = await workflow.createRun({runId});
      const cancel = () => {
        void run.cancel().catch(() => undefined);
      };
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, {once: true});
      try {
        const outcome = await run.start({inputData: {runId}});
        signal.throwIfAborted();
        if (outcome.status === 'failed') {
          const node = graph.nodes.find(
            ({id}) => outcome.steps[canvasStageStepId(id)]?.status === 'failed',
          );
          if (node) throw new CanvasNodeExecutionError(node.id, outcome.error);
        }
        if (outcome.status !== 'success') {
          throw new Error(`Canvas workflow ended with ${outcome.status}`);
        }
        return outcome.result.results
          .map(result => `## ${result.title}\n\n${result.text}`)
          .join('\n\n');
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    async createScopedProducer(
      identity: RunIdentityHeaders,
      prompts: PromptSnapshot,
      modelOptions?: CreateGatewayModelOptions | string,
      extraInstructions?: string,
      workspace?: SkillWorkspace,
      stageOnly?: boolean,
      experts?: readonly DomainExpert[],
      scopedExtra?: ScopedProducerExtraOptions,
    ): Promise<ScopedPiProducer> {
      const normalizedModelOptions: CreateGatewayModelOptions =
        typeof modelOptions === 'string'
          ? {modelKey: modelOptions}
          : (modelOptions ?? {});
      const modelKey =
        normalizedModelOptions.modelKey ?? options.gatewayConfig.defaultModel;
      const useOrchestrator = Boolean(
        gatewayOrchestrator &&
        !options.defaultModelFactory &&
        process.env.GLOWLOOM_PI_USE_ORCHESTRATOR !== 'false',
      );
      const orchestrator = gatewayOrchestrator;

      return createScopedPiProducer({
        model: modelFactory(identity, modelOptions),
        prompts,
        extraInstructions,
        ...(scopedExtra?.producerInstructions !== undefined
          ? {producerInstructions: scopedExtra.producerInstructions}
          : {}),
        ...(scopedExtra?.sharedInstructions !== undefined
          ? {sharedInstructions: scopedExtra.sharedInstructions}
          : {}),
        workspace,
        stageOnly,
        experts,
        ...(options.toolPolicy ? {toolPolicy: options.toolPolicy} : {}),
        ...(options.contextCompactor
          ? {contextCompactor: options.contextCompactor}
          : {}),
        ...(useOrchestrator && orchestrator
          ? {
              customStreamFactory: ({
                stepMs,
                chunkMs,
                streaming,
                delegationId,
              }) => ({
                descriptor: piModelFromKey(modelKey),
                streamFn: createOrchestratorStreamFn(orchestrator, {
                  identity: {
                    actorId: identity.actorId,
                    orgId: identity.orgId,
                    scopeId: identity.scopeId,
                    projectId: identity.projectId,
                    ...(identity.sessionId
                      ? {sessionId: identity.sessionId}
                      : {}),
                    ...(identity.runId ? {runId: identity.runId} : {}),
                  },
                  modelKey,
                  runId: identity.runId ?? 'ephemeral',
                  ...(delegationId ? {delegationId} : {}),
                  stepMs,
                  ...(chunkMs !== undefined ? {chunkMs} : {}),
                  ...(streaming !== undefined ? {streaming} : {}),
                  ...(scopedExtra?.reasoningEffort
                    ? {reasoningEffort: scopedExtra.reasoningEffort}
                    : {}),
                  ...(scopedExtra?.reasoningBudgetTokens !== undefined
                    ? {
                        reasoningBudgetTokens:
                          scopedExtra.reasoningBudgetTokens,
                      }
                    : {}),
                  ...(normalizedModelOptions.reserveModelRequest
                    ? {
                        reserveModelRequest:
                          normalizedModelOptions.reserveModelRequest,
                      }
                    : {}),
                }),
              }),
            }
          : {}),
      });
    },
  };
}
