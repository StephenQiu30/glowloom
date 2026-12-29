import {z} from 'zod';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';

export interface PiLiveInput {
  seq: number;
  requestId: string;
  mode: 'steer' | 'follow_up';
  content: string;
  timestamp: number;
}

/** The run owner reads durable submissions only at native Pi Harness boundaries. */
export interface PiLiveInputs {
  open(attempt: string): Promise<void>;
  /** At a final boundary null means the owner atomically sealed an empty inbox. */
  read(
    attempt: string,
    after: number,
    closeIfEmpty?: boolean,
  ): Promise<PiLiveInput[] | null>;
  /** Reserve a buffered entry just before Pi receives it. A withdrawn entry is skipped. */
  claim(attempt: string, requestId: string): Promise<boolean>;
  included(attempt: string, messageId: string, ids: string[]): Promise<void>;
  close(attempt: string): Promise<void>;
}

export const piTurnSchema = z.object({
  messageId: z.uuid(),
  timestamp: z.number().int().nonnegative(),
  inputIds: z.array(z.string().max(64)).max(16),
  stop: z.enum(['stop', 'length', 'toolUse']),
  tools: z
    .array(
      z.object({
        id: z.string().min(1).max(512),
        name: z.string().min(1).max(128),
        isError: z.boolean(),
      }),
    )
    .max(64),
  text: z.string().max(AGENT_RUNTIME_DEFAULTS.maxTurnTextChars).optional(),
});

export type PiTurn = z.infer<typeof piTurnSchema>;
