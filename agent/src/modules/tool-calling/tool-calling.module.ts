import {Module} from '@nestjs/common';
import {ToolOrchestratorService} from '@/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '@/modules/tool-calling/tool-policy.service.js';

@Module({
  providers: [ToolPolicyService, ToolOrchestratorService],
  exports: [ToolPolicyService, ToolOrchestratorService],
})
export class ToolCallingModule {}
