import { Injectable } from '@nestjs/common';
import type { RunIdentityHeaders } from '../gateway/business-gateway.provider.js';
import {
  createBusinessMcpClient,
  type BusinessMcpConfig,
  type McpExecutableTool,
  type OfficialMcpClient,
} from '../../infrastructure/go-business/mcp-business.client.js';

export interface ActiveMcpSession {
  tools: Record<string, McpExecutableTool>;
  close(): Promise<void>;
}

/**
 * Manages official `@modelcontextprotocol/sdk` Streamable HTTP sessions
 * connecting Agent to Go internal MCP (Canvas manipulation, Project Evidence,
 * Business Operations) with guaranteed cleanup.
 */
@Injectable()
export class McpSessionManagerService {
  async openGoSession(
    config: BusinessMcpConfig,
    identity: RunIdentityHeaders,
  ): Promise<ActiveMcpSession> {
    const client: OfficialMcpClient = createBusinessMcpClient(config, identity);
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
