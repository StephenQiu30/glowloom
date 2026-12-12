import { Injectable } from '@nestjs/common';
import type { RunIdentityHeaders } from '../../infrastructure/go-business/run-identity.types.js';
import {
  createBusinessMcpClient,
  createCanvasMcpClient,
  type BusinessMcpConfig,
  type McpExecutableTool,
  type OfficialMcpClient,
} from '../../infrastructure/go-business/business-mcp.client.js';

export interface ActiveMcpSession {
  tools: Record<string, McpExecutableTool>;
  close(): Promise<void>;
}

/**
 * Manages official `@modelcontextprotocol/sdk` Streamable HTTP sessions
 * connecting Agent to Go internal Business MCP (`/internal/agent-mcp`) and
 * dedicated Canvas MCP (`/internal/canvas-mcp`) with guaranteed cleanup.
 */
@Injectable()
export class McpSessionManagerService {
  async openGoSession(
    config: BusinessMcpConfig,
    identity: RunIdentityHeaders,
  ): Promise<ActiveMcpSession> {
    const businessClient: OfficialMcpClient = createBusinessMcpClient(
      config,
      identity,
    );
    const canvasClient: OfficialMcpClient | undefined =
      config.enableCanvasMcp === false || !config.canvasMcpOrigin
        ? undefined
        : createCanvasMcpClient(config, identity);

    try {
      const [businessTools, canvasTools] = await Promise.all([
        businessClient.listTools(),
        canvasClient
          ? canvasClient.listTools().catch(async () => {
              await canvasClient.disconnect().catch(() => undefined);
              return {} as Record<string, McpExecutableTool>;
            })
          : Promise.resolve({} as Record<string, McpExecutableTool>),
      ]);
      return {
        tools: { ...businessTools, ...canvasTools },
        close: async () => {
          await Promise.allSettled([
            businessClient.disconnect(),
            ...(canvasClient ? [canvasClient.disconnect()] : []),
          ]);
        },
      };
    } catch (error: unknown) {
      await Promise.allSettled([
        businessClient.disconnect(),
        ...(canvasClient ? [canvasClient.disconnect()] : []),
      ]);
      throw error;
    }
  }

  async openCanvasSession(
    config: BusinessMcpConfig,
    identity: RunIdentityHeaders,
  ): Promise<ActiveMcpSession> {
    const client: OfficialMcpClient = createCanvasMcpClient(config, identity);
    try {
      const tools = await client.listTools();
      return {
        tools,
        close: () => client.disconnect(),
      };
    } catch (error: unknown) {
      await client.disconnect().catch(() => undefined);
      throw error;
    }
  }
}
