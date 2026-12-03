import { Module } from '@nestjs/common';
import { ReasoningModule } from '../reasoning/reasoning.module.js';
import { ContextAssemblerService } from './context-assembler.service.js';
import { TokenBudgetService } from './token-budget.service.js';

@Module({
  imports: [ReasoningModule],
  providers: [TokenBudgetService, ContextAssemblerService],
  exports: [TokenBudgetService, ContextAssemblerService],
})
export class ContextModule {}
