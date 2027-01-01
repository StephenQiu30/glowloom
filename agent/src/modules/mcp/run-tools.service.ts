import {
  webEvidence,
  publicResearchTopic,
  allowsResearch,
} from '@/modules/mcp/public-research.helper.js';
import {sceneSurface} from '@/modules/mcp/canvas-node-actions.helper.js';
import {
  bindCanvasImageQuote,
  canvasPromptReference,
  type CanvasTextReference,
} from '@/modules/mcp/canvas-image-quote.helper.js';
import {canvasImagePlanner} from '@/modules/mcp/canvas-image-planner.helper.js';
import {
  canvasTextPlanner,
  canvasContinuationPlanner,
} from '@/modules/mcp/canvas-text-planner.helper.js';
import {
  canvasRequote,
  canvasTextFollowup,
  previousCanvasPin,
} from '@/modules/mcp/canvas-followup.helper.js';
import {bindSegmentReview} from '@/modules/mcp/video-segment.helper.js';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import {
  canonicalToolName,
  findToolByCanonicalName,
  isBillableTool,
} from '@/modules/tool-calling/tool-capability.policy.js';
import type {Logger} from 'pino';
import {referenceRevisionChoice} from '@/modules/tool-calling/reference-revision.policy.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {resolveJsonSchema} from '@/common/json-schema.helper.js';
import {
  allowedInTurn,
  mediaPreferences,
  singleTurnaroundRequest,
  permitsCanvasWrite,
  permitsTurnInput,
  requestsMedia,
  requestedImageFrame,
  requestsCanvasImage,
  requestsCanvasText,
  requestsStudioContinuation,
  resolveTurnLimit,
  studioDraftTitle,
  singleImageLimit,
  turnLimit,
  type ExplicitTurnMode,
} from '@/modules/tool-calling/media-turn.policy.js';
import type {BudgetReservation} from '@/common/run-budget.types.js';
import type {RunIdentityHeaders} from '@/infrastructure/go-business/run-identity.types.js';
import type {
  BusinessMcpConfig,
  MCPClient,
} from '@/infrastructure/go-business/business-mcp.client.js';
import {
  proposalToolInputs,
  type ApprovalTarget,
} from '@/infrastructure/go-business/approval.client.js';
import {
  restoreScene,
  type FrozenSceneSource,
} from '@/modules/tool-calling/canvas-receipt.helper.js';
import type {
  OperationCheckpoint,
  OperationJournal,
} from '@/infrastructure/go-business/operation-receipt.client.js';
import type {AgentRunTracer} from '@/infrastructure/observability/prompt-registry.service.js';
import {RunEvidence} from '@/modules/context/run-evidence.store.js';
import {
  pinnedToolScope,
  type PinnedSkill,
} from '@/modules/skill/skill-definition.loader.js';
import {
  domainToolName,
  domainApprovalTools,
  domainToolInputSchema,
  DomainError,
  domainTools,
  grantsDomainTool,
  type DomainSnapshot,
} from '@/modules/skill/skill-domains.loader.js';
import {
  reserveToolStep,
  wrapMcpToolsetWithHarness,
  canvasReadData,
  type CanvasBridgeOptions,
} from '@/modules/tool-calling/canvas-tool-guard.adapter.js';
import {
  resolveToolEffect,
  isConfirmationTool,
  type ToolPolicyService,
} from '@/modules/tool-calling/tool-policy.service.js';
import type {ToolOrchestratorService} from '@/modules/tool-calling/tool-orchestrator.service.js';
import {observeStepToolExecution} from '@/modules/tool-calling/step-execution.service.js';
import type {
  McpSessionManagerService,
  ActiveMcpSession,
} from '@/modules/mcp/mcp-session.service.js';
import type {McpServiceRegistry} from '@/modules/mcp/mcp-registry.loader.js';

import {
  matchesPinnedSource,
  bindImageReference,
  bindSingleImage,
  resultReferenceTool,
  selectImage,
} from '@/modules/mcp/media-result-reference.helper.js';

interface RunToolOptions {
  canvasId?: string;
  studio?: boolean;
  loadParentScene?: () => Promise<
    {scene: unknown; requote: unknown} | undefined
  >;
  frozenScene?: FrozenSceneSource;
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
  shotProduction?: boolean;
  characterSheet?: boolean;
  characterBatch?: boolean;
  mediaPreferences?: unknown;
  canReviewImage?: boolean;
  clarification?: string;
  turnMode?: ExplicitTurnMode;
  goal?: string;
  input?: Record<string, unknown> | undefined;
  workflow?: boolean;
  authoredFlow?: 'text' | 'canvas-scene' | 'canvas-cards';
  reauthorizeSkills?: (packages: readonly PinnedSkill[]) => Promise<void>;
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
        const advertised = session
          ? findToolByCanonicalName(session.tools, tool.name)?.tool
          : undefined;
        if (advertised) {
          tool.inputSchema = domainToolInputSchema.parse(
            await resolveJsonSchema(advertised.inputSchema),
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
      config.timeoutMs ?? AGENT_RUNTIME_DEFAULTS.mcpDiscoveryTimeoutMs,
    );
  }
  return bindings;
}

function bindApprovalTools(
  tools: Record<string, unknown>,
  options: RunToolOptions,
  reserve: RunToolOptions['reserve'],
) {
  const exposed: Record<string, unknown> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const canonical = canonicalToolName(name);
    if (
      isConfirmationTool(name) ||
      canonical === 'canvas_append_drafts' ||
      canonical === 'script_stage_assets' ||
      canonical === 'canvas_shot_field_propose'
    )
      continue;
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
            'Approval service is unavailable for approval workflows',
            503,
          );
        options.signal.throwIfAborted();
        const {expected_canvas_revision, ...target} =
          proposalToolInputs[canonical].parse(args);
        if (!(await reserve()).allowed)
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
  const scopes = packages.map(pinnedToolScope);
  const available: Record<string, unknown> = {};
  const roles = new Set([
    'producer' as const,
    ...domain.contract.experts.map(expert => expert.role),
  ]);
  for (const role of roles) {
    Object.assign(
      available,
      scopes.reduce(
        (tools, scope) => policy.restrictSkill(tools, scope, role),
        policy.filterTools(discoveredTools, {role}),
      ),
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
  const research =
    !domain &&
    !options.workflow &&
    !explicitlySelected &&
    allowsResearch(options.goal ?? '');
  let consultedWeb = false;
  const segment = domain?.studioContext?.source_segment;
  const draftCanvas =
    !options.workflow &&
    !explicitlySelected &&
    !domain &&
    !hasCanvasReferences &&
    !options.shotProduction &&
    !options.characterSheet &&
    !(
      Array.isArray(options.input?.media_pins) &&
      options.input.media_pins.length
    )
      ? options.canvasId
      : undefined;
  const draftTitle =
    options.studio && draftCanvas
      ? studioDraftTitle(options.goal ?? '')
      : undefined;
  const studioDraft = !!draftTitle;
  const authorLimit = options.clarification
    ? turnLimit(options.clarification) === 'pause'
      ? 'pause'
      : 'draft'
    : resolveTurnLimit(options.turnMode, options.goal ?? '', studioDraft);
  // Only a verified single manuscript from the direct parent can be
  // continued. A bare "continue" never selects a canvas node by position.
  const extending =
    draftCanvas &&
    options.studio &&
    !authorLimit &&
    !options.input?.quote &&
    !options.frozenScene &&
    !requestsMedia(options.goal ?? '') &&
    requestsStudioContinuation(options.goal ?? '');
  const continuation =
    extending && options.loadParentScene
      ? previousCanvasPin((await options.loadParentScene())?.scene, draftCanvas)
      : undefined;
  const textTarget =
    continuation?.canvas_id ??
    (draftCanvas &&
    permitsCanvasWrite(authorLimit) &&
    (authorLimit === 'canvas-draft' || !requestsMedia(options.goal ?? '')) &&
    (studioDraft || requestsCanvasText(options.goal ?? ''))
      ? draftCanvas
      : undefined);
  const originalLimit = continuation
    ? 'canvas-patch'
    : extending
      ? 'draft'
      : textTarget
        ? 'canvas-draft'
        : authorLimit;
  const selection =
    !hasCanvasReferences &&
    !options.shotProduction &&
    !options.characterSheet &&
    !domain &&
    !options.authoredFlow
      ? selectImage(options.goal ?? '', options.input, originalLimit)
      : undefined;
  const single =
    !originalLimit || originalLimit === 'media-only'
      ? singleImageLimit(options.goal ?? '', options.mediaPreferences)
      : undefined;
  const revisionChoice =
    hasCanvasReferences &&
    !domain &&
    !options.workflow &&
    !options.shotProduction &&
    !options.characterSheet &&
    (!originalLimit || originalLimit === 'draft') &&
    !single &&
    !requestsMedia(options.goal ?? '')
      ? referenceRevisionChoice(options.goal ?? '')
      : undefined;
  const limit =
    segment && originalLimit !== 'pause'
      ? 'draft'
      : revisionChoice
        ? 'draft'
        : single &&
            (single.conflict ||
              (single.followFrame && !hasCanvasReferences) ||
              options.shotProduction ||
              options.characterBatch)
          ? 'draft'
          : typeof selection === 'object' && selection.capability === 'review'
            ? 'draft'
            : single ||
                selection ||
                ((options.shotProduction || options.characterSheet) &&
                  !originalLimit)
              ? 'media-only'
              : originalLimit;
  // Keep the selection reader private to the host. The creator's order can
  // only go through the one batch proposal, even in a nested plan step.
  const characterTools = new Set([
    'catalog_models',
    'operation_task',
    'operation_quote',
    'operation_propose',
  ]);
  const shotTools = new Set([
    'catalog_models',
    'operation_task',
    'operation_batch_quote',
    'operation_batch_propose',
  ]);
  const canWriteCanvas = permitsCanvasWrite(limit);
  // A count ceiling hides generic Canvas writes from the model. It does not
  // opt out of the host's single, linked preview. An author ban always wins.
  const linkedCanvas =
    !originalLimit &&
    (!limit || (single && limit === 'media-only')) &&
    options.handOff &&
    !options.workflow &&
    !explicitlySelected &&
    !domain &&
    !selection &&
    !single?.followFrame &&
    !options.shotProduction &&
    !options.characterSheet &&
    !(
      Array.isArray(options.input?.media_pins) &&
      options.input.media_pins.length
    ) &&
    options.config.enableCanvasMcp !== false &&
    options.config.canvasMcpOrigin &&
    requestsCanvasImage(options.goal ?? '')
      ? options.canvasId
      : undefined;
  const linkedFrame =
    linkedCanvas && options.studio
      ? requestedImageFrame(options.goal ?? '', options.mediaPreferences, true)
      : undefined;
  const followup =
    linkedCanvas &&
    !hasCanvasReferences &&
    !options.input?.quote &&
    options.loadParentScene
      ? canvasTextFollowup(options.goal ?? '')
      : undefined;
  let referencedText: CanvasTextReference | undefined;
  let requoteNode: string | undefined;
  const mayLink = () =>
    Boolean(linkedCanvas && (!hasCanvasReferences || referencedText));
  const cardOutput =
    canWriteCanvas &&
    (options.authoredFlow === 'canvas-cards' ||
      domain?.contract.output.type === 'canvas-cards');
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
  // The workflow marks each used package before its first model call. Do not
  // block a run when an unrelated package elsewhere in the catalog changes.
  const active = new Set<PinnedSkill>(explicitlySelected ? packages : []);
  const checkGrants = async () => {
    signal.throwIfAborted();
    if (failedDomainTool) throw failedDomainTool;
    if (domain?.mcpBindings)
      await options.registry.authorize(domain.mcpBindings, projectId);
    if (!domain && active.size) await options.reauthorizeSkills?.([...active]);
    const current = domain && (await options.reauthorize(domain));
    signal.throwIfAborted();
    return current;
  };
  // Refresh the read-only grant once per run on an HTTP deadline. Never
  // reuse a stale pin or retry reservation, execution or billing here.
  let retriedGrant = false;
  const authorize = async () => {
    try {
      return await checkGrants();
    } catch (cause) {
      signal.throwIfAborted();
      if (
        !domain ||
        retriedGrant ||
        !(cause instanceof DOMException) ||
        cause.name !== 'TimeoutError'
      )
        throw cause;
      retriedGrant = true;
      return checkGrants();
    }
  };
  try {
    const current = await authorize();
    const advertisedTools =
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
    const inventory = {
      ...advertisedTools,
      ...(domain?.mcpBindings
        ? await options.registry.discover(
            domain,
            projectId,
            externalClients,
            options.config.timeoutMs ??
              AGENT_RUNTIME_DEFAULTS.mcpDiscoveryTimeoutMs,
          )
        : {}),
    };
    function withinTurn(
      tools: Record<string, unknown>,
      includeReader = false,
      host = false,
    ) {
      return Object.fromEntries(
        Object.entries(tools).filter(([name, tool]) => {
          const canon = canonicalToolName(name);
          return (
            ((canon !== 'web_search' && canon !== 'web_fetch') ||
              (research &&
                resolveToolEffect(tool) === 'read' &&
                Object.hasOwn(advertisedTools, name))) &&
            canon !== 'skill_load_bundle' &&
            canon !== 'media_image_inspect' &&
            (!single ||
              (!canon.startsWith('operation_batch_') &&
                (!host ||
                  (canon !== 'operation_quote' &&
                    canon !== 'operation_propose')))) &&
            (!options.characterSheet ||
              (options.characterBatch ? shotTools : characterTools).has(
                canon,
              )) &&
            (!options.shotProduction ||
              shotTools.has(canon) ||
              (host && canon === 'canvas_selection_read')) &&
            (includeReader || canon !== 'operation_result_reference') &&
            allowedInTurn(name, resolveToolEffect(tool), limit)
          );
        }),
      );
    }
    // Host-only delivery paths consume this restricted set too, never raw discovery.
    const discoveredTools = withinTurn(inventory, false, !!single);
    const internalTools = withinTurn(advertisedTools, false, true);
    if (
      cardOutput &&
      !findToolByCanonicalName(discoveredTools, 'canvas_append_drafts')
    )
      throw new DomainError(
        'domain_dependency_unavailable',
        '画布写回工具尚未就绪。',
      );
    const {tools: scopedTools, missing} = await scopeTools(
      options,
      inventory,
      current,
    );
    const producer = options.policy.filterTools(scopedTools, {
      role: 'producer',
    });
    const writer = continuation ? 'canvas_patch_nodes' : 'canvas_create_scene';
    const hasSceneTools =
      !!goMcpSession &&
      producer[writer] === goMcpSession.tools[writer] &&
      producer.canvas_inspect === goMcpSession.tools.canvas_inspect &&
      resolveToolEffect(producer[writer]) === 'write' &&
      resolveToolEffect(producer.canvas_inspect) === 'read';
    const canStage =
      linkedCanvas &&
      hasSceneTools &&
      findToolByCanonicalName(producer, 'operation_propose') &&
      findToolByCanonicalName(producer, 'operation_quote');
    if (textTarget && !hasSceneTools)
      throw new DomainError(
        'domain_dependency_unavailable',
        continuation
          ? '画布暂时不可写，原稿未更新。'
          : '画布暂时不可写，未创建文字节点。',
      );
    const evidence = new RunEvidence();
    let persistedCanvasScene: Record<string, unknown> | undefined;
    const harnessOptions: CanvasBridgeOptions = {
      // The model may call the tool directly without activating a Skill.
      verifyScene: true,
      ...(options.frozenScene ? {frozenScene: options.frozenScene} : {}),
      checkInput(name, input) {
        if (
          name === 'web_search' &&
          (!research || !publicResearchTopic(options.goal ?? '', input))
        )
          throw new DomainError(
            'domain_access_revoked',
            '仅可检索公开主题词，不能发送项目材料。',
          );
        if (name === 'web_search' || name === 'web_fetch') consultedWeb = true;
        if (
          consultedWeb &&
          resolveToolEffect(
            findToolByCanonicalName(scopedTools, name)?.tool,
          ) !== 'read'
        )
          throw new DomainError(
            'domain_access_revoked',
            '外部资料仅供参考，本轮不可直接修改项目。',
          );
        if (
          name === 'media_reference_inspect' &&
          !selection &&
          !matchesPinnedSource(options.input?.media_pins, input)
        ) {
          throw new DomainError(
            'domain_access_revoked',
            '请先选择本轮可读取的素材版本。',
          );
        }
        if (!permitsTurnInput(limit, name, input))
          throw new DomainError(
            'domain_access_revoked',
            limit === 'canvas-patch'
              ? '本轮只允许更新原节点的文字。'
              : '本轮只允许创建文字草稿。',
          );
      },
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
        if (
          toolName &&
          !(canStage && toolName === 'canvas_create_scene') &&
          !allowedInTurn(
            toolName,
            resolveToolEffect(
              findToolByCanonicalName(scopedTools, toolName)?.tool,
            ),
            limit,
          )
        )
          throw new DomainError(
            'domain_access_revoked',
            '当前指令不允许执行该操作。',
          );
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
          ...(sceneEvent.change
            ? {
                change: sceneEvent.change,
                surface: sceneSurface(
                  sceneEvent.change,
                  sceneEvent.createdNodeIds,
                ),
              }
            : {}),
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
    const supervised = options.supervisor.superviseToolset<
      Record<string, unknown>
    >(
      {
        ...withinTurn(scopedTools, Boolean(selection)),
        ...(canStage
          ? {canvas_create_scene: producer.canvas_create_scene}
          : {}),
      },
      {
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
      },
    );
    const rawTools = wrapMcpToolsetWithHarness(supervised, {
      ...harnessOptions,
      observeResult: async (name, result) => {
        if (name === 'web_search') {
          const items = webEvidence(result);
          if (items?.length)
            await options.emit('web.sources', {
              sources: items.map(({citation, title, url}) => ({
                citation,
                title,
                url,
              })),
            });
        }
        return evidence.observe(name, result);
      },
    });

    const mediaRead =
      limit === 'canvas-draft' ||
      limit === 'canvas-patch' ||
      limit === 'media-only'
        ? undefined
        : limit;
    const approvalTools = bindApprovalTools(
      withinTurn(rawTools),
      options,
      async () => {
        await authorize();
        return options.reserve();
      },
    );
    const baseTools = linkedCanvas
      ? bindCanvasImageQuote(approvalTools, {
          canvasId: linkedCanvas,
          ...(hasCanvasReferences || followup
            ? {
                readReference: () => referencedText,
                requiresReference: hasCanvasReferences,
              }
            : {}),
          runId,
          signal,
          agent: goMcpSession?.canvasAgent,
          onTargetVerified: durationMs => {
            // A completed internal, read-only target check is distinct from a
            // remote review, the MCP write, and subsequent paid generation.
            const name = 'a2a.canvas.resolve-image-target';
            options.logger.info({runId, durationMs}, name);
            options.trace?.recordSpan(name, {metadata: {durationMs, ok: true}});
          },
          inspect: canStage ? rawTools.canvas_inspect : undefined,
          create: canStage ? rawTools.canvas_create_scene : undefined,
          reserveRead: () => reserveToolStep(harnessOptions, 'canvas_inspect'),
          journal: options.journal,
        })
      : approvalTools;
    // Only the host may resolve a historical result from the first-party reader.
    const reader = scopedTools[resultReferenceTool];
    const mayRead =
      !options.workflow &&
      !explicitlySelected &&
      reader ===
        (advertisedTools as Record<string, unknown>)[resultReferenceTool] &&
      resolveToolEffect(reader) === 'read' &&
      resultReferenceTool in
        options.policy.filterTools(
          {[resultReferenceTool]: reader},
          {role: 'producer'},
        );
    const imageReference =
      segment && limit !== 'pause'
        ? bindSegmentReview(
            segment,
            options.input?.media_pins,
            findToolByCanonicalName(baseTools, 'media_reference_inspect')?.tool,
            runId,
            signal,
          )
        : selection
          ? await bindImageReference(
              selection,
              mayRead ? rawTools[resultReferenceTool] : undefined,
              baseTools,
              runId,
              signal,
              options.canReviewImage === true,
            )
          : undefined;
    const effectiveTools = imageReference?.tools ?? baseTools;
    const ceiling: typeof single =
      single && mayLink() && linkedFrame ? linkedFrame : single;
    const exposed = ceiling
      ? bindSingleImage(effectiveTools, ceiling)
      : effectiveTools;
    // A method with no declaration can use the host's matching capabilities.
    // Explicit restrictions intersect. A missing legacy declaration stays empty.
    const forMethod = (
      skill: PinnedSkill,
      tools: Record<string, unknown>,
      sharedRead = false,
    ) => {
      const scope = pinnedToolScope(skill);
      if (scope) return options.policy.restrictSkill(tools, scope, 'producer');
      const media = options.goal && requestsMedia(options.goal);
      // Instructions alone do not grant the project or the private canvas.
      // Only declared companions may supply reads to a combined selection.
      if (!media && !sharedRead) return {};
      const mediaTools = new Set([
        'catalog_models',
        'media_list',
        'media_reference_inspect',
        'subject_list',
        'subject_get',
        'canvas_inspect',
        'operation_quote',
        'operation_propose',
        'operation_batch_quote',
        'operation_batch_propose',
        'operation_task',
      ]);
      return Object.fromEntries(
        Object.entries(tools).filter(([key, t]) =>
          media
            ? mediaTools.has(canonicalToolName(key))
            : allowedInTurn(key, resolveToolEffect(t), 'draft'),
        ),
      );
    };
    // A graph scopes tools independently at each node via PlanCapabilities.
    const selectedMethods =
      explicitlySelected && !domain && !options.authoredFlow;
    const sharedRead =
      selectedMethods &&
      packages.some(skill => pinnedToolScope(skill)?.tools.length);
    const modelTools = selectedMethods
      ? packages.length
        ? packages.reduce(
            (tools, skill) => forMethod(skill, tools, sharedRead),
            exposed,
          )
        : {}
      : {...exposed};
    // Imported methods cannot opt themselves into a tool by naming it. A
    // missing declaration dependency fails before planning or a model call.
    if (selectedMethods) {
      const visible = new Set(
        Object.keys(modelTools).flatMap(name => [
          name,
          canonicalToolName(name),
        ]),
      );
      if (
        packages.some(
          pkg =>
            pkg.imported && pkg.allowedTools.some(name => !visible.has(name)),
        )
      )
        throw new DomainError(
          'domain_dependency_unavailable',
          '所选方法声明的工具未获本轮授权。',
        );
    }
    if (!domain && !limit && !explicitlySelected && options.preferenceTools)
      Object.assign(modelTools, options.preferenceTools);
    const hasCanvasMcpTools = Object.keys(modelTools).some(name => {
      const canon = canonicalToolName(name);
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
      const tools = forMethod(skill, exposed);
      return withReceipts(tools, 'canvas:' + nodeId);
    }
    return {
      authorize,
      async activate(skill: PinnedSkill) {
        active.add(skill);
        await authorize();
      },
      close,
      internalTools,
      discoveredTools,
      modelTools,
      mediaRead,
      single: ceiling,
      ...(options.characterSheet &&
      !options.characterBatch &&
      options.handOff &&
      !options.shotProduction &&
      !options.workflow &&
      !hasCanvasReferences &&
      !domain &&
      !explicitlySelected &&
      limit === 'media-only' &&
      singleTurnaroundRequest(options.goal ?? '')
        ? {
            turnaround:
              mediaPreferences.parse(options.mediaPreferences ?? {}).image ??
              {},
          }
        : {}),
      imageReference,
      revisionChoice,
      limit,
      missing,
      evidence,
      hasCanvasMcpTools,
      linkCanvasText: !!textTarget,
      studioDraftTitle: textTarget ? draftTitle : undefined,
      get linkCanvasImage() {
        return mayLink();
      },
      async previousCanvasReference() {
        if (continuation) return continuation;
        if (!linkedCanvas || !followup || !options.loadParentScene) return;
        const parent = await options.loadParentScene();
        const pin = previousCanvasPin(parent?.scene, linkedCanvas);
        if (!pin || !parent?.requote || followup !== 'verbatim') return pin;
        const draft = canvasRequote(pin, parent.requote);
        requoteNode = draft.image;
        return draft.pin;
      },
      get verbatimPrompt() {
        return followup === 'verbatim' && !!referencedText;
      },
      bindCanvasPrompt(pin: unknown, nodes: unknown) {
        const reference = canvasPromptReference(pin, nodes);
        if (continuation) {
          if (
            reference?.canvasId !== continuation.canvas_id ||
            reference.nodeId !== continuation.node_ids[0] ||
            String(reference.revision) !== continuation.revision ||
            String(reference.commitSeq) !== continuation.commit_seq
          )
            return false;
          referencedText = reference;
          return true;
        }
        if (!linkedCanvas || (!hasCanvasReferences && !followup)) return;
        if (reference?.canvasId === linkedCanvas)
          referencedText = requoteNode
            ? {...reference, requoteNode}
            : reference;
        return !!referencedText;
      },
      forSkill,
      forProducer: (stepId: string): Record<string, unknown> => {
        const offered = withReceipts(modelTools, stepId);
        if (continuation && stepId === 'producer')
          return canvasContinuationPlanner(offered, referencedText);
        if (textTarget && stepId === 'producer')
          return canvasTextPlanner(offered, textTarget, options.goal);
        return mayLink() && stepId === 'producer'
          ? canvasImagePlanner(offered, runId, signal, {
              preference: mediaPreferences.parse(options.mediaPreferences ?? {})
                .image,
              originalText:
                followup === 'verbatim' ? referencedText?.text : undefined,
              frame:
                linkedFrame ??
                single ??
                requestedImageFrame(
                  options.goal ?? '',
                  options.mediaPreferences,
                ),
            })
          : offered;
      },
      availableNames: Object.keys(modelTools),
      get failure() {
        return failedDomainTool;
      },
      async restoreScene(
        operation: OperationCheckpoint & {receiptId?: string},
        announced: boolean,
      ) {
        const source = options.frozenScene;
        const inspect = goMcpSession?.tools.canvas_inspect;
        if (
          !goMcpSession?.readCanvasReceipt ||
          !source ||
          !inspect ||
          !operation.sceneDigest ||
          operation.owner !== 'canvas' ||
          operation.name !== 'create_scene'
        )
          throw new Error('canvas_scene_unconfirmed');
        await authorize();
        const receipt = await goMcpSession.readCanvasReceipt(operation, signal);
        if (operation.receiptId && receipt.receipt_id !== operation.receiptId)
          throw new Error('canvas_scene_unconfirmed');
        const restored = await restoreScene(
          source,
          operation.sceneDigest,
          receipt.result,
          async node_ids => {
            await reserveToolStep(harnessOptions, 'canvas_inspect');
            return canvasReadData(
              await inspect.execute(
                {canvas_id: source.canvas_id, node_ids, include_edges: false},
                {abortSignal: signal},
              ),
            );
          },
        );
        await authorize();
        const payload = {
          ...restored,
          surface: sceneSurface(restored.change, restored.created_node_ids),
        };
        if (!announced) await options.emit('canvas.scene.applied', payload);
        persistedCanvasScene = payload;
        return {receiptId: receipt.receipt_id, count: payload.created_count};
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
