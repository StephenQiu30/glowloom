import {Injectable} from '@nestjs/common';
import {
  createCanvasImageAgent,
  type CanvasImageAgent,
} from '../delegation/canvas-image-agent.client.js';
import type {RunIdentityHeaders} from '../../infrastructure/go-business/run-identity.types.js';
import {
  createBusinessMcpClient,
  createCanvasMcpClient,
  type BusinessMcpConfig,
  type McpExecutableTool,
  type OfficialMcpClient,
} from '../../infrastructure/go-business/business-mcp.client.js';

export interface ActiveMcpSession {
  canvasAgent?: CanvasImageAgent;
  readCanvasReceipt?: OfficialMcpClient['readCanvasReceipt'];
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
        tools: {...businessTools, ...canvasTools},
        ...(canvasClient && identity.runId
          ? {
              canvasAgent: createCanvasImageAgent(config, {
                ...identity,
                runId: identity.runId,
              }),
            }
          : {}),
        ...(canvasClient
          ? {
              readCanvasReceipt:
                canvasClient.readCanvasReceipt.bind(canvasClient),
            }
          : {}),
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
}
