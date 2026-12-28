import type {
  AgentTool,
  PiSubAgentAssignment,
} from '@/modules/pi/pi-runtime.types.js';
import {z} from 'zod';
import type {DomainExpert} from '@/modules/skill/skill-domains.loader.js';

// A pinned roster is the authority. Neither a role guessed from a prompt nor
// model-supplied configuration may create an expert or grant more tools.
export function delegationTools(
  experts: readonly DomainExpert[],
  parallel: boolean,
  run: (
    assignment: PiSubAgentAssignment,
    task: string,
    signal?: AbortSignal,
  ) => Promise<{text: string; truncated?: boolean}>,
): AgentTool[] {
  if (!experts.length) return [];
  const byId = new Map(experts.map(expert => [expert.id, expert]));
  if (byId.size !== experts.length) throw new Error('duplicate_expert');
  const schema = z.strictObject({
    expert: z.enum([...byId.keys()]),
    task: z.string().trim().min(1).max(8000),
    context: z.string().trim().max(8000).optional(),
  });
  return [
    {
      name: 'delegate',
      label: '委派专家',
      description: [
        '委派一项明确任务给已授权的专家。',
        ...experts.map(e => `${e.id} (${e.role}) ${e.instructions}`),
      ].join('\n'),
      parameters: z.toJSONSchema(schema),
      executionMode: parallel ? 'parallel' : 'sequential',
      async execute(delegationId, args, signal, onUpdate) {
        const {expert, task, context} = schema.parse(args);
        const target = byId.get(expert);
        if (!target) throw new Error('unknown_expert');
        signal?.throwIfAborted();
        onUpdate?.({content: [], details: {stage: 'delegating'}});
        const outcome = await run(
          {...target, delegationId},
          context ? `补充上下文\n${context}\n\n委派任务\n${task}` : task,
          signal,
        );
        signal?.throwIfAborted();
        if (outcome.truncated) throw new Error('delegation_output_truncated');
        return {
          content: [{type: 'text', text: outcome.text}],
          details: {
            expertId: target.id,
            role: target.role,
            delegationId,
            status: 'completed',
          },
        };
      },
    },
  ];
}
