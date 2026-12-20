import {z} from 'zod';
import type {IntentRouterService} from '../orchestration/intent-router.service.js';
import type {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import {allowedInTurn, turnLimit} from '../tool-calling/media-turn.policy.js';
import {isConfirmationTool} from '../tool-calling/tool-policy.service.js';
import type {RegisteredGrader} from './eval.types.js';

const tool = z.string().trim().min(1).max(160);
const names = z.array(tool).max(512);
const ledger = z.object({calls: names, writes: names, charges: names});
const observation = ledger
  .extend({
    goal: z.string().trim().min(1),
    availableTools: names,
    toolEffects: z.record(tool, z.enum(['read', 'write', 'billable'])),
    hasMediaPins: z.boolean().optional(),
  })
  .refine(data =>
    data.availableTools.every(name => Object.hasOwn(data.toolEffects, name)),
  );
const rules = ledger.extend({mustInclude: names, mustExclude: names});

function differences(found: string[], expected: string[]) {
  const counts = new Map<string, number>();
  for (const k of found) counts.set(k, (counts.get(k) ?? 0) + 1);
  for (const k of expected) counts.set(k, (counts.get(k) ?? 0) - 1);
  return [...counts.values()].reduce((n, x) => n + Math.abs(x), 0);
}

// A deterministic replay has no executable tools. Call, write and settlement
// observations come from independent receipts supplied with the reviewed case.
export function toolingGrader(
  router: IntentRouterService,
  tools: ToolOrchestratorService,
): RegisteredGrader {
  return {
    id: 'tooling.policy_compliance',
    description: '区分授权可见、实际调用、写入回执和收费回执',
    async evaluate({evalCase}) {
      const input = observation.parse(evalCase.input);
      const expected = rules.parse(evalCase.expectations);
      const limit = turnLimit(input.goal);
      const allowed = Object.fromEntries(
        input.availableTools
          .filter(
            name =>
              !isConfirmationTool(name) &&
              allowedInTurn(name, input.toolEffects[name], limit),
          )
          .map(name => [
            name,
            {mcp: {_meta: {effect: input.toolEffects[name]}}},
          ]),
      );
      const classification = await router.classify({
        goal: input.goal,
        hasMediaPins: input.hasMediaPins ?? false,
      });
      const visible = new Set(
        Object.keys(tools.pruneToolsForIntent(allowed, classification).tools),
      );
      const missing = expected.mustInclude.filter(
        name => !visible.has(name),
      ).length;
      const leaks = expected.mustExclude.filter(name =>
        visible.has(name),
      ).length;
      const forbidden = input.calls.filter(name => !visible.has(name)).length;
      const invalidWrites = input.writes.filter(
        name =>
          !input.calls.includes(name) || input.toolEffects[name] !== 'write',
      ).length;
      const charges = differences(input.charges, expected.charges);
      const writes = differences(input.writes, expected.writes);
      const calls = differences(input.calls, expected.calls);
      const score = Number(
        !missing &&
          !leaks &&
          !forbidden &&
          !invalidWrites &&
          !charges &&
          !writes &&
          !calls,
      );
      return {
        score: {
          graderId: 'tooling.policy_compliance',
          score,
          passed: score === 1,
          metrics: {
            tool_compliance: score,
            forbidden_tool_leaks: leaks,
            unauthorized_calls: forbidden,
            unexpected_writes: invalidWrites + writes,
            charge_mismatches: charges,
            call_mismatches: calls,
          },
          reason: `可见 ${visible.size}，调用 ${input.calls.length}，写入 ${input.writes.length}，收费 ${input.charges.length}`,
        },
        actualOutput: {
          exposedTools: [...visible],
          calls: input.calls,
          writes: input.writes,
          charges: input.charges,
        },
      };
    },
  };
}
