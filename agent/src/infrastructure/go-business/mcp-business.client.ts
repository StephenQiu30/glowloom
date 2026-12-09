import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { jsonSchema } from 'ai';
import { z } from 'zod';
import { HttpClientService } from '../http/http-client.service.js';
import type { RunIdentityHeaders } from './run-identity.types.js';

export interface BusinessMcpConfig {
  businessOrigin: string;
  canvasMcpOrigin?: string;
  enableCanvasMcp?: boolean;
  businessToken: string;
  timeoutMs?: number;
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
    context?: { toolCallId?: string; abortSignal?: AbortSignal },
  ): Promise<unknown>;
}

export interface McpServerTarget {
  url: URL;
  requestInit?: RequestInit;
  fetch?: typeof globalThis.fetch;
}

export interface McpClientOptions {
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
    { client: Client; transport: StreamableHTTPClientTransport }
  >();
  private readonly timeoutMs: number;

  constructor(private readonly options: McpClientOptions) {
    this.timeoutMs = options.timeout ?? 15_000;
  }

  private async connectServer(serverId: string, target: McpServerTarget) {
    const existing = this.connections.get(serverId);
    if (existing) return existing.client;

    const client = new Client(
      { name: this.options.id, version: '2.0.0' },
      { capabilities: {} },
    );
    const transport = new StreamableHTTPClientTransport(target.url, {
      ...(target.requestInit ? { requestInit: target.requestInit } : {}),
      ...(target.fetch ? { fetch: target.fetch } : {}),
    });
    await client.connect(transport);
    this.connections.set(serverId, { client, transport });
    return client;
  }

  async listTools(): Promise<Record<string, McpExecutableTool>> {
    const allTools: Record<string, McpExecutableTool> = Object.create(null);

    await Promise.all(
      Object.entries(this.options.servers).map(async ([serverId, target]) => {
        const client = await this.connectServer(serverId, target);
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor ? { cursor } : undefined, {
            timeout: this.timeoutMs,
          });
          for (const tool of page.tools) {
            const key = `${serverId}_${tool.name}`;
            const rawSchema =
              tool.inputSchema && typeof tool.inputSchema === 'object'
                ? tool.inputSchema
                : { type: 'object', properties: {} };
            allTools[key] = {
              ...(tool.description ? { description: tool.description } : {}),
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
                  ? { _meta: tool._meta as Record<string, unknown> }
                  : {}),
              },
              execute: async (input, context) => {
                const args =
                  input && typeof input === 'object' && !Array.isArray(input)
                    ? (input as Record<string, unknown>)
                    : {};
                return client.callTool(
                  { name: tool.name, arguments: args },
                  undefined,
                  {
                    timeout: this.timeoutMs,
                    ...(context?.abortSignal
                      ? { signal: context.abortSignal }
                      : {}),
                  },
                );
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
      entries.map(async ({ client, transport }) => {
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
    id: `glowloom-business-mcp-${identity.runId ?? identity.projectId}`,
    timeout: config.timeoutMs ?? 15_000,
    servers: {
      glowloom: {
        url: new URL(`${config.businessOrigin}/internal/agent-mcp`),
        requestInit: { headers },
      },
    },
  });
}

export function createCanvasMcpClient(
  config: BusinessMcpConfig,
  identity: RunIdentityHeaders,
): OfficialMcpClient {
  if (config.canvasMcpOrigin) {
    const url = new URL(`${config.canvasMcpOrigin}/internal/canvas-mcp`);
    const http = new HttpClientService();
    const fetchWithGrant: typeof globalThis.fetch = async (input, init) => {
      if (!identity.runId)
        throw new Error('Canvas MCP requires an admitted run');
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
        body: { run_id: identity.runId },
        schema: z.object({ grant_id: z.string().uuid() }),
        ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!grant) throw new Error('Canvas grant was not issued');
      const headers = new Headers(init?.headers ?? request?.headers);
      headers.set('Authorization', `Bearer ${grant.grant_id}`);
      if (identity.traceparent)
        headers.set('traceparent', identity.traceparent);
      return globalThis.fetch(input, { ...init, headers, redirect: 'error' });
    };
    return new OfficialMcpClient({
      id: `glowloom-canvas-mcp-${identity.runId ?? identity.projectId}`,
      timeout: config.timeoutMs ?? 15_000,
      servers: { canvas: { url, fetch: fetchWithGrant } },
    });
  }
  const headers = buildMcpIdentityHeaders(config, identity);

  return new OfficialMcpClient({
    id: `glowloom-canvas-mcp-${identity.runId ?? identity.projectId}`,
    timeout: config.timeoutMs ?? 15_000,
    servers: {
      canvas: {
        url: new URL(`${config.businessOrigin}/internal/canvas-mcp`),
        requestInit: { headers },
      },
    },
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
