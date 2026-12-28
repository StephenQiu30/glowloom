import {createHash} from 'node:crypto';
import {readFile, stat} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {AGENT_RUNTIME_DEFAULTS} from '../../config/agent-defaults.config.js';
import {UpstreamHttpError} from '../../infrastructure/http/http.errors.js';
import {
  ReviewPaused,
  terminalReview,
  type ReviewReply,
  type ReviewWait,
} from './review-state.helper.js';
import {HttpClientService} from '../../infrastructure/http/http-client.service.js';
import {evidencePin} from '../context/run-evidence.store.js';

const endpoint = z.url().refine(raw => {
  const u = new URL(raw);
  return (
    !u.username &&
    !u.password &&
    !u.hash &&
    !u.search &&
    !raw.endsWith('/') &&
    (u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname)))
  );
});
const registration = z.strictObject({
  dispatch: z
    .strictObject({
      role: z.enum([
        'scriptwriter',
        'asset_director',
        'production',
        'continuity_reviewer',
      ]),
      projectEvidence: z.boolean().optional(),
      description: z.string().trim().min(1).max(240),
    })
    .optional(),
  url: endpoint,
  name: z.string().min(1),
  version: z.string().min(1),
  skill: z.string().min(1),
  skillDigest: z.string().regex(/^[a-f0-9]{64}$/),
  projects: z.array(z.uuid()).min(1),
  bearerEnv: z.string().regex(/^GLOWLOOM_A2A_[A-Z0-9_]+$/),
  idempotentSend: z.literal(true),
  timeoutSec: z.number().int().min(60).max(1800).optional(),
});
const card = z.object({
  name: z.string(),
  version: z.string(),
  supportedInterfaces: z.array(
    z.object({
      url: z.string(),
      protocolBinding: z.string(),
      protocolVersion: z.string(),
    }),
  ),
  defaultInputModes: z.array(z.string()),
  defaultOutputModes: z.array(z.string()),
  securitySchemes: z.object({
    bearer: z.object({
      httpAuthSecurityScheme: z.object({scheme: z.literal('Bearer')}),
    }),
  }),
  security: z.array(z.object({bearer: z.array(z.string())})),
  capabilities: z.object({
    extensions: z.array(
      z.object({uri: z.string(), params: z.object({digest: z.string()})}),
    ),
  }),
  skills: z.array(z.object({id: z.string()})),
});
const id = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
const task = z.object({
  id,
  contextId: id,
  status: z.object({
    message: z
      .object({parts: z.array(z.object({text: z.string().optional()}))})
      .optional(),
    state: z.enum([
      'TASK_STATE_SUBMITTED',
      'TASK_STATE_WORKING',
      'TASK_STATE_COMPLETED',
      'TASK_STATE_CANCELED',
      'TASK_STATE_FAILED',
      'TASK_STATE_REJECTED',
      'TASK_STATE_INPUT_REQUIRED',
      'TASK_STATE_AUTH_REQUIRED',
    ]),
  }),
  artifacts: z
    .array(
      z.object({
        artifactId: id,
        parts: z
          .array(
            z.object({
              data: z.object({
                delegationId: z.uuid(),
                review: z.unknown().optional(),
                output: z.string().trim().min(1).max(8000).optional(),
              }),
            }),
          )
          .length(1),
      }),
    )
    .length(1)
    .optional(),
});
const source = evidencePin.extend({key: z.string().regex(/^E[1-9]\d*$/)});
const reviewRequest = z.strictObject({
  runId: z.uuid(),
  projectId: z.uuid(),
  scopeId: z.uuid(),
  orgId: z.uuid(),
  actorId: z.uuid(),
  stepId: id,
  delegationId: z.uuid(),
  skill: z.string(),
  skillDigest: z.string(),
  sources: z.array(source).min(1).max(12),
});
const collaborationRequest = reviewRequest.extend({
  sources: z.array(source).max(6),
  task: z.string().trim().min(1).max(2000),
});
export const reviewCheckpoint = z.strictObject({
  sources: reviewRequest.shape.sources,
  digest: z.string(),
  delegationId: z.uuid(),
  deadline: z.number().int(),
  taskId: id.optional(),
  contextId: id.optional(),
  state: task.shape.status.shape.state.optional(),
  registryHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  interactionId: z.uuid().optional(),
  answeredId: z.uuid().optional(),
  artifactDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  artifactId: id.optional(),
});
export const remoteCheckpoint = reviewCheckpoint.extend({
  pendingAnswerId: z.uuid().optional(),
  assignment: z
    .strictObject({
      expertId: id,
      callId: z.string().min(1).max(512),
      task: z.string().min(1).max(500),
    })
    .optional(),
  sources: z.array(source).max(6),
  registryHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ReviewCheckpoint = z.infer<typeof reviewCheckpoint> &
  Pick<z.infer<typeof remoteCheckpoint>, 'assignment' | 'pendingAnswerId'>;
const media = 'application/a2a+json';
const extension = 'https://glowloom.dev/extensions/continuity-review/v1';

const registryCache = new Map<
  string,
  {mtimeMs: number; size: number; entries: z.infer<typeof registration>[]}
>();

async function registry(file: string) {
  const info = await stat(file);
  const cached = registryCache.get(file);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.entries;
  }
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
  const entries = z
    .array(registration)
    .min(1)
    .max(64)
    .parse(Array.isArray(raw) ? raw : [raw]);
  if (registryCache.size > 64) registryCache.clear();
  registryCache.set(file, {mtimeMs: info.mtimeMs, size: info.size, entries});
  return entries;
}
async function selectReviewer(
  file: string,
  matches: (entry: z.infer<typeof registration>) => boolean,
) {
  const selected = (await registry(file)).filter(matches);
  if (selected.length !== 1) throw new Error('plan_step_delegation_denied');
  return selected[0]!;
}

export class ReviewAgentClient {
  constructor(
    private readonly registryFile: string,
    private readonly http = new HttpClientService(),
  ) {}
  async collaborators(projectId: string) {
    const entries = (await registry(this.registryFile)).filter(
      e => e.dispatch && e.projects.includes(projectId),
    );
    return entries
      .flatMap(e => {
        if (
          !e.dispatch ||
          !/^[a-zA-Z0-9_-]{1,48}$/.test(e.skill) ||
          entries.filter(x => x.skill === e.skill).length !== 1 ||
          (process.env[e.bearerEnv]?.length ?? 0) < 32
        )
          return [];
        return [
          {
            id: 'a2a-' + e.skill,
            role: e.dispatch.role,
            instructions:
              e.dispatch.description +
              (e.dispatch.projectEvidence
                ? '。可在任务中用 [E1] 等编号指定本轮已核对的项目证据。'
                : ''),
            projectEvidence: e.dispatch.projectEvidence === true,
            skill: e.skill,
            skillDigest: e.skillDigest,
            registryHash: createHash('sha256')
              .update(JSON.stringify(e))
              .digest('hex'),
          },
        ];
      })
      .slice(0, 12);
  }
  // The worker that paused for input may be gone. A later cancel must never
  // send a new message or follow a changed registry entry.
  async closeTask(projectId: string, checkpoint: ReviewCheckpoint) {
    if (
      !checkpoint.taskId ||
      !checkpoint.contextId ||
      terminalReview(checkpoint.state)
    )
      return checkpoint;
    const check = async (cancel = false) => {
      const entry = await selectReviewer(
        this.registryFile,
        candidate =>
          candidate.projects.includes(projectId) &&
          createHash('sha256')
            .update(JSON.stringify(candidate))
            .digest('hex') === checkpoint.registryHash,
      );
      const token = process.env[entry.bearerEnv];
      if (!token || token.length < 32 || !entry.projects.includes(projectId))
        throw new Error('plan_step_delegation_denied');
      const result = task.parse(
        await this.http.requestJson({
          url:
            entry.url +
            '/tasks/' +
            encodeURIComponent(checkpoint.taskId!) +
            (cancel ? ':cancel' : ''),
          headers: {
            Authorization: 'Bearer ' + token,
            'A2A-Version': '1.0',
            Accept: media,
            ...(cancel ? {'Content-Type': media} : {}),
          },
          ...(cancel ? {body: {}} : {}),
          timeoutMs: AGENT_RUNTIME_DEFAULTS.a2aCancelTimeoutMs,
        }),
      );
      if (
        result.id !== checkpoint.taskId ||
        result.contextId !== checkpoint.contextId
      )
        throw new Error('plan_step_remote_task_mismatch');
      return result.status.state;
    };
    let state = await check();
    if (!terminalReview(state)) {
      await check(true).catch(() => undefined);
      state = await check();
    }
    if (!terminalReview(state))
      throw new Error('plan_step_remote_cancel_pending');
    return {...checkpoint, state};
  }
  async run(
    raw:
      | z.input<typeof reviewRequest>
      | (z.input<typeof collaborationRequest> & {registryHash: string}),
    signal: AbortSignal,
    save: (checkpoint: ReviewCheckpoint) => Promise<void>,
    prior?: ReviewCheckpoint,
    reply?: ReviewReply,
  ) {
    const generic = 'registryHash' in raw;
    const input = generic
      ? collaborationRequest.strip().parse(raw)
      : reviewRequest.parse(raw);
    const load = async () =>
      selectReviewer(
        this.registryFile,
        entry =>
          (generic
            ? !!entry.dispatch &&
              (!input.sources.length ||
                entry.dispatch.projectEvidence === true) &&
              createHash('sha256')
                .update(JSON.stringify(entry))
                .digest('hex') === raw.registryHash
            : !entry.dispatch) &&
          entry.projects.includes(input.projectId) &&
          entry.skill === input.skill &&
          entry.skillDigest === input.skillDigest,
      );
    const agent = await load();
    const digest = createHash('sha256')
      .update(JSON.stringify([agent, input]))
      .digest('hex');
    if (
      prior &&
      (prior.digest !== digest || prior.delegationId !== input.delegationId)
    )
      throw new Error('plan_step_delegation_conflict');
    if (
      reply &&
      (prior?.pendingAnswerId ?? prior?.interactionId) !== reply.interactionId
    )
      throw new Error('plan_step_delegation_conflict');
    const deadline =
      prior?.deadline ?? Date.now() + (agent.timeoutSec ?? 60) * 1000;
    if (deadline <= Date.now()) throw new Error('plan_step_delegation_expired');
    const bound = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    ]);
    const headers = async (hasBody = false) => {
      const current = await load();
      const token = process.env[current.bearerEnv];
      if (
        !token ||
        token.length < 32 ||
        !current.projects.includes(input.projectId) ||
        current.skill !== input.skill ||
        current.skillDigest !== input.skillDigest ||
        JSON.stringify(agent) !== JSON.stringify(current)
      )
        throw new Error('plan_step_delegation_denied');
      return {
        Authorization: 'Bearer ' + token,
        'A2A-Version': '1.0',
        Accept: media,
        ...(hasBody ? {'Content-Type': media} : {}),
      };
    };
    const request = async (path: string, body?: unknown, cancel = false) => {
      const auth = await headers(body !== undefined);
      if (!cancel && deadline <= Date.now())
        throw new Error('plan_step_delegation_expired');
      return this.http.requestJson({
        url: agent.url + path,
        headers: auth,
        ...(body ? {body} : {}),
        signal: cancel
          ? AbortSignal.timeout(AGENT_RUNTIME_DEFAULTS.a2aCancelTimeoutMs)
          : bound,
        timeoutMs: AGENT_RUNTIME_DEFAULTS.a2aRequestTimeoutMs,
      });
    };
    let checkpoint: ReviewCheckpoint = prior ?? {
      registryHash: createHash('sha256')
        .update(JSON.stringify(agent))
        .digest('hex'),
      sources: input.sources,
      digest,
      delegationId: input.delegationId,
      deadline,
    };
    const suspend = (
      reason: ReviewWait['reason'],
      question?: string,
    ): never => {
      throw new ReviewPaused({
        reason,
        ...(question &&
        question.length <= 160 &&
        !/[\r\n<>]|https?:|密钥|口令|密码|令牌|token|secret|api.key|password/iu.test(
          question,
        )
          ? {question}
          : {}),
        stepId: input.stepId,
        delegationId: input.delegationId,
        deadline,
        ...(checkpoint.taskId ? {taskId: checkpoint.taskId} : {}),
      });
    };
    const bind = async (value: unknown, answeredId?: string) => {
      const next = task.parse(value);
      if (
        checkpoint.taskId &&
        (checkpoint.taskId !== next.id ||
          checkpoint.contextId !== next.contextId)
      )
        throw new Error('plan_step_remote_task_mismatch');
      if (
        terminalReview(checkpoint.state) &&
        next.status.state !== checkpoint.state
      )
        throw new Error('plan_step_remote_task_mismatch');
      const artifact = next.artifacts?.[0];
      const artifactDigest =
        artifact && next.status.state === 'TASK_STATE_COMPLETED'
          ? createHash('sha256')
              .update(JSON.stringify(artifact.parts[0]?.data))
              .digest('hex')
          : undefined;
      if (
        checkpoint.artifactDigest &&
        checkpoint.artifactDigest !== artifactDigest
      )
        throw new Error('plan_step_artifact_mismatch');
      if (
        artifact &&
        (artifact.parts[0]?.data.delegationId !== input.delegationId ||
          (checkpoint.artifactId &&
            checkpoint.artifactId !== artifact.artifactId))
      )
        throw new Error('plan_step_artifact_mismatch');
      checkpoint = {
        ...checkpoint,
        taskId: next.id,
        contextId: next.contextId,
        state: next.status.state,
        ...(artifact ? {artifactId: artifact.artifactId} : {}),
        ...(artifactDigest ? {artifactDigest} : {}),
        ...(answeredId ? {answeredId} : {}),
      };
      await save(checkpoint);
      return next;
    };
    await save(checkpoint);
    const path = () => '/tasks/' + encodeURIComponent(checkpoint.taskId!);
    const deliver = async (message: unknown) => {
      const send = () => request('/message:send', {message});
      const response = await send().catch(async error => {
        if (
          bound.aborted ||
          !(error instanceof TypeError || error instanceof DOMException)
        )
          throw error;
        return send();
      });
      return z.object({task}).parse(response).task;
    };
    try {
      const remote = card.parse(
        await this.http.requestJson({
          url: new URL('/.well-known/agent-card.json', agent.url).href,
          signal: bound,
          headers: {...(await headers()), Accept: 'application/json'},
          timeoutMs: AGENT_RUNTIME_DEFAULTS.a2aRequestTimeoutMs,
        }),
      );
      if (
        remote.name !== agent.name ||
        remote.version !== agent.version ||
        !remote.supportedInterfaces.some(
          i =>
            i.url === agent.url &&
            i.protocolBinding === 'HTTP+JSON' &&
            i.protocolVersion === '1.0',
        ) ||
        !remote.security.length ||
        !remote.skills.some(s => s.id === agent.skill) ||
        !remote.capabilities.extensions.some(
          e =>
            e.uri ===
              (generic
                ? 'https://glowloom.dev/extensions/readonly-task/v1'
                : extension) && e.params.digest === input.skillDigest,
        ) ||
        ![remote.defaultInputModes, remote.defaultOutputModes].every(m =>
          m.includes('application/json'),
        )
      )
        throw new Error('plan_step_agent_card_mismatch');
      if (!checkpoint.taskId) {
        const message = {
          messageId: input.delegationId,
          role: 'ROLE_USER',
          parts: [
            {
              mediaType: 'application/json',
              data: {
                version: 1,
                ...input,
                deadline,
                maxTasks: 1,
                readOnly: true,
              },
            },
          ],
        };
        await bind(await deliver(message));
      }
      for (;;) {
        const current = await bind(await request(path()));
        switch (current.status.state) {
          case 'TASK_STATE_SUBMITTED':
          case 'TASK_STATE_WORKING':
            await delay(AGENT_RUNTIME_DEFAULTS.a2aPollIntervalMs, undefined, {
              signal: bound,
            });
            break;
          case 'TASK_STATE_COMPLETED': {
            const data = current.artifacts?.[0]?.parts[0]?.data;
            const result = generic ? data?.output : data?.review;
            if (!result) throw new Error('plan_step_artifact_missing');
            await headers();
            return result;
          }
          case 'TASK_STATE_AUTH_REQUIRED':
            return suspend('access');
          case 'TASK_STATE_INPUT_REQUIRED':
            if (!reply?.answer || checkpoint.answeredId === reply.interactionId)
              return suspend(
                'input',
                current.status.message?.parts[0]?.text?.trim(),
              );
            await bind(
              await deliver({
                messageId: reply.decisionId,
                taskId: checkpoint.taskId,
                contextId: checkpoint.contextId,
                role: 'ROLE_USER',
                parts: [
                  {
                    mediaType: 'application/json',
                    data: {
                      version: 1,
                      delegationId: input.delegationId,
                      readOnly: true,
                      answer: reply.answer,
                    },
                  },
                ],
              }),
              reply.interactionId,
            );
            break;
          default:
            throw new Error('plan_step_remote_rejected');
        }
      }
    } catch (error) {
      if (!bound.aborted && !terminalReview(checkpoint.state)) {
        if (
          error instanceof UpstreamHttpError &&
          [401, 403].includes(error.statusCode)
        )
          suspend('access');
        if (
          error instanceof TypeError ||
          error instanceof DOMException ||
          (error instanceof UpstreamHttpError && error.retryable)
        )
          suspend('uncertain');
      }
      throw error;
    } finally {
      if (
        bound.aborted &&
        checkpoint.taskId &&
        !terminalReview(checkpoint.state)
      ) {
        await request(path() + ':cancel', {}, true).catch(() => undefined);
        await request(path(), undefined, true)
          .then(bind)
          .catch(() => undefined);
      }
    }
  }
}
