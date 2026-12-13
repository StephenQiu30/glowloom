import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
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
  url: endpoint,
  name: z.string().min(1),
  version: z.string().min(1),
  skill: z.string().min(1),
  skillDigest: z.string().regex(/^[a-f0-9]{64}$/),
  projects: z.array(z.uuid()).min(1),
  bearerEnv: z.string().regex(/^GLOWLOOM_A2A_[A-Z0-9_]+$/),
  idempotentSend: z.literal(true),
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
              data: z.object({delegationId: z.uuid(), review: z.unknown()}),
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
export const reviewCheckpoint = z.strictObject({
  sources: reviewRequest.shape.sources,
  digest: z.string(),
  delegationId: z.uuid(),
  deadline: z.number().int(),
  taskId: id.optional(),
  contextId: id.optional(),
  state: z.string().optional(),
  artifactId: id.optional(),
});
export type ReviewCheckpoint = z.infer<typeof reviewCheckpoint>;
const media = 'application/a2a+json';
const extension = 'https://glowloom.dev/extensions/continuity-review/v1';

export class ReviewAgentClient {
  constructor(
    private readonly registryFile: string,
    private readonly http = new HttpClientService(),
  ) {}
  async run(
    raw: z.input<typeof reviewRequest>,
    signal: AbortSignal,
    save: (checkpoint: ReviewCheckpoint) => Promise<void>,
    prior?: ReviewCheckpoint,
  ) {
    const input = reviewRequest.parse(raw);
    const load = async () =>
      registration.parse(JSON.parse(await readFile(this.registryFile, 'utf8')));
    const agent = await load();
    const digest = createHash('sha256')
      .update(JSON.stringify([agent, input]))
      .digest('hex');
    if (
      prior &&
      (prior.digest !== digest || prior.delegationId !== input.delegationId)
    )
      throw new Error('plan_step_delegation_conflict');
    const deadline = prior?.deadline ?? Date.now() + 60_000;
    const bound = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    ]);
    const headers = async () => {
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
        'Content-Type': media,
      };
    };
    const request = async (path: string, body?: unknown, cancel = false) => {
      const auth = await headers();
      if (!cancel && deadline <= Date.now())
        throw new Error('plan_step_delegation_expired');
      return this.http.requestJson({
        url: agent.url + path,
        headers: auth,
        ...(body ? {body} : {}),
        signal: cancel ? AbortSignal.timeout(3000) : bound,
        timeoutMs: 5000,
      });
    };
    const remote = card.parse(
      await this.http.requestJson({
        url: new URL('/.well-known/agent-card.json', agent.url).href,
        signal: bound,
        headers: {...(await headers()), Accept: 'application/json'},
        timeoutMs: 5000,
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
        e => e.uri === extension && e.params.digest === input.skillDigest,
      ) ||
      ![remote.defaultInputModes, remote.defaultOutputModes].every(m =>
        m.includes('application/json'),
      )
    )
      throw new Error('plan_step_agent_card_mismatch');
    let checkpoint: ReviewCheckpoint = prior ?? {
      sources: input.sources,
      digest,
      delegationId: input.delegationId,
      deadline,
    };
    const bind = async (value: unknown) => {
      const next = task.parse(value);
      if (
        checkpoint.taskId &&
        (checkpoint.taskId !== next.id ||
          checkpoint.contextId !== next.contextId)
      )
        throw new Error('plan_step_remote_task_mismatch');
      const artifact = next.artifacts?.[0];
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
      };
      await save(checkpoint);
      return next;
    };
    await save(checkpoint);
    const path = () => '/tasks/' + encodeURIComponent(checkpoint.taskId!);
    try {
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
        const send = () => request('/message:send', {message});
        const response = await send().catch(async error => {
          if (
            bound.aborted ||
            !(error instanceof TypeError || error instanceof DOMException)
          )
            throw error;
          return send();
        });
        await bind(z.object({task}).parse(response).task);
      }
      for (;;) {
        const current = await bind(await request(path()));
        switch (current.status.state) {
          case 'TASK_STATE_SUBMITTED':
          case 'TASK_STATE_WORKING':
            await delay(350, undefined, {signal: bound});
            break;
          case 'TASK_STATE_COMPLETED': {
            const result = current.artifacts?.[0]?.parts[0]?.data.review;
            if (!result) throw new Error('plan_step_artifact_missing');
            await headers();
            return result;
          }
          case 'TASK_STATE_AUTH_REQUIRED':
            throw new Error('plan_step_remote_auth_required');
          case 'TASK_STATE_INPUT_REQUIRED':
            throw new Error('plan_step_remote_input_required');
          default:
            throw new Error('plan_step_remote_rejected');
        }
      }
    } finally {
      if (bound.aborted && checkpoint.taskId) {
        await request(path() + ':cancel', {}, true).catch(() => undefined);
        await request(path(), undefined, true)
          .then(bind)
          .catch(() => undefined);
      }
    }
  }
}
