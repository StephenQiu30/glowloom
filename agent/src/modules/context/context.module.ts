import {Module} from '@nestjs/common';
import {ReasoningModule} from '@/modules/reasoning/reasoning.module.js';
import {ContextAssemblerService} from '@/modules/context/context-assembler.service.js';
import {ContextCompactorService} from '@/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '@/modules/context/token-budget.service.js';

@Module({
  imports: [ReasoningModule],
  providers: [
    TokenBudgetService,
    ContextAssemblerService,
    ContextCompactorService,
  ],
  exports: [
    TokenBudgetService,
    ContextAssemblerService,
    ContextCompactorService,
  ],
})
export class ContextModule {}
