import { z } from 'zod';

const proposalInputSchema = z.object({
  runId: z.string(),
  projectId: z.string(),
  goal: z.string(),
  estimatedCostMicros: z.number().int().nonnegative().default(0),
  requiresApproval: z.boolean().default(true),
});

const approvalSuspendSchema = z.object({
  runId: z.string(),
  proposalSummary: z.string(),
  estimatedCostMicros: z.number().int().nonnegative(),
  reason: z.string(),
});

const approvalResumeSchema = z.object({
  approved: z.boolean(),
  decisionId: z.string(),
  reviewerNote: z.string().optional(),
});

const deliveryOutputSchema = z.object({
  runId: z.string(),
  status: z.enum(['completed', 'rejected']),
  decisionId: z.string().optional(),
  summary: z.string(),
});

export type CreativeDeliveryOutcome =
  | {
      status: 'suspended';
      suspendPayload: z.infer<typeof approvalSuspendSchema>;
    }
  | {
      status: 'success';
      result: z.infer<typeof deliveryOutputSchema>;
    };

export const creativeDeliveryWorkflow = {
  id: 'creative-delivery-workflow' as const,
  async createRun() {
    let proposal:
      | {
          runId: string;
          projectId: string;
          proposalSummary: string;
          estimatedCostMicros: number;
          requiresApproval: boolean;
        }
      | undefined;

    return {
      async start(params: {
        inputData: z.input<typeof proposalInputSchema>;
      }): Promise<CreativeDeliveryOutcome> {
        const input = proposalInputSchema.parse(params.inputData);
        proposal = {
          runId: input.runId,
          projectId: input.projectId,
          proposalSummary: `Production proposal for: ${input.goal}`,
          estimatedCostMicros: input.estimatedCostMicros,
          requiresApproval: input.requiresApproval,
        };
        if (!proposal.requiresApproval) {
          return {
            status: 'success',
            result: deliveryOutputSchema.parse({
              runId: proposal.runId,
              status: 'completed',
              summary: `Auto-executed: ${proposal.proposalSummary}`,
            }),
          };
        }
        return {
          status: 'suspended',
          suspendPayload: approvalSuspendSchema.parse({
            runId: proposal.runId,
            proposalSummary: proposal.proposalSummary,
            estimatedCostMicros: proposal.estimatedCostMicros,
            reason: 'creator_approval_required',
          }),
        };
      },
      async resume(params: {
        step?: string;
        resumeData: z.input<typeof approvalResumeSchema>;
      }): Promise<CreativeDeliveryOutcome> {
        if (!proposal) throw new Error('Workflow has not started');
        const resume = approvalResumeSchema.parse(params.resumeData);
        if (!resume.approved) {
          return {
            status: 'success',
            result: deliveryOutputSchema.parse({
              runId: proposal.runId,
              status: 'rejected',
              decisionId: resume.decisionId,
              summary: resume.reviewerNote ?? 'Rejected by creator',
            }),
          };
        }
        return {
          status: 'success',
          result: deliveryOutputSchema.parse({
            runId: proposal.runId,
            status: 'completed',
            decisionId: resume.decisionId,
            summary: `Approved and executed: ${proposal.proposalSummary}`,
          }),
        };
      },
    };
  },
};
