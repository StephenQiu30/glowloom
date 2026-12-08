import { Module } from '@nestjs/common';
import { HitlCheckpointService } from './hitl-checkpoint.service.js';
import { HitlPolicyEngineService } from './hitl-policy.service.js';
import { HitlRepository } from './hitl.repository.js';

@Module({
  providers: [HitlRepository, HitlPolicyEngineService, HitlCheckpointService],
  exports: [HitlRepository, HitlPolicyEngineService, HitlCheckpointService],
})
export class HitlModule {}
