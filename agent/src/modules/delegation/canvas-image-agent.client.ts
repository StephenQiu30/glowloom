import {z} from 'zod';
import {canvasGrantHeaders} from '../../infrastructure/go-business/canvas-grant.client.js';
import type {BusinessMcpConfig} from '../../infrastructure/go-business/business-mcp.client.js';
import type {OperationCheckpoint} from '../../infrastructure/go-business/operation-receipt.client.js';
import {AGENT_RUNTIME_DEFAULTS} from '../../config/agent-defaults.config.js';
import {HttpClientService} from '../../infrastructure/http/http-client.service.js';
import {UpstreamHttpError} from '../../infrastructure/http/http.errors.js';

const base = '/internal/canvas-a2a';
const skill = 'resolve-image-target';
const extension = 'https://glowloom.dev/extensions/canvas-image-target/v1';
const json = 'application/a2a+json';
const decimal = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.int().positive());
const artifact = z.strictObject({
  receiptId: z.uuid(),
  canvasId: z.uuid(),
  nodeId: z.uuid(),
  promptNodeId: z.uuid(),
  revision: decimal,
  commitSeq: decimal,
});

export type VerifiedImageTarget = z.infer<typeof artifact>;

export interface CanvasImageAgent {
  discover(signal: AbortSignal): Promise<void>;
  resolve(
    canvasId: string,
    operation: OperationCheckpoint,
    receiptId: string,
    signal: AbortSignal,
  ): Promise<VerifiedImageTarget>;
}

// This internal specialist can resolve a committed graph only. Never follow a
// URL from a card or pass author text, model output or a service token to it.
export function createCanvasImageAgent(
  config: BusinessMcpConfig,
  identity: {runId: string; traceparent?: string},
  http = new HttpClientService(),
): CanvasImageAgent {
  if (!config.canvasMcpOrigin) throw new Error('canvas_agent_unavailable');
  const origin = new URL(config.canvasMcpOrigin).origin;
  const runId = z.uuid().parse(identity.runId);
  const modes = z.tuple([z.literal('application/json')]);
  const card = z.object({
    name: z.string().trim().min(1).max(128),
    version: z
      .string()
      .regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/),
    supportedInterfaces: z.tuple([
      z.object({
        protocolBinding: z.literal('HTTP+JSON'),
        protocolVersion: z.literal('1.0'),
        url: z.literal(origin + base),
      }),
    ]),
    defaultInputModes: modes,
    defaultOutputModes: modes,
    securitySchemes: z.object({
      bearer: z.strictObject({
        httpAuthSecurityScheme: z.object({scheme: z.literal('Bearer')}),
      }),
    }),
    security: z.tuple([z.strictObject({bearer: z.tuple([])})]),
    capabilities: z.object({
      extensions: z.tuple([
        z.object({
          uri: z.literal(extension),
          required: z.literal(true),
          params: z.object({readOnly: z.literal(true), version: z.literal(1)}),
        }),
      ]),
    }),
    skills: z.tuple([z.object({id: z.literal(skill)})]),
  });
  let ready = false;
  const request = async (path: string, signal: AbortSignal, body?: unknown) => {
    signal.throwIfAborted();
    const headers = await canvasGrantHeaders(http, config, identity, signal);
    return http.requestJson({
      url: origin + path,
      signal,
      timeoutMs:
        config.timeoutMs ?? AGENT_RUNTIME_DEFAULTS.canvasAgentTimeoutMs,
      headers: {
        ...headers,
        'A2A-Version': '1.0',
        'A2A-Extensions': extension,
        Accept: path.startsWith(base) ? json : 'application/json',
        ...(body ? {'Content-Type': json} : {}),
      },
      ...(body ? {body} : {}),
    });
  };
  return {
    async discover(signal) {
      if (ready) return;
      card.parse(await request('/.well-known/agent-card.json', signal));
      ready = true;
    },
    async resolve(canvasId, op, receiptId, signal) {
      if (
        !ready ||
        op.owner !== 'canvas' ||
        op.name !== 'create_scene' ||
        op.contractVersion !== 'v1'
      )
        throw new Error('canvas_agent_reference_invalid');
      const messageId = z.uuid().parse(op.callId);
      const inputHash = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(op.inputHash);
      const id = messageId + '.' + inputHash;
      const path = base + '/tasks/' + id;
      const task = z.object({
        id: z.literal(id),
        contextId: z.literal(runId),
        status: z.object({state: z.literal('TASK_STATE_COMPLETED')}),
        artifacts: z.tuple([
          z.object({
            artifactId: z.literal(receiptId),
            name: z.literal(skill),
            parts: z.tuple([
              z.object({
                mediaType: z.literal('application/json'),
                data: artifact,
              }),
            ]),
          }),
        ]),
      });
      const message = {
        messageId,
        contextId: runId,
        role: 'ROLE_USER',
        parts: [
          {mediaType: 'application/json', data: {skill, canvasId, inputHash}},
        ],
      };
      try {
        // A lost send response may already have completed. Recover only the
        // original task. Never repeat the preceding MCP write on this path.
        const sent = await request(base + '/message:send', signal, {
          message,
        }).catch((error: unknown) => {
          if (
            signal.aborted ||
            !(
              error instanceof TypeError ||
              error instanceof DOMException ||
              (error instanceof UpstreamHttpError && error.retryable)
            )
          )
            throw error;
          return undefined;
        });
        const first =
          sent === undefined ? undefined : z.object({task}).parse(sent).task;
        const current = task.parse(await request(path, signal));
        const result = current.artifacts[0].parts[0].data;
        if (
          result.canvasId !== canvasId ||
          result.receiptId !== receiptId ||
          result.nodeId === result.promptNodeId ||
          (first && JSON.stringify(first) !== JSON.stringify(current))
        )
          throw new Error('canvas_agent_target_mismatch');
        return result;
      } catch (error) {
        if (signal.aborted) {
          const cleanup = AbortSignal.timeout(
            AGENT_RUNTIME_DEFAULTS.a2aCancelTimeoutMs,
          );
          await request(path + ':cancel', cleanup, {}).catch(() => undefined);
          await request(path, cleanup)
            .then(result => task.parse(result))
            .catch(() => undefined);
        }
        throw error;
      }
    },
  };
}
