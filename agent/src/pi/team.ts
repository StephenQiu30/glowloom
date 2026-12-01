import type { DomainExpert } from '../skills/domains.js';
import { Mastra } from '@mastra/core';
import { createScopedPiProducer, type ScopedPiProducer } from './producer.js';
import {
  canvasStageStepId,
  createCanvasWorkflow,
  type CanvasStageRunner,
  type CanvasWorkflow,
} from '../mastra/canvas-workflow.js';
import type { PostgresStore } from '@mastra/pg';
import {
  createGatewayModel,
  type CreateGatewayModelOptions,
  type GatewayProviderConfig,
  type RunIdentityHeaders,
} from '../business/gateway-provider.js';
import type {
  PromptRegistry,
  PromptSnapshot,
} from '../observability/langfuse.js';
import type { SkillRegistry } from '../skills/loader.js';
import type { Workspace } from '@mastra/core/workspace';
import {
  createDynamicPipelineWorkflow,
  type PipelineRegistry,
  type DynamicStageExecutor,
} from '../mastra/pipeline-engine.js';
import { creativeDeliveryWorkflow } from '../mastra/workflows.js';

export interface AgentTeamOptions {
  storage?: PostgresStore;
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
  mastra: Mastra;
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
    workspace?: Workspace,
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

  const dynamicPipelineWorkflow = options.pipelineStageExecutor
    ? createDynamicPipelineWorkflow({
        pipelines: options.pipelines,
        skills: options.skills,
        prompts: options.prompts,
        stageExecutor: options.pipelineStageExecutor,
      })
    : undefined;
  const workflows = {
    creativeDeliveryWorkflow,
    ...(dynamicPipelineWorkflow ? { dynamicPipelineWorkflow } : {}),
  };

  const mastra = new Mastra({
    workflows,
    ...(options.storage ? { storage: options.storage } : {}),
  });

  return {
    mastra,
    snapshotPrompts: () => options.prompts.snapshot(),
    async runCanvasWorkflow(runId, graph, execute, signal) {
      const workflow = createCanvasWorkflow(graph, execute);
      // The closure is scoped to this invocation. The registered workflow
      // definitions and unrelated agents cannot observe its tools or skills.
      workflow.__registerMastra(mastra);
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
      workspace?: Workspace,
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
