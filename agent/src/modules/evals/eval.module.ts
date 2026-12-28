import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {Module, type DynamicModule} from '@nestjs/common';
import {HitlModule} from '@/modules/hitl/hitl.module.js';
import {CitationVerifierService} from '@/modules/context/citation-verifier.service.js';
import {ToolCallingModule} from '@/modules/tool-calling/tool-calling.module.js';
import {EvalCaptureService} from '@/modules/evals/eval-capture.service.js';
import {EvalRepository} from '@/modules/evals/eval.repository.js';
import {EvalRunnerService} from '@/modules/evals/eval-runner.service.js';
import {GraderRegistryService} from '@/modules/evals/grader-registry.service.js';

@Module({
  imports: [HitlModule, ToolCallingModule],
  providers: [
    CitationVerifierService,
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
export class EvalModule {
  static register(prompts?: PromptRegistry): DynamicModule {
    return {
      module: EvalModule,
      providers: prompts ? [{provide: PromptRegistry, useValue: prompts}] : [],
    };
  }
}
