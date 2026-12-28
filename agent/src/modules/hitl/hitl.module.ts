import {Module} from '@nestjs/common';
import {HitlCheckpointService} from '@/modules/hitl/hitl-checkpoint.service.js';
import {HitlPolicyEngineService} from '@/modules/hitl/hitl-policy.service.js';
import {HitlRepository} from '@/modules/hitl/hitl.repository.js';

@Module({
  providers: [HitlRepository, HitlPolicyEngineService, HitlCheckpointService],
  exports: [HitlRepository, HitlPolicyEngineService, HitlCheckpointService],
})
export class HitlModule {}
