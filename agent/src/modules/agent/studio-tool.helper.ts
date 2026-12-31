import {isMcpToolError} from '@/common/mcp-envelope.helper.js';
import {findToolByCanonicalName} from '@/modules/tool-calling/tool-capability.policy.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import {executable} from '@/modules/mcp/media-result-reference.helper.js';
import type {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';

export type StudioToolContext = {
  runId: string;
  studioDraftTitle?: string | undefined;
  signal: AbortSignal;
  budget: RunLoopBudget;
  tools: Record<string, unknown>;
  publish: (event: string, data: Record<string, unknown>) => void;
  waitingApproval?: () => boolean;
};

// The caller supplies only producer tools already scoped to this run.
export function studioTool(input: StudioToolContext, scope = 'canvas') {
  const {tools, signal, budget, publish, runId} = input;
  const attempt = runIdentifier(runId, 'studio:' + scope);
  return (name: string) => {
    const found = findToolByCanonicalName(tools, name);
    const key = found?.key ?? name;
    const fn = found?.tool;
    if (!executable(fn) || ('requireApproval' in fn && fn.requireApproval))
      throw new Error('studio_tool_unavailable');
    return async (data: unknown, extra: Record<string, unknown> = {}) => {
      signal.throwIfAborted();
      if (!budget.takeToolCall()) throw new Error('plan_step_budget_exhausted');
      const id = runIdentifier(runId, 'studio:' + key);
      const event = {
        role: 'producer',
        attempt,
        message_id: attempt,
        tool_call_id: id,
        tool_name: key,
      };
      let failed = true;
      const start = Date.now();
      publish('tool.started', event);
      try {
        const output = await fn.execute(data, {
          toolCallId: id,
          abortSignal: signal,
          ...extra,
        });
        signal.throwIfAborted();
        if (isMcpToolError(output)) throw new Error('studio_tool_failed');
        failed = false;
        return output;
      } finally {
        publish('tool.completed', {
          ...event,
          is_error: failed && !input.waitingApproval?.(),
          duration_ms: Date.now() - start,
        });
      }
    };
  };
}
