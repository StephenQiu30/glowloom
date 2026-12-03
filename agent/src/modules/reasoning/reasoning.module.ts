import { Module } from '@nestjs/common';
import { ReasoningPolicyService } from './reasoning-policy.service.js';
import { ReasoningSanitizerService } from './reasoning-sanitizer.service.js';

@Module({
  providers: [ReasoningPolicyService, ReasoningSanitizerService],
  exports: [ReasoningPolicyService, ReasoningSanitizerService],
})
export class ReasoningModule {}
