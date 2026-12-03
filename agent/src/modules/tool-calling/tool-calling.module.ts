import { Module } from '@nestjs/common';
import { ToolPolicyService } from './tool-policy.service.js';

@Module({
  providers: [ToolPolicyService],
  exports: [ToolPolicyService],
})
export class ToolCallingModule {}
