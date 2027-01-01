import type {StreamFn} from '@/modules/pi/pi-runtime.types.js';
import type {Api, Model} from '@earendil-works/pi-ai';
import type {Storage} from '@earendil-works/pi-durable';
import type {RunIdentityHeaders} from '@/infrastructure/go-business/run-identity.types.js';
import type {DomainExpert} from '@/modules/skill/skill-domains.loader.js';
import type {GatewayOrchestratorLike} from '@/modules/gateway/gateway.types.js';
import type {CreateGatewayModelOptions} from '@/modules/gateway/gateway.types.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';
import {
  createOrchestratorStreamFn,
  piModelFromKey,
} from '@/modules/pi/pi-gateway.adapter.js';
import {
  createScopedPiProducer,
  type ScopedPiProducer,
  type ScopedPiStreamFactoryInput,
} from '@/modules/pi/pi-producer.service.js';
import {
  canvasStageStepId,
  createCanvasWorkflow,
  type CanvasStageRunner,
  type CanvasWorkflow,
} from '@/modules/orchestration/pipelines/canvas-delivery.workflow.js';
import type {
  PromptRegistry,
  PromptSnapshot,
} from '@/infrastructure/observability/prompt-registry.service.js';
import type {
  SkillRegistry,
  SkillWorkspace,
} from '@/modules/skill/skill-definition.loader.js';
import type {PipelineRegistry} from '@/modules/orchestration/pipelines/pipeline-engine.service.js';
import type {ContextCompactorService} from '@/modules/context/context-compactor.service.js';
import type {ToolPolicyService} from '@/modules/tool-calling/tool-policy.service.js';

export type DefaultStreamFactory = (
  identity: RunIdentityHeaders,
  options: CreateGatewayModelOptions | undefined,
  input: ScopedPiStreamFactoryInput,
) => {descriptor: Model<Api>; streamFn: StreamFn};

export interface AgentTeamOptions {
  defaultModel?: string | undefined;
  prompts: PromptRegistry;
  skills: SkillRegistry;
  pipelines: PipelineRegistry;
  toolPolicy?: ToolPolicyService;
  contextCompactor?: ContextCompactorService;
  defaultStreamFactory?: DefaultStreamFactory;
}

export interface ScopedProducerExtraOptions {
  resumeId?: string;
  producerInstructions?: string;
  sharedInstructions?: string;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
  maxOutputTokens?: number;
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
  attachGatewayOrchestrator?(orchestrator: GatewayOrchestratorLike): void;
  attachStorageFactory?(
    factory: (partitionKey: string) => Promise<Storage>,
  ): void;
  runCanvasWorkflow(
    runId: string,
    graph: CanvasWorkflow,
    execute: CanvasStageRunner,
    signal: AbortSignal,
  ): Promise<string>;
  createScopedProducer(
    identity: RunIdentityHeaders,
    prompts: PromptSnapshot,
    modelOptions?: CreateGatewayModelOptions,
    workspace?: SkillWorkspace,
    stageOnly?: boolean,
    experts?: readonly DomainExpert[],
    scopedExtra?: ScopedProducerExtraOptions,
  ): Promise<ScopedPiProducer>;
}

export function createAgentTeam(options: AgentTeamOptions): AgentTeam {
  let gatewayOrchestrator: GatewayOrchestratorLike | undefined;
  let storageFactory: ((partitionKey: string) => Promise<Storage>) | undefined;

  return {
    snapshotPrompts: () => options.prompts.snapshot(),
    attachGatewayOrchestrator(orchestrator: GatewayOrchestratorLike) {
      gatewayOrchestrator = orchestrator;
    },
    attachStorageFactory(factory: (partitionKey: string) => Promise<Storage>) {
      storageFactory = factory;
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
      modelOptions?: CreateGatewayModelOptions,
      workspace?: SkillWorkspace,
      stageOnly?: boolean,
      experts?: readonly DomainExpert[],
      scopedExtra?: ScopedProducerExtraOptions,
    ): Promise<ScopedPiProducer> {
      const modelKey = modelOptions?.modelKey ?? options.defaultModel;
      const orchestrator = gatewayOrchestrator;

      const streamFactory = (input: ScopedPiStreamFactoryInput) => {
        if (options.defaultStreamFactory) {
          return options.defaultStreamFactory(identity, modelOptions, input);
        }
        if (orchestrator) {
          if (!modelKey) {
            throw new Error(
              'Missing modelKey: provide model_key in the run manifest or set GLOWLOOM_AGENT_DEFAULT_MODEL',
            );
          }
          return {
            descriptor: piModelFromKey(modelKey),
            streamFn: createOrchestratorStreamFn(orchestrator, {
              ...(modelOptions?.responseProfile
                ? {
                    responseProfile: modelOptions.responseProfile,
                    ...(modelOptions.reviewLabels
                      ? {reviewLabels: modelOptions.reviewLabels}
                      : {}),
                  }
                : {}),
              identity: {
                actorId: identity.actorId,
                orgId: identity.orgId,
                scopeId: identity.scopeId,
                projectId: identity.projectId,
                ...(identity.sessionId ? {sessionId: identity.sessionId} : {}),
                ...(identity.runId ? {runId: identity.runId} : {}),
              },
              modelKey,
              runId: identity.runId ?? 'ephemeral',
              ...(scopedExtra?.resumeId
                ? {resumeId: scopedExtra.resumeId}
                : {}),
              ...(input.delegationId ? {delegationId: input.delegationId} : {}),
              stepMs: input.stepMs,
              ...(input.chunkMs !== undefined ? {chunkMs: input.chunkMs} : {}),
              ...(input.streaming !== undefined
                ? {streaming: input.streaming}
                : {}),
              ...(scopedExtra?.reasoningEffort
                ? {reasoningEffort: scopedExtra.reasoningEffort}
                : {}),
              ...(scopedExtra?.maxOutputTokens !== undefined
                ? {maxOutputTokens: scopedExtra.maxOutputTokens}
                : {}),
              ...(scopedExtra?.reasoningBudgetTokens !== undefined
                ? {reasoningBudgetTokens: scopedExtra.reasoningBudgetTokens}
                : {}),
              ...(modelOptions?.reserveModelRequest
                ? {
                    reserveModelRequest: modelOptions.reserveModelRequest,
                  }
                : {}),
            }),
          };
        }
        throw new Error('agent_gateway_unavailable');
      };

      return createScopedPiProducer({
        prompts,
        supportsPiTools: modelOptions?.supportsPiTools,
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
        // A fresh Run must only see the re-authorized history assembled by Go and Agent.
        // Never replay old tool frames, task instructions or superseded preferences.
        ...(identity.sessionId
          ? {
              sessionKey: [
                identity.runId ?? identity.sessionId,
                scopedExtra?.resumeId,
              ]
                .filter(Boolean)
                .join(':'),
            }
          : {}),
        ...(storageFactory ? {storageFactory} : {}),
        streamFactory,
      });
    },
  };
}
