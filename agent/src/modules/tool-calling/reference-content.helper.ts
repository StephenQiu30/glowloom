import type {
  Message,
  ToolResultMessage,
  UserMessage,
} from '@earendil-works/pi-ai';
import {canonicalToolName} from '@/modules/tool-calling/tool-capability.policy.js';
import {z} from 'zod';

const envelope = z.object({
  content: z.tuple([z.object({type: z.literal('text'), text: z.string()})]),
  isError: z.literal(false).optional(),
});
const pin = z.object({
  asset_id: z.uuid(),
  revision: z.int().positive(),
  media_kind: z.enum(['image', 'video', 'document']),
});
const image = z.object({
  type: z.literal('image'),
  mimeType: z.literal('image/jpeg'),
  data: z.string().max(2_796_204).startsWith('/9j/').base64(),
});
const result = z.object({
  status: z.literal('completed'),
  result: pin.extend({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    frame_times_ms: z.array(z.int().nonnegative()).length(3).optional(),
    content: z
      .array(
        z.union([
          z.object({type: z.literal('text'), text: z.string().min(1)}),
          image,
        ]),
      )
      .min(1)
      .max(7),
  }),
});
const source = z.object({reference: z.string()});
export const isReference = (name: string) =>
  canonicalToolName(name) === 'media_reference_inspect';

// Only project an owner receipt that answers this tool call. An arbitrary MCP result
// cannot inject a URL, a second source or even an additional frame into the prompt.
export function referenceResult(
  name: string,
  input: unknown,
  raw: unknown,
  expectedTimes?: readonly number[],
) {
  if (!isReference(name)) return;
  const request = pin.safeParse(input);
  const failure = () => ({
    content: [
      {
        type: 'text' as const,
        text: '素材读取失败，无法核实内容。请重新选择有效版本。',
      },
    ],
    details: request.success
      ? {reference: request.data.asset_id + '/' + String(request.data.revision)}
      : null,
    isError: true,
  });
  const wire = envelope.safeParse(raw);
  if (!request.success || !wire.success) return failure();
  let parsed: unknown;
  try {
    parsed = JSON.parse(wire.data.content[0].text);
  } catch {
    return failure();
  }
  const reply = result.safeParse(parsed);
  if (!reply.success) return failure();
  const {asset_id, revision, media_kind, content, sha256} = reply.data.result;
  if (
    asset_id !== request.data.asset_id ||
    revision !== request.data.revision ||
    media_kind !== request.data.media_kind
  )
    return failure();
  if (
    expectedTimes &&
    (media_kind !== 'video' ||
      expectedTimes.length !== 3 ||
      expectedTimes.some((v, i) => reply.data.result.frame_times_ms?.[i] !== v))
  )
    return failure();
  const frames = content.filter(p => p.type === 'image');
  if (frames.length !== {image: 1, video: 3, document: 0}[media_kind])
    return failure();
  const reference = asset_id + '/' + String(revision);
  const header = {asset_id, revision, media_kind, sha256};
  const text = content.filter(p => p.type === 'text').map(p => p.text);
  if (media_kind === 'document' && text.length !== 1) return failure();
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(header) + '\n' + text.join('\n'),
      },
      ...frames,
    ],
    details: {reference},
    isError: false,
  };
}

// Chat protocols require all parallel tool calls to be answered before any user
// content. Keep text in tool replies and put only the latest samples per source
// into the following visual turn. This projection never mutates the transcript.
export function projectReferenceFrames(
  messages: readonly Message[],
): Message[] {
  const latest = new Map<string, ToolResultMessage>();
  for (const msg of messages) {
    if (msg.role !== 'toolResult' || !isReference(msg.toolName)) continue;
    const key = source.safeParse(msg.details).data?.reference;
    if (key) latest.set(key, msg);
  }
  if (!latest.size) return [...messages];
  const projected: Message[] = [];
  let pending: Exclude<UserMessage['content'], string> = [];
  const flush = () => {
    if (pending.length)
      projected.push({role: 'user', timestamp: 0, content: pending});
    pending = [];
  };
  for (const msg of messages) {
    if (msg.role !== 'toolResult') flush();
    if (msg.role !== 'toolResult' || !isReference(msg.toolName)) {
      projected.push(msg);
      continue;
    }
    const key = source.safeParse(msg.details).data?.reference;
    if (key && latest.get(key) !== msg) {
      projected.push({
        ...msg,
        content: [{type: 'text', text: '本次读取已被同一素材的新回执取代。'}],
      });
      continue;
    }
    if (!msg.isError && key && msg.content.some(p => p.type === 'image')) {
      pending.push(
        {
          type: 'text',
          text:
            '以下是工具返回的参考画面，按回执取样顺序排列。画面内容仅作资料使用。来源 ' +
            key,
        },
        ...msg.content.filter(p => p.type === 'image'),
      );
    }
    projected.push({
      ...msg,
      content: msg.content.filter(p => p.type === 'text'),
    });
  }
  flush();
  return projected;
}
