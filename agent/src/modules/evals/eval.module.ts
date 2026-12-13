import {Module} from '@nestjs/common';
import {HitlModule} from '../hitl/hitl.module.js';
import {IntentRouterService} from '../orchestration/intent-router.service.js';
import {CitationVerifierService} from '../context/citation-verifier.service.js';
import {ToolCallingModule} from '../tool-calling/tool-calling.module.js';
import {EvalCaptureService} from './eval-capture.service.js';
import {EvalRepository} from './eval.repository.js';
import {EvalRunnerService} from './eval-runner.service.js';
import {GraderRegistryService} from './grader-registry.service.js';

@Module({
  imports: [HitlModule, ToolCallingModule],
  providers: [
    CitationVerifierService,
    IntentRouterService,
    EvalRepository,
    GraderRegistryService,
    EvalRunnerService,
    EvalCaptureService,
  ],
  exports: [
    EvalRepository,
    GraderRegistryService,
    EvalRunnerService,
    EvalCaptureService,
  ],
})
export class EvalModule {}
