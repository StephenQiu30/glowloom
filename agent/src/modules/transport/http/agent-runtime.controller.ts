import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type {FastifyReply, FastifyRequest} from 'fastify';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {AgentHttpExceptionFilter} from '@/common/errors/http-exception.filter.js';
import {ServiceAuthGuard} from '@/common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '@/common/interceptors/trace-context.interceptor.js';
import {AGENT_APPLICATION_TOKEN} from '@/common/injection.tokens.js';
import {getTraceContext} from '@/infrastructure/observability/trace-context.store.js';
import {
  interactionScope,
  responseSchema,
} from '@/modules/hitl/hitl-interaction.helper.js';
import {
  runInputSchema,
  runInputTargetSchema,
} from '@/modules/session/run-input.types.js';
import type {
  AgentApplication,
  Identity,
  RunEvent,
} from '@/modules/session/session.types.js';
import {DIRECT_CREATION_ADMISSION} from '@/modules/gateway/gateway.types.js';
import {
  DirectCreationAction,
  type DirectCreationActionValue,
  type DirectCreationAdmission,
} from '@/infrastructure/go-business/business-http.client.js';

const historyQuerySchema = z.strictObject({
  actor_id: z.uuid(),
  org_id: z.uuid(),
  scope_id: z.uuid(),
  limit: z
    .string()
    .regex(/^[1-9]\d?$/)
    .transform(Number)
    .pipe(z.number().max(50))
    .optional(),
  cursor: z.uuid().optional(),
});

const identitySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
});

const createSessionBodySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
  request_id: z.string().trim().default(''),
  title: z.string().optional(),
  canvas_id: z.string().trim().optional(),
});

const updateSessionBodySchema = identitySchema
  .extend({
    action: z.enum(['pin', 'unpin', 'rename', 'delete']).optional(),
    title: z
      .string()
      .trim()
      .min(1)
      .refine(value => Array.from(value).length <= 240)
      .optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    verified_operation_count: z.int().nonnegative().optional(),
  })
  .refine(({action, title, pinned, archived}) => {
    // Keep explicit field patches for internal clients. Never silently ignore an action.
    if (!action)
      return (
        title !== undefined || pinned !== undefined || archived !== undefined
      );
    return (
      pinned === undefined &&
      archived === undefined &&
      (action === 'rename') === (title !== undefined)
    );
  });

const operationReceiptSchema = z.strictObject({
  actor_id: z.uuid(),
  org_id: z.uuid(),
  scope_id: z.uuid(),
  project_id: z.uuid(),
  session_id: z.uuid().optional(),
  operation_id: z.uuid(),
  creation_type: z.enum([
    'image',
    'video',
    'music',
    'audio',
    'avatar',
    'motion',
  ]),
  accepted_at: z.iso.datetime({offset: true}),
  title: z.string().trim().min(1).max(240),
});

const startRunBodySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
  request_id: z.string().trim().default(''),
  goal: z.string().default(''),
  manifest: z.record(z.string(), z.unknown()).default({}),
  input: z.record(z.string(), z.unknown()).optional(),
  content_hash: z.string().optional(),
  retry_of_run_id: z.string().optional(),
  expected_execution_revision: z.coerce.number().int().default(0),
  budget_micros: z.coerce.number().int().optional(),
});

const applyDecisionBodySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
  decision_id: z.string().trim().default(''),
  authorization_revision: z.coerce.number().int().default(0),
  action: z.string().trim().default(''),
  payload: z.record(z.string(), z.unknown()).default({}),
});

const submitRunInputBodySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
  attempt: z.string().trim().min(1),
  request_id: z.string().trim().min(1),
  mode: z.string().trim().min(1),
  content: z.string(),
  replay_only: z.boolean().optional(),
});

const withdrawRunInputBodySchema = submitRunInputBodySchema
  .omit({mode: true, content: true})
  .strict();

const respondInteractionBodySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
  interaction_id: z.string().trim().min(1),
  decision_id: z.string().trim().min(1),
  action: z.string().trim().min(1),
  answer: z.string().optional(),
  omit_step_ids: z.array(z.string()).optional(),
});

const upsertPreferenceBodySchema = z.object({
  actor_id: z.string().trim().min(1),
  project_id: z.string().trim().min(1),
  org_id: z.string().trim().optional(),
  scope_id: z.string().trim().optional(),
  scope: z.enum(['actor', 'project']),
  pref_key: z.string().min(1),
  pref_value: z.string(),
  expected_id: z.string().optional(),
  expected_updated_at: z.string().optional(),
  create_only: z.boolean().optional(),
  source_run_id: z.string().optional(),
});

const directCreationBodySchema = z.object({
  action: z.union([z.number().int(), z.string().min(1)]),
  actor: z.object({
    identity: identitySchema,
    session_id: z.string().trim().min(1),
    credential_epoch: z.coerce.number().int().default(0),
    platform_epoch: z.coerce.number().int().default(0),
    platform_role: z.string().default(''),
    role: z.string().default(''),
  }),
  idempotency_key: z.string().min(1).max(160),
  operation_id: z.string().default(''),
  excluded_operation_ids: z.array(z.string()).default([]),
  quote_items_json: z.string().optional(),
  quote_items: z.unknown().optional(),
});

function parseIdentityFromQuery(query: Record<string, unknown>): Identity {
  const parsed = identitySchema.safeParse({
    actor_id: query['actor_id'],
    project_id: query['project_id'],
    org_id: query['org_id'],
    scope_id: query['scope_id'],
  });
  if (!parsed.success) {
    throw new AgentError(
      'invalid_request',
      'actor_id and project_id are required',
      400,
    );
  }
  return {
    actorId: parsed.data.actor_id,
    projectId: parsed.data.project_id,
    ...(parsed.data.org_id ? {orgId: parsed.data.org_id} : {}),
    ...(parsed.data.scope_id ? {scopeId: parsed.data.scope_id} : {}),
  };
}

function toIdentity(raw: {
  actor_id: string;
  project_id: string;
  org_id?: string | undefined;
  scope_id?: string | undefined;
}): Identity {
  return {
    actorId: raw.actor_id,
    projectId: raw.project_id,
    ...(raw.org_id ? {orgId: raw.org_id} : {}),
    ...(raw.scope_id ? {scopeId: raw.scope_id} : {}),
  };
}

function parseOptionalLimit(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

function formatSseFrame(event: RunEvent): string {
  const lines: string[] = [];
  if (event.id) lines.push(`id: ${event.id}`);
  lines.push(`event: ${event.event}`);
  lines.push(`data: ${JSON.stringify(event.data)}`);
  return `${lines.join('\n')}\n\n`;
}

const directCreationActionMap: Record<string, DirectCreationActionValue> = {
  DIRECT_CREATION_ACTION_QUOTE: DirectCreationAction.QUOTE,
  DIRECT_CREATION_ACTION_CONFIRM: DirectCreationAction.CONFIRM,
  DIRECT_CREATION_ACTION_BATCH_QUOTE: DirectCreationAction.BATCH_QUOTE,
  DIRECT_CREATION_ACTION_BATCH_CONFIRM: DirectCreationAction.BATCH_CONFIRM,
  quote: DirectCreationAction.QUOTE,
  confirm: DirectCreationAction.CONFIRM,
  batch_quote: DirectCreationAction.BATCH_QUOTE,
  batch_confirm: DirectCreationAction.BATCH_CONFIRM,
};

/**
 * Native Fastify 5 HTTP + SSE controller for the Glowloom Agent Runtime.
 * Replaces gRPC AgentRuntime with direct JSON + Server-Sent Events endpoints
 * aligned with Go Backend's `runtimeclient`.
 */
@Controller('/internal/agent')
@UseGuards(ServiceAuthGuard)
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentHttpExceptionFilter)
export class AgentRuntimeHttpController {
  constructor(
    @Inject(AGENT_APPLICATION_TOKEN)
    private readonly service: AgentApplication,
    @Optional()
    @Inject(DIRECT_CREATION_ADMISSION)
    private readonly directCreation?: DirectCreationAdmission,
  ) {}

  @Get('/skills')
  async listBuiltinSkills(@Query('project_id') projectId?: string) {
    if (projectId && !z.uuid().safeParse(projectId).success) {
      throw new AgentError('invalid_request', 'Invalid project_id', 400);
    }
    const skills = await this.service.listBuiltinSkills(projectId || undefined);
    return {
      skills: skills.map(skill => ({
        name: skill.name,
        title: skill.title,
        description: skill.description,
        digest: skill.digest,
        version: skill.version ?? '',
        preview_image: skill.preview_image ?? '',
        generation_kind: skill.generation_kind ?? '',
        scope: skill.scope ?? '',
        delivery_kind: skill.delivery_kind ?? '',
        delivery_kinds: skill.delivery_kinds ?? [],
        required_input: skill.required_input ?? '',
        delivery_count: skill.delivery_count ?? 0,
        delivery_shape: skill.delivery_shape ?? '',
        flow_eligible: skill.flow_eligible ?? false,
        entries: skill.entries ?? [],
        role: skill.role ?? '',
        reasoning_effort: skill.reasoning_effort ?? '',
        source_kind: skill.source_kind ?? 'builtin',
      })),
    };
  }

  @Post('/sessions')
  @HttpCode(201)
  async createSession(@Body() body: unknown) {
    const parsed = createSessionBodySchema.parse(body);
    return this.service.createSession({
      identity: toIdentity(parsed),
      requestId: parsed.request_id,
      title: parsed.title || 'Untitled',
      ...(parsed.canvas_id ? {canvasId: parsed.canvas_id} : {}),
    });
  }

  @Get('/session-history')
  async listHistory(@Query() query: Record<string, unknown>) {
    const parsed = historyQuerySchema.safeParse(query);
    if (!parsed.success)
      throw new AgentError(
        'invalid_request',
        'Invalid history scope or page',
        400,
      );
    const {actor_id, org_id, scope_id, limit, cursor} = parsed.data;
    return this.service.listHistory(
      {actorId: actor_id, orgId: org_id, scopeId: scope_id},
      limit,
      cursor,
    );
  }

  @Get('/sessions')
  async listSessions(@Query() query: Record<string, unknown>) {
    const identity = parseIdentityFromQuery(query);
    return this.service.listSessions(
      identity,
      parseOptionalLimit(query['limit']),
      typeof query['cursor'] === 'string' ? query['cursor'] : undefined,
    );
  }

  @Get('/sessions/:sid')
  async getSession(
    @Param('sid') sessionId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.getSession(identity, sessionId);
  }

  @Patch('/sessions/:sid')
  async updateSession(@Param('sid') sessionId: string, @Body() body: unknown) {
    const parsed = updateSessionBodySchema.safeParse(body);
    if (!parsed.success)
      throw new AgentError('invalid_request', 'Invalid session action');
    const {action, title, pinned, archived} = parsed.data;
    return this.service.updateSession({
      identity: toIdentity(parsed.data),
      sessionId,
      ...(title !== undefined ? {title} : {}),
      ...(action === 'pin' || action === 'unpin'
        ? {pinned: action === 'pin'}
        : pinned !== undefined
          ? {pinned}
          : {}),
      ...(action === 'delete'
        ? {
            archived: true,
            verifiedOperationCount: parsed.data.verified_operation_count ?? 0,
          }
        : archived !== undefined
          ? {archived}
          : {}),
    });
  }

  @Post('/sessions/:sid/runs')
  @HttpCode(202)
  async startRun(
    @Param('sid') sessionId: string,
    @Headers('traceparent') headerTraceparent: string | undefined,
    @Body() body: unknown,
  ) {
    const parsed = startRunBodySchema.parse(body);
    const traceparent = getTraceContext()?.traceparent ?? headerTraceparent;
    return this.service.startRun({
      identity: toIdentity(parsed),
      sessionId,
      requestId: parsed.request_id,
      goal: parsed.goal,
      manifest: parsed.manifest,
      ...(parsed.input ? {input: parsed.input} : {}),
      ...(parsed.content_hash ? {contentHash: parsed.content_hash} : {}),
      ...(parsed.retry_of_run_id ? {retryOfRunId: parsed.retry_of_run_id} : {}),
      expectedExecutionRevision: parsed.expected_execution_revision,
      ...(parsed.budget_micros !== undefined
        ? {budgetMicros: parsed.budget_micros}
        : {}),
      ...(traceparent ? {traceparent} : {}),
    });
  }

  @Post('/conversation-operations')
  @HttpCode(200)
  async attachOperation(@Body() body: unknown) {
    const receipt = operationReceiptSchema.parse(body);
    if (!this.service.attachOperation)
      throw new AgentError('unavailable', 'Conversation history unavailable');
    return this.service.attachOperation({
      identity: toIdentity(receipt),
      ...(receipt.session_id ? {sessionId: receipt.session_id} : {}),
      operationId: receipt.operation_id,
      creationType: receipt.creation_type,
      acceptedAt: receipt.accepted_at,
      title: receipt.title,
    });
  }

  @Get('/sessions/:sid/operation-ids')
  async listOperationIds(
    @Param('sid') sessionId: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (!this.service.listOperationIds)
      throw new AgentError('unavailable', 'Conversation history unavailable');
    return this.service.listOperationIds(
      parseIdentityFromQuery(query),
      sessionId,
      typeof query['cursor'] === 'string' ? query['cursor'] : undefined,
    );
  }

  @Get('/sessions/:sid/runs')
  async listRuns(
    @Param('sid') sessionId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.listRuns(
      identity,
      sessionId,
      parseOptionalLimit(query['limit']),
      typeof query['cursor'] === 'string' ? query['cursor'] : undefined,
      query['include_operations'] === 'true',
    );
  }

  @Get('/sessions/:sid/submissions/current')
  async getCurrentSubmission(
    @Param('sid') sessionId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.getCurrentSubmission(identity, sessionId);
  }

  @Get('/sessions/:sid/submissions/:requestId')
  async getSubmission(
    @Param('sid') sessionId: string,
    @Param('requestId') requestId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.getSubmission(identity, sessionId, requestId);
  }

  @Get('/runs/:rid')
  async getRun(
    @Param('rid') runId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.getRun(identity, runId);
  }

  @Get('/runs/:rid/messages')
  async listMessages(
    @Param('rid') runId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.listMessages(
      identity,
      runId,
      parseOptionalLimit(query['limit']),
      typeof query['before'] === 'string' ? query['before'] : undefined,
      typeof query['through'] === 'string' ? query['through'] : undefined,
    );
  }

  @Get('/runs/:rid/messages/:messageId')
  async getMessage(
    @Param('rid') runId: string,
    @Param('messageId') messageId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const identity = parseIdentityFromQuery(query);
    return this.service.getMessage(identity, runId, messageId);
  }

  @Post('/runs/:rid/commands')
  @HttpCode(200)
  async applyDecision(@Param('rid') runId: string, @Body() body: unknown) {
    const parsed = applyDecisionBodySchema.parse(body);
    return this.service.applyDecision({
      identity: toIdentity(parsed),
      runId,
      decisionId: parsed.decision_id,
      authorizationRevision: parsed.authorization_revision,
      action: parsed.action,
      payload: parsed.payload,
    });
  }

  @Post('/sessions/:sid/runs/:rid/inputs')
  @HttpCode(202)
  async submitRunInput(
    @Param('sid') sessionId: string,
    @Param('rid') runId: string,
    @Body() body: unknown,
  ) {
    const parsed = submitRunInputBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new AgentError(
        'invalid_request',
        'Invalid live input payload',
        422,
      );
    }
    const scope = interactionScope.safeParse({
      ...toIdentity(parsed.data),
      sessionId,
      runId,
    });
    const input = runInputSchema.safeParse({
      attempt: parsed.data.attempt,
      request_id: parsed.data.request_id,
      mode: parsed.data.mode,
      content: parsed.data.content,
    });
    if (!scope.success || !input.success) {
      throw new AgentError('invalid_request', 'Invalid live input scope', 422);
    }
    if (!this.service.submitRunInput) {
      throw new AgentError('unavailable', 'Live input unavailable', 503);
    }
    const sequence = await this.service.submitRunInput(
      scope.data,
      input.data,
      parsed.data.replay_only === true,
    );
    return {
      run_id: scope.data.runId,
      request_id: input.data.request_id,
      attempt: input.data.attempt,
      sequence,
    };
  }

  @Post('/sessions/:sid/runs/:rid/inputs/withdraw')
  @HttpCode(200)
  async withdrawRunInput(
    @Param('sid') sessionId: string,
    @Param('rid') runId: string,
    @Body() body: unknown,
  ) {
    const parsed = withdrawRunInputBodySchema.safeParse(body);
    if (!parsed.success)
      throw new AgentError(
        'invalid_request',
        'Invalid withdrawal payload',
        422,
      );
    const scope = interactionScope.safeParse({
      ...toIdentity(parsed.data),
      sessionId,
      runId,
    });
    const input = runInputTargetSchema.safeParse({
      attempt: parsed.data.attempt,
      request_id: parsed.data.request_id,
    });
    if (!scope.success || !input.success)
      throw new AgentError('invalid_request', 'Invalid withdrawal scope', 422);
    if (!this.service.withdrawRunInput)
      throw new AgentError('unavailable', 'Withdrawal unavailable', 503);
    const sequence = await this.service.withdrawRunInput(
      scope.data,
      input.data,
      parsed.data.replay_only === true,
    );
    return {run_id: scope.data.runId, ...input.data, sequence, withdrawn: true};
  }

  @Get('/sessions/:sid/runs/:rid/interaction')
  async getRunInteraction(
    @Param('sid') sessionId: string,
    @Param('rid') runId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const scope = interactionScope.safeParse({
      ...parseIdentityFromQuery(query),
      sessionId,
      runId,
    });
    if (!scope.success) {
      throw new AgentError('invalid_request', 'Invalid interaction scope', 422);
    }
    if (!this.service.runInteraction) {
      throw new AgentError('unavailable', 'Interaction unavailable', 503);
    }
    return this.service.runInteraction(scope.data);
  }

  @Post('/sessions/:sid/runs/:rid/interaction')
  @HttpCode(200)
  async respondRunInteraction(
    @Param('sid') sessionId: string,
    @Param('rid') runId: string,
    @Body() body: unknown,
  ) {
    const parsed = respondInteractionBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new AgentError(
        'invalid_request',
        'Invalid interaction answer',
        422,
      );
    }
    const scope = interactionScope.safeParse({
      ...toIdentity(parsed.data),
      sessionId,
      runId,
    });
    const response = responseSchema.safeParse({
      interactionId: parsed.data.interaction_id,
      decisionId: parsed.data.decision_id,
      action: parsed.data.action,
      answer: parsed.data.answer ?? '',
      omitStepIds: parsed.data.omit_step_ids ?? [],
    });
    if (!scope.success || !response.success) {
      throw new AgentError(
        'invalid_request',
        'Invalid interaction response',
        422,
      );
    }
    if (!this.service.runInteraction) {
      throw new AgentError('unavailable', 'Interaction unavailable', 503);
    }
    return this.service.runInteraction(scope.data, response.data);
  }

  /**
   * Native Fastify 5 Server-Sent Events (SSE) stream for live + cursor-replayed
   * run events. Supports both `Last-Event-ID` header and `last_event_id` query.
   */
  @Get('/runs/:rid/events')
  async streamRunEvents(
    @Param('rid') runId: string,
    @Headers('last-event-id') lastEventIdHeader: string | undefined,
    @Query() query: Record<string, unknown>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const identity = parseIdentityFromQuery(query);
    const trimmedRunId = runId.trim();
    if (!trimmedRunId) {
      throw new AgentError('invalid_request', 'run_id is required', 400);
    }
    const lastEventId =
      lastEventIdHeader?.trim() ||
      (typeof query['last_event_id'] === 'string'
        ? query['last_event_id'].trim()
        : undefined);

    const buffered: RunEvent[] = [];
    let replaying = true;
    let stopped = false;
    let lastSentSeq = Number.parseInt(lastEventId ?? '', 10) || 0;
    const timers: {heartbeat?: ReturnType<typeof setInterval>} = {};

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      buffered.length = 0;
      if (timers.heartbeat) clearInterval(timers.heartbeat);
      unsubscribe();
    };

    const writeEvent = (event: RunEvent): boolean => {
      if (stopped || reply.raw.writableEnded) return true;
      if (event.seq === 0) {
        reply.raw.write(formatSseFrame(event));
        return false;
      }
      if (event.seq > lastSentSeq) {
        lastSentSeq = event.seq;
        reply.raw.write(formatSseFrame(event));
      }
      return (
        event.event === 'run.completed' ||
        event.event === 'run.failed' ||
        event.event === 'run.cancelled'
      );
    };

    const unsubscribe = this.service.subscribeRunEvents(trimmedRunId, event => {
      if (stopped) return;
      if (replaying) {
        buffered.push(event);
      } else if (writeEvent(event)) {
        cleanup();
        reply.raw.end();
      }
    });

    let snapshot: {events: RunEvent[]; terminal: boolean};
    try {
      snapshot = await this.service.listRunEventsAfter(
        identity,
        trimmedRunId,
        lastEventId,
      );
    } catch (error) {
      cleanup();
      throw error;
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    request.raw.once('close', cleanup);
    reply.raw.once('close', cleanup);

    // writeHead alone is buffered until the first write. With no replay
    // the first heartbeat competes with the gateway's 15 s header timeout.
    // A comment opens the authorized stream without inventing a run event.
    if (!snapshot.terminal && !snapshot.events.length)
      reply.raw.write(': connected\n\n');

    let terminal = snapshot.terminal;
    const durableBuffered = buffered.filter(e => e.seq > 0);
    const ephemeralBuffered = buffered.filter(e => e.seq === 0);
    const replay = [...snapshot.events, ...durableBuffered].sort(
      (a, b) => a.seq - b.seq,
    );
    for (const event of replay) {
      if (writeEvent(event)) terminal = true;
    }
    if (!terminal) {
      for (const event of ephemeralBuffered) {
        writeEvent(event);
      }
    }
    buffered.length = 0;
    replaying = false;

    if (terminal || stopped) {
      cleanup();
      if (!reply.raw.writableEnded) reply.raw.end();
      return;
    }

    timers.heartbeat = setInterval(() => {
      if (!stopped && !reply.raw.writableEnded) {
        reply.raw.write(': keepalive\n\n');
      }
    }, 15_000);
    timers.heartbeat.unref();
  }

  @Post('/direct-creations')
  async admitDirectCreation(
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const parsed = directCreationBodySchema.safeParse(body);
    if (!parsed.success) {
      return reply.status(422).send({
        status_code: 422,
        problem_code: 'invalid_request',
      });
    }
    if (!this.directCreation) {
      throw new AgentError('unavailable', 'DIRECT_CREATION_UNAVAILABLE', 503);
    }
    const action =
      typeof parsed.data.action === 'number'
        ? (parsed.data.action as DirectCreationActionValue)
        : directCreationActionMap[parsed.data.action];
    if (action === undefined) {
      return reply.status(422).send({
        status_code: 422,
        problem_code: 'invalid_request',
      });
    }
    let quoteItems: unknown;
    if (parsed.data.quote_items_json) {
      try {
        quoteItems = JSON.parse(parsed.data.quote_items_json);
      } catch {
        return reply.status(422).send({
          status_code: 422,
          problem_code: 'invalid_request',
        });
      }
    } else if (parsed.data.quote_items !== undefined) {
      quoteItems = parsed.data.quote_items;
    }

    const abort = new AbortController();
    request.raw.once('close', () => abort.abort());

    const result = await this.directCreation(
      {
        action,
        actor: {
          identity: {
            actor_id: parsed.data.actor.identity.actor_id,
            org_id: parsed.data.actor.identity.org_id ?? '',
            scope_id: parsed.data.actor.identity.scope_id ?? '',
            project_id: parsed.data.actor.identity.project_id,
          },
          session_id: parsed.data.actor.session_id,
          credential_epoch: parsed.data.actor.credential_epoch,
          platform_epoch: parsed.data.actor.platform_epoch,
          platform_role: parsed.data.actor.platform_role,
          role: parsed.data.actor.role,
        },
        idempotency_key: parsed.data.idempotency_key,
        operation_id: parsed.data.operation_id,
        excluded_operation_ids: parsed.data.excluded_operation_ids,
        ...(quoteItems !== undefined ? {quote_items_json: quoteItems} : {}),
      },
      abort.signal,
    );
    return reply.status(200).send({
      status_code: result.status_code,
      problem_code: result.problem_code ?? '',
      payload_json:
        result.payload_json !== undefined && result.payload_json !== null
          ? typeof result.payload_json === 'string'
            ? result.payload_json
            : JSON.stringify(result.payload_json)
          : '',
    });
  }

  @Get('/memory/preferences')
  async listUserPreferences(@Query() query: Record<string, unknown>) {
    return this.service.listUserPreferences(parseIdentityFromQuery(query));
  }

  @Put('/memory/preferences')
  async upsertUserPreference(@Body() body: unknown) {
    const parsed = upsertPreferenceBodySchema.parse(body);
    return this.service.upsertUserPreference(toIdentity(parsed), {
      scope: parsed.scope,
      pref_key: parsed.pref_key,
      pref_value: parsed.pref_value,
      ...(parsed.expected_id ? {expected_id: parsed.expected_id} : {}),
      ...(parsed.expected_updated_at
        ? {expected_updated_at: parsed.expected_updated_at}
        : {}),
      ...(parsed.create_only ? {create_only: true} : {}),
      ...(parsed.source_run_id ? {source_run_id: parsed.source_run_id} : {}),
    });
  }

  @Delete('/memory/preferences')
  async deleteUserPreference(@Query() query: Record<string, unknown>) {
    const identity = parseIdentityFromQuery(query);
    const preferenceId =
      typeof query['preference_id'] === 'string'
        ? query['preference_id'].trim()
        : '';
    if (!z.uuid().safeParse(preferenceId).success) {
      throw new AgentError('invalid_request', 'Invalid preference_id', 400);
    }
    return this.service.deleteUserPreference(
      identity,
      preferenceId,
      typeof query['expected_updated_at'] === 'string'
        ? query['expected_updated_at']
        : undefined,
    );
  }
}
