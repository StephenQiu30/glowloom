import type {Message} from '@earendil-works/pi-ai';
import {z} from 'zod';
import type {HistoryTurn} from '@/modules/context/summary-source.helper.js';
import {piTurnSchema} from '@/modules/pi/pi-conversation.helper.js';
import {
  assistantMessage,
  piModelFromKey,
} from '@/modules/pi/pi-gateway.adapter.js';

const stored = z.object({
  version: z.literal(1),
  items: z.array(piTurnSchema).min(1).max(32),
});
const inputs = z
  .array(
    z.object({
      request_id: z.uuid(),
      content: z.string().min(1).max(8000),
      message_id: z.uuid(),
      timestamp: z.number().int().nonnegative(),
    }),
  )
  .max(16);

export interface PiHistoryRow {
  episodeId?: string | null;
  episodeVersion?: string | null;
  goal: string;
  content: string;
  revision: bigint;
  model: string | null;
  created: Date;
  replied: Date;
  transcript: unknown;
  inputs: unknown;
}

export function historyAssistant(
  text: string,
  timestamp: number,
  model: string,
) {
  const message = assistantMessage(piModelFromKey(model));
  message.timestamp = timestamp;
  if (text) message.content.push({type: 'text', text});
  return message;
}

/** Project complete, authorized turns to public dialogue. Tool steps, partial
 * answers, signature metadata and internal drafts never enter a reader's task. */
export function readerDialogue(
  history: readonly Message[],
  sizes: readonly number[],
  limit: number,
) {
  const pairs: Message[][] = [];
  let end = history.length;
  if (sizes.reduce((sum, size) => sum + size, 0) !== end) return [];
  for (const size of sizes.slice(-limit).reverse()) {
    if (!Number.isSafeInteger(size) || size < 2) return [];
    const turn = history.slice(end - size, end);
    end -= size;
    const question = turn[0];
    const answer = turn.at(-1);
    if (
      question?.role !== 'user' ||
      answer?.role !== 'assistant' ||
      answer.stopReason !== 'stop'
    )
      continue;
    const prompt = turn
      .flatMap(message =>
        message.role === 'user' && typeof message.content === 'string'
          ? [message.content]
          : [],
      )
      .join('\n');
    const text = answer.content
      .flatMap(block => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    if (!prompt.trim() || !text.trim()) continue;
    pairs.push([
      {role: 'user', content: prompt, timestamp: question.timestamp},
      historyAssistant(text, answer.timestamp, answer.model),
    ]);
  }
  return pairs.reverse().flat();
}

/** Only a completed, version-matched branch can supply these rows. Old text
 * stays text. Tool data and signatures never cross the authorization window. */
export function restorePiHistory(row: PiHistoryRow): HistoryTurn[] {
  const parsed = stored.safeParse(row.transcript);
  const accepted = inputs.safeParse(row.inputs);
  const model = row.model || 'history';
  const messages: Message[] = [];
  const userText = [row.goal];
  const assistantText: string[] = [];
  const consumed = new Set<string>();
  if (parsed.success && accepted.success) {
    for (const turn of parsed.data.items) {
      for (const id of turn.inputIds) {
        const item = accepted.data.find(
          e => e.request_id === id && e.message_id === turn.messageId,
        );
        if (!item || consumed.has(id)) return [];
        consumed.add(id);
        userText.push(item.content);
        messages.push({
          role: 'user',
          content: item.content,
          timestamp: item.timestamp,
        });
      }
      if (turn.tools.length && turn.stop === 'toolUse') {
        const call = historyAssistant('', turn.timestamp, model);
        call.stopReason = 'toolUse';
        const seen = new Set<string>();
        for (const tool of turn.tools) {
          if (seen.has(tool.id) || !/^[a-zA-Z0-9_.:-]+$/.test(tool.name))
            return [];
          seen.add(tool.id);
          call.content.push({
            type: 'toolCall',
            id: tool.id,
            name: tool.name,
            arguments: {},
          });
        }
        messages.push(call);
        for (const tool of turn.tools) {
          messages.push({
            role: 'toolResult',
            toolCallId: tool.id,
            toolName: tool.name,
            timestamp: turn.timestamp,
            isError: tool.isError,
            content: [
              {
                type: 'text',
                text: tool.isError
                  ? '历史调用出错，详情已省略。'
                  : '历史工具回执，参数及内容已省略。当前状态须重新读取。',
              },
            ],
          });
        }
      }
      if (
        turn.text &&
        turn !== parsed.data.items.at(-1) &&
        turn.stop === 'stop'
      ) {
        messages.push(historyAssistant(turn.text, turn.timestamp, model));
        assistantText.push(turn.text);
      }
    }
  }
  const last = historyAssistant(row.content, row.replied.getTime(), model);
  if (parsed.success && parsed.data.items.at(-1)?.stop === 'length')
    last.stopReason = 'length';
  messages.push(last);
  assistantText.push(row.content);
  const scope = {
    ...(row.episodeId ? {episodeId: row.episodeId} : {}),
    ...(row.episodeVersion ? {episodeVersion: row.episodeVersion} : {}),
  };
  return [
    {
      ...scope,
      role: 'user',
      sequence: Number(row.revision) * 2 - 1,
      content: userText.join('\n'),
      messages: [
        {role: 'user', content: row.goal, timestamp: row.created.getTime()},
      ],
    },
    {
      ...scope,
      role: 'assistant',
      sequence: Number(row.revision) * 2,
      content: assistantText.join('\n'),
      messages,
    },
  ];
}
