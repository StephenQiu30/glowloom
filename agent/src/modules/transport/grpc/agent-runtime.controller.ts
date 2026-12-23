import {runInputSchema} from '../../session/run-input.types.js';
import {
  Controller,
  Inject,
  Optional,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {RpcException} from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import {Observable} from 'rxjs';
import {z} from 'zod';
import {
  AgentRpcExceptionFilter,
  mapAgentErrorToGrpcStatus,
} from '../../../common/errors/rpc-exception.filter.js';
import {ServiceAuthGuard} from '../../../common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '../../../common/interceptors/trace-context.interceptor.js';
import {AGENT_APPLICATION_TOKEN} from '../../../common/tokens.js';
import {
  AgentRuntimeControllerMethods,
  DirectCreationAction,
  type AgentRuntimeController as GeneratedAgentRuntimeController,
  type ApplyDecisionRequest,
  type CreateSessionRequest,
  type DecisionPayloadResponse,
  type DirectCreationRequest,
  type DirectCreationResponse,
  type DeleteUserPreferenceRequest,
  type GetCurrentSubmissionRequest,
  type GetMessageRequest,
  type GetRunRequest,
  type SubmitRunInputRequest,
  type SubmitRunInputResponse,
  type GetRunInteractionRequest,
  type RespondRunInteractionRequest,
  type RunInteractionResponse,
  type GetSessionRequest,
  type GetSubmissionRequest,
  type HealthResponse,
  type Identity as ProtoIdentity,
  type ListBuiltinSkillsRequest,
  type ListBuiltinSkillsResponse,
  type ListMessagesRequest,
  type ListRunsRequest,
  type ListSessionsRequest,
  type ListUserPreferencesRequest,
  type MemoryPayloadResponse,
  type MessagePayloadResponse,
  type RunEventFrame,
  type RunPayloadResponse,
  type SessionPayloadResponse,
  type StartRunRequest,
  type StreamRunEventsRequest,
  type UpdateSessionRequest,
  type UpsertUserPreferenceRequest,
} from '../../../generated/proto/glowloom/agent/runtime.js';
import {getTraceContext} from '../../../infrastructure/observability/trace-context.store.js';
import {
  interactionScope,
  responseSchema,
} from '../../hitl/interaction.helper.js';
import {AgentError} from '../../../common/errors/agent.errors.js';
import type {
  AgentApplication,
  Identity,
  RunEvent,
} from '../../session/session.types.js';

export const DIRECT_CREATION_ADMISSION = Symbol('DIRECT_CREATION_ADMISSION');
export type DirectCreationAdmission = (
  request: DirectCreationRequest,
  signal: AbortSignal,
) => Promise<DirectCreationResponse>;

const directCreationActions = new Set<unknown>([
  DirectCreationAction.DIRECT_CREATION_ACTION_QUOTE,
  DirectCreationAction.DIRECT_CREATION_ACTION_CONFIRM,
  DirectCreationAction.DIRECT_CREATION_ACTION_BATCH_QUOTE,
  DirectCreationAction.DIRECT_CREATION_ACTION_BATCH_CONFIRM,
  'DIRECT_CREATION_ACTION_QUOTE',
  'DIRECT_CREATION_ACTION_CONFIRM',
  'DIRECT_CREATION_ACTION_BATCH_QUOTE',
  'DIRECT_CREATION_ACTION_BATCH_CONFIRM',
]);

function parseIdentity(raw: ProtoIdentity | undefined): Identity {
  const actorId = raw?.actor_id?.trim() ?? '';
  const projectId = raw?.project_id?.trim() ?? '';
  if (!actorId || !projectId) {
    throw new AgentError(
      'invalid_request',
      'identity.actor_id and identity.project_id are required',
    );
  }
  return {
    actorId,
    projectId,
    ...(raw?.org_id?.trim() ? {orgId: raw.org_id.trim()} : {}),
    ...(raw?.scope_id?.trim() ? {scopeId: raw.scope_id.trim()} : {}),
  };
}

function parseJsonBytes(
  bytes: Uint8Array | undefined,
): Record<string, unknown> | undefined {
  if (!bytes || bytes.length === 0) return undefined;
  const parsed: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }
  return parsed as Record<string, unknown>;
}

function toPayloadResponse(statusCode: number, body: unknown) {
  return {
    status_code: statusCode,
    payload_json: Buffer.from(JSON.stringify(body), 'utf8'),
  };
}

async function runPayloadUnary(
  fn: () => Promise<{status_code: number; payload_json: Uint8Array}>,
): Promise<{status_code: number; payload_json: Uint8Array}> {
  try {
    return await fn();
  } catch (error: unknown) {
    if (error instanceof AgentError) {
      return toPayloadResponse(error.statusCode, {
        code: error.code,
        message: error.message,
      });
    }
    throw error;
  }
}

@Controller()
@AgentRuntimeControllerMethods()
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentRpcExceptionFilter)
export class AgentRuntimeController implements GeneratedAgentRuntimeController {
  constructor(
    @Inject(AGENT_APPLICATION_TOKEN)
    private readonly service: AgentApplication,
    @Optional()
    @Inject(DIRECT_CREATION_ADMISSION)
    private readonly directCreation?: DirectCreationAdmission,
  ) {}

  @UseGuards(ServiceAuthGuard)
  async admitDirectCreation(
    request: DirectCreationRequest,
    _metadata?: grpc.Metadata,
    call?: grpc.ServerUnaryCall<DirectCreationRequest, DirectCreationResponse>,
  ): Promise<DirectCreationResponse> {
    if (
      !directCreationActions.has(request.action) ||
      !request.actor?.identity ||
      !request.actor.session_id ||
      !request.idempotency_key ||
      request.idempotency_key.length > 160
    ) {
      return {
        status_code: 422,
        problem_code: 'invalid_request',
        payload_json: Buffer.alloc(0),
      };
    }
    if (!this.directCreation) {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'DIRECT_CREATION_UNAVAILABLE',
      });
    }
    const abort = new AbortController();
    const cancel = () => abort.abort();
    call?.on('cancelled', cancel);
    if (call?.cancelled) cancel();
    try {
      return await this.directCreation(request, abort.signal);
    } catch {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'DIRECT_CREATION_UNAVAILABLE',
      });
    } finally {
      call?.off('cancelled', cancel);
    }
  }

  @UseGuards(ServiceAuthGuard)
  async listBuiltinSkills(
    request: ListBuiltinSkillsRequest,
  ): Promise<ListBuiltinSkillsResponse> {
    const projectId = request.project_id || undefined;
    if (projectId && !z.uuid().safeParse(projectId).success) {
      throw new RpcException({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'Invalid project ID',
      });
    }
    try {
      const skills = await this.service.listBuiltinSkills(projectId);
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
    } catch {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'SKILL_CATALOG_UNAVAILABLE',
      });
    }
  }

  @UseGuards(ServiceAuthGuard)
  createSession(
    request: CreateSessionRequest,
  ): Promise<SessionPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const session = await this.service.createSession({
        identity,
        requestId: request.request_id ?? '',
        title: request.title || 'Untitled',
        ...(request.canvas_id ? {canvasId: request.canvas_id} : {}),
      });
      return toPayloadResponse(201, session);
    });
  }

  @UseGuards(ServiceAuthGuard)
  listSessions(request: ListSessionsRequest): Promise<SessionPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const page = await this.service.listSessions(
        identity,
        request.limit,
        request.cursor,
      );
      return toPayloadResponse(200, page);
    });
  }

  @UseGuards(ServiceAuthGuard)
  getSession(request: GetSessionRequest): Promise<SessionPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const session = await this.service.getSession(
        identity,
        request.session_id ?? '',
      );
      return toPayloadResponse(200, session);
    });
  }

  @UseGuards(ServiceAuthGuard)
  updateSession(
    request: UpdateSessionRequest,
  ): Promise<SessionPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const session = await this.service.updateSession({
        identity,
        sessionId: request.session_id ?? '',
        ...(request.title !== undefined ? {title: request.title} : {}),
        ...(request.pinned !== undefined ? {pinned: request.pinned} : {}),
        ...(request.archived !== undefined ? {archived: request.archived} : {}),
      });
      return toPayloadResponse(200, session);
    });
  }

  @UseGuards(ServiceAuthGuard)
  startRun(
    request: StartRunRequest,
    metadata?: grpc.Metadata,
  ): Promise<RunPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const metaTrace = metadata?.get('traceparent')?.[0];
      const traceparent =
        getTraceContext()?.traceparent ??
        (typeof metaTrace === 'string' ? metaTrace : undefined);
      const inputPayload = parseJsonBytes(request.input_json);
      const accepted = await this.service.startRun({
        identity,
        sessionId: request.session_id ?? '',
        requestId: request.request_id ?? '',
        goal: request.goal ?? '',
        manifest: parseJsonBytes(request.manifest_json) ?? {},
        ...(inputPayload ? {input: inputPayload} : {}),
        ...(request.content_hash ? {contentHash: request.content_hash} : {}),
        ...(request.retry_of_run_id
          ? {retryOfRunId: request.retry_of_run_id}
          : {}),
        expectedExecutionRevision: Number(
          request.expected_execution_revision ?? 0,
        ),
        ...(request.budget_micros !== undefined
          ? {budgetMicros: Number(request.budget_micros)}
          : {}),
        ...(traceparent ? {traceparent} : {}),
      });
      return toPayloadResponse(202, accepted);
    });
  }

  @UseGuards(ServiceAuthGuard)
  listRuns(request: ListRunsRequest): Promise<RunPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const page = await this.service.listRuns(
        identity,
        request.session_id ?? '',
        request.limit,
        request.cursor,
      );
      return toPayloadResponse(200, page);
    });
  }

  @UseGuards(ServiceAuthGuard)
  getRun(request: GetRunRequest): Promise<RunPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const run = await this.service.getRun(identity, request.run_id ?? '');
      return toPayloadResponse(200, run);
    });
  }

  @UseGuards(ServiceAuthGuard)
  async submitRunInput(
    request: SubmitRunInputRequest,
  ): Promise<SubmitRunInputResponse> {
    const failure = (status_code: number, error_code: string) => ({
      status_code,
      error_code,
      run_id: '',
      request_id: '',
      attempt: '',
      sequence: 0,
    });
    try {
      const scope = interactionScope.safeParse({
        ...parseIdentity(request.identity),
        sessionId: request.session_id,
        runId: request.run_id,
      });
      const input = runInputSchema.safeParse({
        attempt: request.attempt,
        request_id: request.request_id,
        mode: request.mode,
        content: request.content,
      });
      if (!scope.success || !input.success)
        return failure(422, 'invalid_request');
      if (!this.service.submitRunInput) return failure(503, 'unavailable');
      const sequence = await this.service.submitRunInput(
        scope.data,
        input.data,
        request.replay_only === true,
      );
      return {
        status_code: 202,
        error_code: '',
        run_id: scope.data.runId,
        request_id: input.data.request_id,
        attempt: input.data.attempt,
        sequence,
      };
    } catch (error) {
      if (error instanceof AgentError)
        return failure(error.statusCode, error.code);
      throw error;
    }
  }

  private async interaction(
    request: GetRunInteractionRequest,
    action?: RespondRunInteractionRequest,
  ): Promise<RunInteractionResponse> {
    const scope = interactionScope.safeParse({
      ...parseIdentity(request.identity),
      sessionId: request.session_id,
      runId: request.run_id,
    });
    if (!scope.success)
      return {status_code: 422, error_code: 'invalid_request'};
    if (!this.service.runInteraction)
      return {status_code: 503, error_code: 'interaction_unavailable'};
    const response = responseSchema.optional().safeParse(
      action
        ? {
            interactionId: action.interaction_id,
            decisionId: action.decision_id,
            action: action.action,
            answer: action.answer ?? '',
            omitStepIds: action.omit_step_ids ?? [],
          }
        : undefined,
    );
    if (!response.success)
      return {status_code: 422, error_code: 'invalid_request'};
    try {
      const interaction = await this.service.runInteraction(
        scope.data,
        response.data,
      );
      return {status_code: 200, error_code: '', interaction};
    } catch (error) {
      if (error instanceof AgentError)
        return {status_code: error.statusCode, error_code: error.code};
      throw error;
    }
  }
  @UseGuards(ServiceAuthGuard)
  getRunInteraction(request: GetRunInteractionRequest) {
    return this.interaction(request);
  }

  @UseGuards(ServiceAuthGuard)
  respondRunInteraction(request: RespondRunInteractionRequest) {
    return this.interaction(request, request);
  }

  @UseGuards(ServiceAuthGuard)
  getCurrentSubmission(
    request: GetCurrentSubmissionRequest,
  ): Promise<RunPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const submission = await this.service.getCurrentSubmission(
        identity,
        request.session_id ?? '',
      );
      return toPayloadResponse(200, submission);
    });
  }

  @UseGuards(ServiceAuthGuard)
  getSubmission(request: GetSubmissionRequest): Promise<RunPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const submission = await this.service.getSubmission(
        identity,
        request.session_id ?? '',
        request.request_id ?? '',
      );
      return toPayloadResponse(200, submission);
    });
  }

  @UseGuards(ServiceAuthGuard)
  listMessages(request: ListMessagesRequest): Promise<MessagePayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const page = await this.service.listMessages(
        identity,
        request.run_id ?? '',
        request.limit,
        request.before,
        request.through,
      );
      return toPayloadResponse(200, page);
    });
  }

  @UseGuards(ServiceAuthGuard)
  getMessage(request: GetMessageRequest): Promise<MessagePayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const message = await this.service.getMessage(
        identity,
        request.run_id ?? '',
        request.message_id ?? '',
      );
      return toPayloadResponse(200, message);
    });
  }

  @UseGuards(ServiceAuthGuard)
  applyDecision(
    request: ApplyDecisionRequest,
  ): Promise<DecisionPayloadResponse> {
    return runPayloadUnary(async () => {
      const identity = parseIdentity(request.identity);
      const receipt = await this.service.applyDecision({
        identity,
        runId: request.run_id ?? '',
        decisionId: request.decision_id ?? '',
        authorizationRevision: Number(request.authorization_revision ?? 0),
        action: request.action ?? '',
        payload: parseJsonBytes(request.payload_json) ?? {},
      });
      return toPayloadResponse(200, receipt);
    });
  }

  @UseGuards(ServiceAuthGuard)
  streamRunEvents(request: StreamRunEventsRequest): Observable<RunEventFrame> {
    return new Observable<RunEventFrame>(subscriber => {
      const buffered: RunEvent[] = [];
      let replaying = true;
      let stopped = false;
      let unsubscribe: (() => void) | undefined;
      let lastSentSeq = Number.parseInt(request.last_event_id ?? '', 10) || 0;

      const stop = () => {
        if (stopped) return;
        stopped = true;
        buffered.length = 0;
        unsubscribe?.();
      };

      const send = (event: RunEvent): boolean => {
        if (event.seq === 0) {
          subscriber.next({
            id: event.id,
            event: event.event,
            data_json: Buffer.from(JSON.stringify(event.data), 'utf8'),
          });
          return false;
        }
        if (event.seq > lastSentSeq) {
          lastSentSeq = event.seq;
          subscriber.next({
            id: event.id,
            event: event.event,
            data_json: Buffer.from(JSON.stringify(event.data), 'utf8'),
          });
        }
        return (
          event.event === 'run.completed' ||
          event.event === 'run.failed' ||
          event.event === 'run.cancelled'
        );
      };

      void (async () => {
        try {
          const identity = parseIdentity(request.identity);
          const runId = request.run_id?.trim() ?? '';
          if (!runId) {
            throw new AgentError('invalid_request', 'run_id is required');
          }

          unsubscribe = this.service.subscribeRunEvents(runId, event => {
            if (stopped) return;
            if (replaying) {
              buffered.push(event);
            } else if (send(event)) {
              stop();
              subscriber.complete();
            }
          });

          const snapshot = await this.service.listRunEventsAfter(
            identity,
            runId,
            request.last_event_id || undefined,
          );
          if (stopped) return;

          let terminal = snapshot.terminal;
          const durableBuffered = buffered.filter(event => event.seq > 0);
          const ephemeralBuffered = buffered.filter(event => event.seq === 0);
          const replay = [...snapshot.events, ...durableBuffered].sort(
            (a, b) => a.seq - b.seq,
          );
          for (const event of replay) {
            if (send(event)) terminal = true;
          }
          if (!terminal) {
            for (const event of ephemeralBuffered) {
              send(event);
            }
          }
          buffered.length = 0;
          replaying = false;
          if (terminal) {
            stop();
            subscriber.complete();
          }
        } catch (error: unknown) {
          if (stopped) return;
          stop();
          subscriber.error(new RpcException(mapAgentErrorToGrpcStatus(error)));
        }
      })();

      return stop;
    });
  }

  @UseGuards(ServiceAuthGuard)
  async listUserPreferences(
    request: ListUserPreferencesRequest,
  ): Promise<MemoryPayloadResponse> {
    return runPayloadUnary(async () => {
      const result = await this.service.listUserPreferences(
        parseIdentity(request.identity),
      );
      return toPayloadResponse(200, result);
    });
  }

  @UseGuards(ServiceAuthGuard)
  async upsertUserPreference(
    request: UpsertUserPreferenceRequest,
  ): Promise<MemoryPayloadResponse> {
    return runPayloadUnary(async () => {
      const scope =
        request.scope === 'actor' || request.scope === 'project'
          ? request.scope
          : undefined;
      if (!scope) {
        throw new AgentError(
          'invalid_request',
          'scope must be actor or project',
          400,
        );
      }
      const result = await this.service.upsertUserPreference(
        parseIdentity(request.identity),
        {
          scope,
          pref_key: request.pref_key,
          pref_value: request.pref_value,
          ...(request.expected_id ? {expected_id: request.expected_id} : {}),
          ...(request.expected_updated_at
            ? {expected_updated_at: request.expected_updated_at}
            : {}),
          ...(request.create_only ? {create_only: true} : {}),
          ...(request.source_run_id
            ? {source_run_id: request.source_run_id}
            : {}),
        },
      );
      return toPayloadResponse(200, result);
    });
  }

  @UseGuards(ServiceAuthGuard)
  async deleteUserPreference(
    request: DeleteUserPreferenceRequest,
  ): Promise<MemoryPayloadResponse> {
    return runPayloadUnary(async () => {
      const preferenceId = request.preference_id?.trim() ?? '';
      if (!z.uuid().safeParse(preferenceId).success) {
        throw new AgentError('invalid_request', 'Invalid preference_id', 400);
      }
      const result = await this.service.deleteUserPreference(
        parseIdentity(request.identity),
        preferenceId,
        request.expected_updated_at || undefined,
      );
      return toPayloadResponse(200, result);
    });
  }

  async checkHealth(): Promise<HealthResponse> {
    const ok = await this.service.ready();
    return {status: ok ? 'SERVING' : 'NOT_SERVING'};
  }
}
