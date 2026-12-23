import type {AssistantMessage} from '@earendil-works/pi-ai';
import type {
  ConversationView,
  EntryId,
  LiveState,
  TaskId,
  ToolSlot,
} from '@earendil-works/pi-durable';

export type HarnessProjectedEvent =
  | {
      type: 'assistant.delta';
      conversationId: number;
      textDelta: string;
      fullText: string;
    }
  | {
      type: 'tool.status';
      conversationId: number;
      callId: string;
      toolName: string;
      status: ToolSlot['status'];
      taskId?: TaskId;
    }
  | {
      type: 'approval.parked';
      conversationId: number;
      callId: string;
      toolName: string;
      taskId?: TaskId;
    }
  | {
      type: 'compaction.active';
      conversationId: number;
      activeCount: number;
    }
  | {
      type: 'entry.committed';
      conversationId: number;
      entryId: EntryId;
      kind: string;
    }
  | {
      type: 'run.failed';
      conversationId: number;
      reason: string;
      detail?: string;
    };

export function extractAssistantText(
  message: AssistantMessage | undefined,
): string {
  if (!message || !Array.isArray(message.content)) return '';
  let out = '';
  for (const part of message.content) {
    if (part.type === 'text') {
      out += part.text;
    }
  }
  return out;
}

/**
 * Projects official Pi Durable `ConversationView` snapshots (delivered by
 * `Conversation.watch()`) into incremental, idempotent SSE-ready events for
 * Glowloom's UI / gRPC stream layer.
 */
export class PiHarnessEventProjector {
  private lastStreamText = '';
  private lastSeenEntryId = 0;
  private lastFailedTaskId: number | undefined;
  private lastCompactionCount = 0;
  private readonly toolStatuses = new Map<string, ToolSlot['status']>();

  project(view: ConversationView): HarnessProjectedEvent[] {
    const events: HarnessProjectedEvent[] = [];
    const conversationId = view.conversation.id as number;
    const live = view.docs['pi.live'] as LiveState | undefined;

    // 1. Committed entries (append-only monotonic EntryId)
    for (const entry of view.entries) {
      const id = entry.id as number;
      if (id > this.lastSeenEntryId) {
        this.lastSeenEntryId = id;
        events.push({
          type: 'entry.committed',
          conversationId,
          entryId: entry.id,
          kind: entry.kind,
        });
      }
    }

    // 2. Streaming assistant text delta from LiveDoc
    const partial = live?.generation?.message as AssistantMessage | undefined;
    if (partial) {
      const fullText = extractAssistantText(partial);
      if (fullText.length > this.lastStreamText.length) {
        const textDelta = fullText.startsWith(this.lastStreamText)
          ? fullText.slice(this.lastStreamText.length)
          : fullText;
        this.lastStreamText = fullText;
        if (textDelta) {
          events.push({
            type: 'assistant.delta',
            conversationId,
            textDelta,
            fullText,
          });
        }
      }
    } else if (!live?.run) {
      this.lastStreamText = '';
    }

    // 3. Tool round slots (including durable `sleeping` approval park)
    const activeCallIds = new Set<string>();
    for (const slot of live?.tools ?? []) {
      activeCallIds.add(slot.callId);
      const prev = this.toolStatuses.get(slot.callId);
      if (prev !== slot.status) {
        this.toolStatuses.set(slot.callId, slot.status);
        events.push({
          type: 'tool.status',
          conversationId,
          callId: slot.callId,
          toolName: slot.name,
          status: slot.status,
          ...(slot.taskId !== undefined ? {taskId: slot.taskId} : {}),
        });
        if (slot.status === 'sleeping') {
          events.push({
            type: 'approval.parked',
            conversationId,
            callId: slot.callId,
            toolName: slot.name,
            ...(slot.taskId !== undefined ? {taskId: slot.taskId} : {}),
          });
        }
      }
    }
    for (const key of this.toolStatuses.keys()) {
      if (!activeCallIds.has(key)) {
        this.toolStatuses.delete(key);
      }
    }

    // 4. Live compaction status
    const compactionCount = live?.compactions?.length ?? 0;
    if (compactionCount !== this.lastCompactionCount) {
      this.lastCompactionCount = compactionCount;
      events.push({
        type: 'compaction.active',
        conversationId,
        activeCount: compactionCount,
      });
    }

    // 5. Run failure notification
    const failure = live?.runFailure;
    if (failure && (failure.taskId as number) !== this.lastFailedTaskId) {
      this.lastFailedTaskId = failure.taskId as number;
      events.push({
        type: 'run.failed',
        conversationId,
        reason: failure.reason,
        ...(failure.detail ? {detail: failure.detail} : {}),
      });
    }

    return events;
  }
}
