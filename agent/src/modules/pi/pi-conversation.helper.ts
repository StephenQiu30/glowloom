import {randomUUID} from 'node:crypto';
import type {Agent, AgentEvent} from '@earendil-works/pi-agent-core';
import type {Message, UserMessage} from '@earendil-works/pi-ai';
import {z} from 'zod';
import {collectAssistantText} from './pi-tool-bridge.helper.js';

export interface PiLiveInput {
  seq: number;
  requestId: string;
  mode: 'steer' | 'follow_up';
  content: string;
  timestamp: number;
}

/** The run owner reads durable submissions only at native Pi boundaries. */
export interface PiLiveInputs {
  open(attempt: string): Promise<void>;
  read(attempt: string, after: number): Promise<PiLiveInput[]>;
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
  text: z.string().max(8192).optional(),
});

export type PiTurn = z.infer<typeof piTurnSchema>;

/**
 * Only Pi owns scheduling. A mailbox item is correlated by object identity,
 * never by text or timestamp. Inclusion requires a projected user message AND
 * a successful provider response. Nothing here retries a dispatch.
 */
export function createPiConversation(live?: PiLiveInputs) {
  const attempt = randomUUID();
  let messageId = randomUUID();
  let cursor = 0;
  let opened = false;
  const ids = new WeakMap<UserMessage, string>();
  const turns: PiTurn[] = [];
  let projected: string[] = [];
  let pending: string[] = [];

  const receive = async (agent: Agent) => {
    if (!live) return;
    for (const item of await live.read(attempt, cursor)) {
      if (item.seq <= cursor) continue;
      cursor = item.seq;
      const message: UserMessage = {
        role: 'user',
        content: item.content,
        timestamp: item.timestamp,
      };
      ids.set(message, item.requestId);
      if (item.mode === 'steer') agent.steer(message);
      else agent.followUp(message);
    }
  };

  return {
    attempt,
    turns,
    get messageId() {
      return messageId;
    },
    project(messages: readonly Message[]) {
      projected = messages.flatMap(m => {
        const id = m.role === 'user' && ids.get(m);
        return id && pending.includes(id) ? [id] : [];
      });
      if (projected.length !== pending.length)
        throw new Error('agent_input_not_projected');
    },
    async observe(agent: Agent, event: AgentEvent, signal: AbortSignal) {
      if (signal.aborted) return;
      if (event.type === 'agent_start' && live) {
        await live.open(attempt);
        opened = true;
        await receive(agent);
      } else if (event.type === 'turn_start') {
        messageId = randomUUID();
      } else if (
        event.type === 'message_end' &&
        event.message.role === 'user'
      ) {
        const id = ids.get(event.message);
        if (id) pending.push(id);
      } else if (
        event.type === 'message_end' &&
        event.message.role === 'assistant'
      ) {
        const msg = event.message;
        if (
          msg.stopReason !== 'stop' &&
          msg.stopReason !== 'toolUse' &&
          msg.stopReason !== 'length'
        )
          return;
        if (projected.length)
          await live?.included(attempt, messageId, projected);
      } else if (
        event.type === 'turn_end' &&
        event.message.role === 'assistant'
      ) {
        const msg = event.message;
        if (
          msg.stopReason !== 'stop' &&
          msg.stopReason !== 'toolUse' &&
          msg.stopReason !== 'length'
        )
          return;
        const tools = event.toolResults.flatMap(result =>
          result.role === 'toolResult'
            ? [
                {
                  id: result.toolCallId,
                  name: result.toolName,
                  isError: result.isError,
                },
              ]
            : [],
        );
        // No hidden reasoning, arguments, tool bodies, binaries, signatures or system prompts.
        const text =
          msg.stopReason === 'stop' && !tools.length
            ? collectAssistantText([msg]).trim()
            : '';
        turns.push({
          messageId,
          timestamp: msg.timestamp,
          inputIds: projected,
          stop: msg.stopReason,
          tools,
          ...(text ? {text: Array.from(text).slice(0, 4096).join('')} : {}),
        });
        pending = [];
        projected = [];
        if (msg.stopReason !== 'length') await receive(agent);
      }
    },
    async close() {
      if (opened) await live?.close(attempt);
    },
  };
}
