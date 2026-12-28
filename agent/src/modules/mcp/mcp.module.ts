import {Module} from '@nestjs/common';
import {McpSessionManagerService} from '@/modules/mcp/mcp-session.service.js';

@Module({
  providers: [McpSessionManagerService],
  exports: [McpSessionManagerService],
})
export class McpModule {}
