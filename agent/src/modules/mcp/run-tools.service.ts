import {isBillableTool} from '../tool-calling/billable-tool.policy.js';
import type {Logger} from 'pino';
import {AgentError} from '../../common/errors/agent.errors.js';
import {
  forMediaRead,
  mediaReadRequest,
} from '../tool-calling/media-turn.policy.js';
import type {IntentClassification} from '../../common/intent.types.js';
import type {BudgetReservation} from '../../common/run-budget.types.js';
import type {RunIdentityHeaders} from '../../infrastructure/go-business/run-identity.types.js';
import type {
  BusinessMcpConfig,
  MCPClient,
} from '../../infrastructure/go-business/business-mcp.client.js';
import {
  proposalToolInputs,
  type ApprovalTarget,
} from '../../infrastructure/go-business/approval.client.js';
import type {OperationJournal} from '../../infrastructure/go-business/operation-receipt.client.js';
import type {AgentRunTracer} from '../../infrastructure/observability/prompt-registry.service.js';
import {RunEvidence} from '../context/run-evidence.store.js';
import {
  filterToolsByAllowlist,
  skillToolScope,
  type PinnedSkill,
} from '../skill/skill-definition.loader.js';
import {
  domainToolName,
  domainApprovalTools,
  domainToolInputSchema,
  DomainError,
  domainTools,
  grantsDomainTool,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import {
  reserveToolStep,
  wrapMcpToolsetWithHarness,
  type CanvasBridgeOptions,
} from '../tool-calling/canvas-tool-harness.adapter.js';
import {
  resolveToolEffect,
  isConfirmationTool,
  type ToolPolicyService,
} from '../tool-calling/tool-policy.service.js';
import type {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import {observeStepToolExecution} from '../tool-calling/step-execution.service.js';
import type {
  McpSessionManagerService,
  ActiveMcpSession,
} from './mcp-session.service.js';
import type {McpServiceRegistry} from './mcp-registry.loader.js';

interface RunToolOptions {
  identity: RunIdentityHeaders & {runId: string};
  config: BusinessMcpConfig;
  manager: Pick<McpSessionManagerService, 'openGoSession'>;
  registry: Pick<McpServiceRegistry, 'authorize' | 'discover'>;
  logger: Logger;
  policy: ToolPolicyService;
  supervisor: ToolOrchestratorService;
  trace?: AgentRunTracer | undefined;
  signal: AbortSignal;
  domain: DomainSnapshot | undefined;
  packages: readonly PinnedSkill[];
  preferenceTools?: Record<string, unknown>;
  explicitlySelected: boolean;
  hasCanvasReferences: boolean;
  goal?: string;
  reauthorize: (domain: DomainSnapshot) => Promise<DomainSnapshot['contract']>;
  reserve: () => Promise<BudgetReservation>;
  journal: OperationJournal;
  handOff:
    ((target: ApprovalTarget, revision?: number) => Promise<void>) | undefined;
  emit: (name: string, data: Record<string, unknown>) => Promise<void>;
}

// Admission records approved schemas. Execution opens a new session and checks them again.
export async function pinRunTools(
  domain: DomainSnapshot,
  identity: RunToolOptions['identity'],
  config: BusinessMcpConfig,
  manager: RunToolOptions['manager'],
  registry: Pick<McpServiceRegistry, 'pin' | 'pinExternalSchemas'>,
) {
  const internal = domain.contract.tools.filter(
    tool => !tool.server || tool.server === 'glowloom',
  );
  if (internal.length) {
    const session = await manager
      .openGoSession(config, identity)
      .catch((error: unknown) => {
        if (domain.allowPartial && internal.every(tool => tool.optional))
          return undefined;
        throw error;
      });
    try {
      for (const tool of internal) {
        const advertised =
          session?.tools[tool.name] ?? session?.tools['glowloom_' + tool.name];
        if (advertised) {
          tool.inputSchema = domainToolInputSchema.parse(
            await advertised.inputSchema.jsonSchema,
          );
          const advertisedEffect = resolveToolEffect(advertised);
          if (
            advertisedEffect === 'write' &&
            !domain.contract.studioPhrases?.length &&
            !isBillableTool(tool.name) &&
            !domainApprovalTools.has(tool.name)
          ) {
            tool.effect = 'write';
          }
        }
      }
    } finally {
      await session?.close();
    }
  }

  const bindings = await registry.pin(
    domain.contract,
    identity.projectId,
    domain.allowPartial,
  );
  if (bindings) {
    await registry.pinExternalSchemas(
      {...domain, mcpBindings: bindings},
      identity.projectId,
      config.timeoutMs ?? 15_000,
    );
  }
  return bindings;
}

function bindApprovalTools(
  tools: Record<string, unknown>,
  options: RunToolOptions,
) {
  const exposed: Record<string, unknown> = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (isConfirmationTool(name)) continue;
    const canonical = name.replace(/^glowloom_/, '');
    if (
      canonical !== 'operation_propose' &&
      canonical !== 'operation_batch_propose'
    ) {
      exposed[name] = tool;
      continue;
    }
    if (
      !tool ||
      typeof tool !== 'object' ||
      !('execute' in tool) ||
      typeof tool.execute !== 'function'
    )
      continue;
    exposed[name] = {
      ...tool,
      execute: async (args: unknown) => {
        if (!options.handOff)
          throw new AgentError(
            'internal_error',
            'Temporal is unavailable for approval workflows',
            503,
          );
        options.signal.throwIfAborted();
        const {expected_canvas_revision, ...target} =
          proposalToolInputs[canonical].parse(args);
        if (!(await options.reserve()).allowed)
          throw new Error('Tool step budget exhausted');
        options.signal.throwIfAborted();
        await options.handOff(target, expected_canvas_revision);
        return {status: 'queued', ...target};
      },
    };
  }
  return exposed;
}

async function scopeTools(
  options: RunToolOptions,
  discoveredTools: Record<string, unknown>,
  current: DomainSnapshot['contract'] | undefined,
) {
  const {domain, packages, policy} = options;
  if (!domain || !current)
    return {tools: discoveredTools, missing: [] as string[]};
  const declared = packages.some(
    pkg => pkg.runtime || pkg.explicitToolList || pkg.allowedTools.length,
  )
    ? packages.flatMap(pkg => skillToolScope(pkg)?.tools ?? pkg.allowedTools)
    : undefined;
  const available: Record<string, unknown> = {};
  const roles = new Set([
    'producer' as const,
    ...domain.contract.experts.map(expert => expert.role),
  ]);
  for (const role of roles) {
    Object.assign(
      available,
      policy.filterTools(discoveredTools, {
        role,
        ...(declared !== undefined ? {declaredTools: declared} : {}),
      }),
    );
  }
  const scoped = await domainTools(domain, current, available);
  if (scoped.missing.length)
    await options.emit('domain.partial', {missing_tools: scoped.missing});
  return scoped;
}

export type RunTools = Awaited<ReturnType<typeof openRunTools>>;

// MCP resources belong to this run. Close on partial discovery as well as normal completion.
export async function openRunTools(options: RunToolOptions) {
  const {
    identity: mcpIdentity,
    domain,
    packages,
    explicitlySelected,
    signal,
    hasCanvasReferences,
  } = options;
  const {runId, projectId} = mcpIdentity;
  const cardOutput = domain?.contract.output.type === 'canvas-cards';
  const selectionRequired = domain?.contract.scope === 'canvas-selection';
  let failedDomainTool: DomainError | undefined;
  const externalClients: MCPClient[] = [];
  let goMcpSession: ActiveMcpSession | undefined;

  const close = async () => {
    await Promise.allSettled([
      ...(goMcpSession ? [goMcpSession.close()] : []),
      ...externalClients.map(client => client.disconnect()),
    ]);
  };
  const authorize = async () => {
    signal.throwIfAborted();
    if (failedDomainTool) throw failedDomainTool;
    if (domain?.mcpBindings)
      await options.registry.authorize(domain.mcpBindings, projectId);
    const current = domain && (await options.reauthorize(domain));
    signal.throwIfAborted();
    return current;
  };
  try {
    const current = await authorize();
    const internalTools =
      domain &&
      !cardOutput &&
      !selectionRequired &&
      !hasCanvasReferences &&
      !domain.contract.tools.some(
        tool =>
          !tool.server ||
          tool.server === 'glowloom' ||
          tool.server === 'canvas',
      )
        ? {}
        : await options.manager
            .openGoSession(options.config, mcpIdentity)
            .then(session => {
              goMcpSession = session;
              return session.tools;
            })
            .catch(error => {
              options.logger.warn(
                {
                  runId,
                  err: error instanceof Error ? error.message : String(error),
                },
                'Go MCP tool discovery unavailable',
              );
              return {};
            });
    const discoveredTools = {
      ...internalTools,
      ...(domain?.mcpBindings
        ? await options.registry.discover(
            domain,
            projectId,
            externalClients,
            options.config.timeoutMs ?? 15_000,
          )
        : {}),
    };
    if (
      cardOutput &&
      !Object.keys(discoveredTools).some(
        name => name.replace(/^glowloom_/, '') === 'canvas_append_drafts',
      )
    )
      throw new DomainError(
        'domain_dependency_unavailable',
        '画布写回工具尚未就绪。',
      );
    const {tools: scopedTools, missing} = await scopeTools(
      options,
      discoveredTools,
      current,
    );
    const evidence = new RunEvidence();
    let persistedCanvasScene: Record<string, unknown> | undefined;
    const harnessOptions: CanvasBridgeOptions = {
      // The model may call the tool directly without activating a Skill.
      verifyScene: true,
      runId,
      ...(domain
        ? {
            onToolFailure: async (name: string, error?: unknown) => {
              if (error instanceof DomainError) throw error;
              const dependency = domain.contract.tools.find(
                tool => domainToolName(tool) === name,
              );
              if (
                !dependency?.optional ||
                dependency.effect !== 'read' ||
                !domain.allowPartial
              ) {
                failedDomainTool = new DomainError(
                  'domain_dependency_unavailable',
                  `The domain tool did not return a completed receipt: ${name}`,
                );
                throw failedDomainTool;
              }
              if (!missing.includes(name)) {
                missing.push(name);
                await options.emit('domain.partial', {
                  missing_tools: [...missing],
                  reason: 'tool_failed',
                });
              }
            },
          }
        : {}),
      reserveToolStep: async toolName => {
        const latest = await authorize();
        if (domain && latest && toolName) {
          if (missing.includes(toolName))
            throw new DomainError(
              'domain_dependency_unavailable',
              'Domain tool unavailable for this run',
            );
          const required = domain.contract.tools.find(
            item => domainToolName(item) === toolName,
          );
          if (!required || !grantsDomainTool(latest, required))
            throw new DomainError(
              'domain_access_revoked',
              'Domain tool grant changed',
            );
        }
        const budget = await options.reserve();
        signal.throwIfAborted();
        return budget;
      },
      signal,
      onTaskProgress: async progress => {
        await options.emit('task.progress', {
          root_run_id: runId,
          ...progress,
        });
      },
      onCanvasSceneApplied: async sceneEvent => {
        const payload: Record<string, unknown> = {
          canvas_id: sceneEvent.canvasId,
          ...(sceneEvent.focusNodeId
            ? {focus_node_id: sceneEvent.focusNodeId}
            : {}),
          created_node_ids: sceneEvent.createdNodeIds,
          created_count: sceneEvent.createdCount,
          ...(sceneEvent.revision !== undefined
            ? {revision: sceneEvent.revision}
            : {}),
          ...(sceneEvent.bounds ? {bounds: sceneEvent.bounds} : {}),
        };
        await options.emit('canvas.scene.applied', payload);
        persistedCanvasScene = payload;
      },
    };
    // Retry only transport calls. Domain failure and evidence are evaluated once.
    const supervised = options.supervisor.superviseToolset(scopedTools, {
      signal,
      beforeRetry: name => reserveToolStep(harnessOptions, name),
      onTelemetry: telemetry => {
        options.trace?.recordSpan(`tool.${telemetry.toolName}`, {
          metadata: {
            effect: telemetry.effect,
            durationMs: telemetry.durationMs,
            retryCount: telemetry.retryCount,
            ok: telemetry.ok,
            ...(telemetry.errorCategory
              ? {errorCategory: telemetry.errorCategory}
              : {}),
          },
        });
      },
    });
    const rawTools = wrapMcpToolsetWithHarness(supervised, {
      ...harnessOptions,
      observeResult: (name, result) => evidence.observe(name, result),
    });

    const mediaRead =
      !domain && options.goal ? mediaReadRequest(options.goal) : undefined;
    const approved = bindApprovalTools(rawTools, options);
    const exposed = mediaRead ? forMediaRead(approved, mediaRead) : approved;
    const modelTools =
      explicitlySelected && !domain
        ? filterToolsByAllowlist(
            exposed,
            packages.flatMap(pkg => pkg.allowedTools),
          )
        : {...exposed};
    if (!domain && !mediaRead && options.preferenceTools)
      Object.assign(modelTools, options.preferenceTools);
    const hasCanvasMcpTools = Object.keys(modelTools).some(name => {
      const canon = name.replace(/^glowloom_/, '');
      return (
        canon === 'canvas_get' ||
        canon === 'canvas_inspect' ||
        canon === 'canvas_create_scene'
      );
    });

    function withReceipts(tools: Record<string, unknown>, stepId: string) {
      return observeStepToolExecution(tools, {
        planId: 'pi:run',
        version: 1,
        stepId,
        journal: options.journal,
      }).tools;
    }
    function forSkill(skill: PinnedSkill, nodeId: string) {
      const tools = options.policy.restrictSkill(
        exposed,
        skillToolScope(skill) ?? {tools: skill.allowedTools, readOnly: false},
        'producer',
      );
      return withReceipts(tools, 'canvas:' + nodeId);
    }
    function forTurn(intentClassification: IntentClassification | undefined) {
      const prunedToolset =
        intentClassification && !mediaRead
          ? options.supervisor.pruneToolsForIntent(
              modelTools,
              intentClassification,
            )
          : {
              tools: modelTools,
              totalBefore: Object.keys(modelTools).length,
              totalAfter: Object.keys(modelTools).length,
              prunedCount: 0,
            };
      return {
        exposedCount: prunedToolset.totalAfter,
        prunedCount: prunedToolset.prunedCount,
        forProducer: (stepId: string) =>
          withReceipts(prunedToolset.tools, stepId),
        forPlan: () => modelTools,
      };
    }
    return {
      authorize,
      close,
      internalTools,
      discoveredTools,
      modelTools,
      mediaRead,
      missing,
      evidence,
      hasCanvasMcpTools,
      forSkill,
      forTurn,
      availableNames: Object.keys(modelTools),
      get failure() {
        return failedDomainTool;
      },
      get scene() {
        return persistedCanvasScene;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
