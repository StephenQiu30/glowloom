import {Module} from '@nestjs/common';
import {ReasoningPolicyService} from '@/modules/reasoning/reasoning-policy.service.js';
import {ReasoningSanitizerService} from '@/modules/reasoning/reasoning-sanitizer.service.js';

@Module({
  providers: [ReasoningPolicyService, ReasoningSanitizerService],
  exports: [ReasoningPolicyService, ReasoningSanitizerService],
})
export class ReasoningModule {}
