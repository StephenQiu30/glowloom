import type { DomainExpert } from '../skill/skill-domains.loader.js';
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
  type RunIdentityHeaders,
} from '../gateway/business-gateway.provider.js';
import type {
  PromptRegistry,
  PromptSnapshot,
} from '../../infrastructure/observability/langfuse.service.js';
import type {
  SkillRegistry,
  SkillWorkspace,
} from '../skill/skill-definition.loader.js';
import type {
  PipelineRegistry,
  DynamicStageExecutor,
} from '../orchestration/pipelines/pipeline-engine.service.js';

export interface AgentTeamOptions {
  gatewayConfig: GatewayProviderConfig;
  prompts: PromptRegistry;
  skills: SkillRegistry;
  pipelines: PipelineRegistry;
  pipelineStageExecutor?: DynamicStageExecutor;
  defaultModelFactory?: (
    identity: RunIdentityHeaders,
    options?: CreateGatewayModelOptions | string,
  ) => ReturnType<typeof createGatewayModel>;
}

export class CanvasNodeExecutionError extends Error {
  constructor(
    readonly nodeId: string,
    cause: Error,
  ) {
    super('Canvas workflow node failed', { cause });
  }
}

export interface AgentTeam {
  snapshotPrompts(): Promise<PromptSnapshot>;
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
  ): Promise<ScopedPiProducer>;
}

export function createAgentTeam(options: AgentTeamOptions): AgentTeam {
  const modelFactory =
    options.defaultModelFactory ??
    ((
      identity: RunIdentityHeaders,
      modelOptions?: CreateGatewayModelOptions | string,
    ) => createGatewayModel(options.gatewayConfig, identity, modelOptions));

  return {
    snapshotPrompts: () => options.prompts.snapshot(),
    async runCanvasWorkflow(runId, graph, execute, signal) {
      const workflow = createCanvasWorkflow(graph, execute);
      const run = await workflow.createRun({ runId });
      const cancel = () => {
        void run.cancel().catch(() => undefined);
      };
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const outcome = await run.start({ inputData: { runId } });
        signal.throwIfAborted();
        if (outcome.status === 'failed') {
          const node = graph.nodes.find(
            ({ id }) =>
              outcome.steps[canvasStageStepId(id)]?.status === 'failed',
          );
          if (node) throw new CanvasNodeExecutionError(node.id, outcome.error);
        }
        if (outcome.status !== 'success') {
          throw new Error(`Canvas workflow ended with ${outcome.status}`);
        }
        return outcome.result.results
          .map((result) => `## ${result.title}\n\n${result.text}`)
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
    ): Promise<ScopedPiProducer> {
      return createScopedPiProducer({
        model: modelFactory(identity, modelOptions),
        prompts,
        extraInstructions,
        workspace,
        stageOnly,
        experts,
      });
    },
  };
}
