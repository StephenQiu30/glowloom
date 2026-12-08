import { Module } from '@nestjs/common';
import { ToolOrchestratorService } from './tool-orchestrator.service.js';
import { ToolPolicyService } from './tool-policy.service.js';

@Module({
  providers: [ToolPolicyService, ToolOrchestratorService],
  exports: [ToolPolicyService, ToolOrchestratorService],
})
export class ToolCallingModule {}
