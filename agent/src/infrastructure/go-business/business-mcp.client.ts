import {
  operationCheckpoint,
  sceneProjectionDigest,
  lookupOperation,
  type OperationJournal,
  type OperationCheckpoint,
} from './operation-receipt.client.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {jsonSchema} from 'ai';
import {z} from 'zod';
import {HttpClientService} from '../http/http-client.service.js';
import type {RunIdentityHeaders} from './run-identity.types.js';

import type {BusinessClientConfig} from './business-client.config.js';

const capabilityKey = 'glowloom.dev/capability';
const capabilitySchema = z.strictObject({
  capability_id: z.string().min(1),
  contract_version: z.literal('v1'),
  effect: z.enum(['read', 'write', 'billable']),
  replay: z.enum(['safe', 'idempotent', 'unsafe']),
});

function pinCapability(name: string, meta?: Record<string, unknown>) {
  if (!meta || !(capabilityKey in meta)) return undefined;
  const contract = capabilitySchema.parse(meta[capabilityKey]);
  if (contract.capability_id !== name || contract.effect !== meta.effect)
    throw new Error('capability_contract_mismatch');
  return Object.freeze(contract);
}

export interface BusinessMcpConfig extends BusinessClientConfig {
  canvasMcpOrigin?: string;
  enableCanvasMcp?: boolean;
}

export interface McpExecutableTool {
  description?: string;
  inputSchema: ReturnType<typeof jsonSchema>;
  mcp: {
    annotations?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  };
  execute(
    input: unknown,
    context?: {
      operationKey?: string;
      journal?: OperationJournal;
      toolCallId?: string;
      abortSignal?: AbortSignal;
    },
  ): Promise<unknown>;
}

export interface McpServerTarget {
  url: URL;
  requestInit?: RequestInit;
  fetch?: typeof globalThis.fetch;
}

export interface McpClientOptions {
  business?: {config: BusinessClientConfig; runId: string};
  id: string;
  timeout?: number;
  servers: Record<string, McpServerTarget>;
}

/**
 * Official `@modelcontextprotocol/sdk` Streamable HTTP client wrapper.
 * Supports multi-server namespacing, cursor pagination, structuredContent,
 * AbortSignal propagation, and clean connection teardown.
 */
export class OfficialMcpClient {
  private readonly connections = new Map<
    string,
    {ready: Promise<Client>; transport: StreamableHTTPClientTransport}
  >();
  private readonly timeoutMs: number;

  constructor(private readonly options: McpClientOptions) {
    this.timeoutMs = options.timeout ?? 15_000;
  }

  private connectServer(
    serverId: string,
    target: McpServerTarget,
    signal?: AbortSignal,
  ) {
    const existing = this.connections.get(serverId);
    if (existing) return existing.ready;

    const client = new Client(
      {name: this.options.id, version: '2.0.0'},
      {capabilities: {}},
    );
    const transport = new StreamableHTTPClientTransport(target.url, {
      ...(target.requestInit ? {requestInit: target.requestInit} : {}),
      ...(target.fetch ? {fetch: target.fetch} : {}),
    });
    // Concurrent receipt lookups for a Run share one initialized transport.
    const ready = client
      .connect(transport, {
        timeout: this.timeoutMs,
        ...(signal ? {signal} : {}),
      })
      .then(
        () => client,
        async error => {
          if (this.connections.get(serverId)?.transport === transport)
            this.connections.delete(serverId);
          await transport.close().catch(() => undefined);
          throw error;
        },
      );
    this.connections.set(serverId, {ready, transport});
    return ready;
  }

  // Canvas owns its receipts even when project authority lives in the business service.
  async readCanvasReceipt(op: OperationCheckpoint, signal?: AbortSignal) {
    const target = this.options.servers.canvas;
    const runId = this.options.business?.runId;
    if (!target || !runId || op.owner !== 'canvas')
      throw new Error('invalid_canvas_operation');
    const uri =
      'glowloom://canvas/receipts/' +
      z.uuid().parse(op.callId) +
      '/' +
      z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .parse(op.inputHash);
    const client = await this.connectServer('canvas', target, signal);
    const result = await client.readResource(
      {uri},
      {timeout: this.timeoutMs, ...(signal ? {signal} : {})},
    );
    const content = result.contents[0];
    if (!content || content.uri !== uri || !('text' in content))
      throw new Error('canvas_receipt_invalid');
    const receipt = z
      .object({
        root_run_id: z.literal(runId),
        submission_id: z.uuid(),
        receipt_id: z.uuid(),
        kind: z.literal('tool'),
        name: z.literal(op.name),
        status: z.literal('completed'),
        call: z.object({
          call_id: z.literal(op.callId),
          task_id: z.literal(runId),
          checkpoint_id: z.uuid(),
          attempt: z.literal(1),
          contract_version: z.literal(op.contractVersion),
          input_hash: z.literal(op.inputHash),
        }),
        result: z.record(z.string(), z.unknown()),
      })
      .parse(JSON.parse(content.text));
    if (receipt.submission_id !== receipt.call.checkpoint_id)
      throw new Error('canvas_receipt_invalid');
    return receipt;
  }

  async listTools(): Promise<Record<string, McpExecutableTool>> {
    const allTools: Record<string, McpExecutableTool> = Object.create(null);

    await Promise.all(
      Object.entries(this.options.servers).map(async ([serverId, target]) => {
        const client = await this.connectServer(serverId, target);
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor ? {cursor} : undefined, {
            timeout: this.timeoutMs,
          });
          for (const tool of page.tools) {
            const key = `${serverId}_${tool.name}`;
            const capability = pinCapability(tool.name, tool._meta);
            const rawSchema =
              tool.inputSchema && typeof tool.inputSchema === 'object'
                ? tool.inputSchema
                : {type: 'object', properties: {}};
            allTools[key] = {
              ...(tool.description ? {description: tool.description} : {}),
              inputSchema: jsonSchema(
                rawSchema as Parameters<typeof jsonSchema>[0],
              ),
              mcp: {
                ...(tool.annotations
                  ? {
                      annotations: tool.annotations as unknown as Record<
                        string,
                        unknown
                      >,
                    }
                  : {}),
                ...(tool._meta
                  ? {_meta: tool._meta as Record<string, unknown>}
                  : {}),
              },
              execute: async (input, context) => {
                const args =
                  input && typeof input === 'object' && !Array.isArray(input)
                    ? (input as Record<string, unknown>)
                    : {};
                const send = () =>
                  client.callTool(
                    {
                      name: tool.name,
                      arguments: args,
                      ...(capability
                        ? {
                            _meta: {
                              [capabilityKey]: capability,
                              ...(capability.effect === 'write' &&
                              context?.operationKey
                                ? {
                                    'glowloom.dev/operation-key':
                                      context.operationKey,
                                  }
                                : {}),
                            },
                          }
                        : {}),
                    },
                    undefined,
                    {
                      timeout: this.timeoutMs,
                      ...(context?.abortSignal
                        ? {signal: context.abortSignal}
                        : {}),
                    },
                  );
                const business = this.options.business;
                if (
                  !business ||
                  !context?.journal ||
                  !context.operationKey ||
                  capability?.effect !== 'write'
                )
                  return send();
                const op = operationCheckpoint(
                  business.runId,
                  tool.name,
                  context.operationKey,
                  args,
                );
                if (serverId === 'canvas') {
                  op.owner = 'canvas';
                  if (op.name === 'create_scene') {
                    const digest = sceneProjectionDigest(args.nodes);
                    if (digest) op.sceneDigest = digest;
                  }
                }
                await context.journal(op);
                context.abortSignal?.throwIfAborted();
                const result = await send().catch(() => undefined);
                if (result?.isError) return result;
                const receipt = z
                  .object({
                    receipt_id: z.uuid(),
                    run_id: z.literal(business.runId),
                    call_id: z.literal(op.callId),
                    input_hash: z.literal(op.inputHash),
                  })
                  .safeParse(result?._meta?.['glowloom.dev/receipt']);
                if (result && receipt.success) {
                  await context.journal(op, receipt.data.receipt_id);
                  return result;
                }
                context.abortSignal?.throwIfAborted();
                const stored = await (
                  op.owner === 'canvas'
                    ? this.readCanvasReceipt(op, context.abortSignal)
                    : lookupOperation(
                        business.config,
                        business.runId,
                        op,
                        context.abortSignal,
                      )
                ).catch(() => undefined);
                if (!stored)
                  throw new Error('plan_step_write_receipt_unconfirmed');
                await context.journal(op, stored.receipt_id);
                if (op.owner === 'canvas')
                  return {structuredContent: stored.result, content: []};
                return {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: stored.status,
                        result: stored.result,
                      }),
                    },
                  ],
                };
              },
            };
          }
          cursor = page.nextCursor;
        } while (cursor);
      }),
    );

    return allTools;
  }

  async disconnect(): Promise<void> {
    const entries = [...this.connections.values()];
    this.connections.clear();
    await Promise.allSettled(
      entries.map(async ({ready, transport}) => {
        const client = await ready;
        await client.close().catch(() => undefined);
        await transport.close().catch(() => undefined);
      }),
    );
  }
}

export type MCPClient = OfficialMcpClient;

export function createBusinessMcpClient(
  config: BusinessMcpConfig,
  identity: RunIdentityHeaders,
): OfficialMcpClient {
  const headers = buildMcpIdentityHeaders(config, identity);

  return new OfficialMcpClient({
    ...(identity.runId ? {business: {config, runId: identity.runId}} : {}),
    id: `glowloom-business-mcp-${identity.runId ?? identity.projectId}`,
    timeout: config.timeoutMs ?? 15_000,
    servers: {
      glowloom: {
        url: new URL(`${config.businessOrigin}/internal/agent-mcp`),
        requestInit: {headers},
      },
    },
  });
}

export function createCanvasMcpClient(
  config: BusinessMcpConfig,
  identity:
    | RunIdentityHeaders
    | {runId: string; projectId?: never; traceparent?: string},
): OfficialMcpClient {
  if (!config.canvasMcpOrigin) {
    throw new Error('Canvas MCP origin is required');
  }
  const url = new URL(`${config.canvasMcpOrigin}/internal/canvas-mcp`);
  const http = new HttpClientService();
  const fetchCanvas = http.createControlledFetch({allowPrivateNetwork: true});
  const fetchWithGrant: typeof globalThis.fetch = async (input, init) => {
    if (!identity.runId) throw new Error('Canvas MCP requires an admitted run');
    const request = input instanceof Request ? input : undefined;
    const requestURL = new URL(input instanceof Request ? input.url : input);
    if (
      requestURL.origin !== url.origin ||
      requestURL.pathname !== url.pathname
    ) {
      throw new Error('Unexpected Canvas MCP destination');
    }
    const signal = init?.signal ?? request?.signal;
    const grant = await http.requestJson({
      method: 'POST',
      url: `${config.businessOrigin}/internal/agent-business/canvas-grants`,
      headers: {
        Authorization: `Bearer ${config.businessToken}`,
        'X-Agent-Audience': 'agent-business',
      },
      body: {run_id: identity.runId},
      schema: z.object({grant_id: z.string().uuid()}),
      ...(config.timeoutMs ? {timeoutMs: config.timeoutMs} : {}),
      ...(signal ? {signal} : {}),
    });
    if (!grant) throw new Error('Canvas grant was not issued');
    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set('Authorization', `Bearer ${grant.grant_id}`);
    if (identity.traceparent) headers.set('traceparent', identity.traceparent);
    return fetchCanvas(input, {...init, headers});
  };
  return new OfficialMcpClient({
    ...(identity.runId ? {business: {config, runId: identity.runId}} : {}),
    id: `glowloom-canvas-mcp-${identity.runId ?? identity.projectId}`,
    timeout: config.timeoutMs ?? 15_000,
    servers: {canvas: {url, fetch: fetchWithGrant}},
  });
}

function buildMcpIdentityHeaders(
  config: BusinessMcpConfig,
  identity: RunIdentityHeaders,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.businessToken}`,
    'X-Agent-Audience': 'agent-business',
    'X-Glowloom-Actor-Id': identity.actorId,
    'X-Glowloom-Org-Id': identity.orgId,
    'X-Glowloom-Scope-Id': identity.scopeId,
    'X-Glowloom-Project-Id': identity.projectId,
  };
  if (identity.runId) {
    headers['X-Glowloom-Run-Id'] = identity.runId;
  }
  if (identity.traceparent) {
    headers.traceparent = identity.traceparent;
  }
  return headers;
}
