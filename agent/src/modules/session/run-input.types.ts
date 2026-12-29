import {z} from 'zod';

export const runInputSchema = z.strictObject({
  attempt: z.uuid(),
  request_id: z.uuid(),
  mode: z.enum(['steer', 'follow_up']),
  content: z
    .string()
    .trim()
    .min(1)
    .refine(v => !v.includes('\0') && Array.from(v).length <= 4000),
});
export type RunInput = z.infer<typeof runInputSchema>;

export const runInputTargetSchema = runInputSchema.pick({
  attempt: true,
  request_id: true,
});
export type RunInputTarget = z.infer<typeof runInputTargetSchema>;
