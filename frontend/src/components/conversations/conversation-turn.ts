import { piTranscript, type LiveItem } from "./conversation-live";
import { terminalStatuses, type ConversationRun } from "./conversation-state";

export type ActivityPart = Extract<LiveItem, { kind: "tools" | "commentary" }>;
type Reply = { id: string; text: string };
type UserInput = Extract<LiveItem, { kind: "user" }>;
type ActivityRow = {
  kind: "activity";
  id: string;
  parts: ActivityPart[];
  decisions: string[];
  current: boolean;
};
type TurnRow =
  | Exclude<LiveItem, ActivityPart>
  | ActivityRow
  | { kind: "queue"; items: UserInput[] }
  | { kind: "committed"; message: Reply; index: number };

// Only public assistant parts can be concatenated, copied, quoted or applied.
// In particular, a sibling operation sharing the message ID is not prose.
function assistantReplies(parts: API.PublicMessage[]) {
  const grouped = new Map<string, API.PublicMessage[]>();
  for (const part of parts) {
    if (part.kind !== "assistant") continue;
    const group = grouped.get(part.message_id);
    if (group) group.push(part);
    else grouped.set(part.message_id, [part]);
  }
  return Array.from(grouped, ([id, group]) => ({
    id,
    text: group
      .sort((a, b) => a.part_index - b.part_index)
      .map((part) => part.content)
      .join(""),
  })).filter((reply) => reply.text.trim());
}

// A decision records an action, never the private answer. Attach it to the
// work being reviewed. An input joins the conversation only when accepted.
function addDecisions(rows: TurnRow[], snapshot: API.RunSnapshot) {
  const events = snapshot.events ?? [];
  if (!events.some((e) => e.event_type === "interaction.resolved")) return;
  const groups = new Map<string, ActivityRow>();
  for (const row of rows) if (row.kind === "activity") groups.set(row.id, row);
  const current = rows.findLast((row) => row.kind === "activity");
  if (current?.kind !== "activity") return;
  const seen = new Set<string>();
  let group = groups.get("root") ?? current;
  for (const { event_type, payload } of events) {
    if (
      event_type === "run.input.included" &&
      Array.isArray(payload.request_ids)
    ) {
      for (const id of payload.request_ids)
        group = groups.get("input/" + id) ?? group;
    }
    if (
      event_type !== "interaction.resolved" ||
      typeof payload.action !== "string"
    )
      continue;
    if (typeof payload.decision_id === "string") {
      if (seen.has(payload.decision_id)) continue;
      seen.add(payload.decision_id);
    }
    group.decisions.push(payload.action);
  }
}

// The segment key follows the last real conversation boundary, not an event
// counter. Refreshing the snapshot must not unmount an expanded disclosure.
export function conversationTurn(run: ConversationRun) {
  const messages = assistantReplies(run.messages);
  const streaming =
    !terminalStatuses.has(run.snapshot.state.status) && !messages.length
      ? run.streaming
      : undefined;
  const interrupted =
    !messages.length && run.interruptedMessages?.length
      ? { messages: run.interruptedMessages }
      : undefined;
  const transcript = piTranscript(run.snapshot, streaming ?? interrupted);
  const rows: TurnRow[] = [];
  const pending: TurnRow[] = [];
  const queued: UserInput[] = [];
  let parts: ActivityPart[] = [];
  let segment = "root";
  let liveReply: Extract<LiveItem, { kind: "assistant" }> | undefined;
  function finishSegment(current: boolean) {
    if (current || parts.length)
      rows.push({
        kind: "activity",
        id: segment,
        parts,
        current,
        decisions: [],
      });
    if (liveReply) rows.push(liveReply);
    parts = [];
    liveReply = undefined;
  }
  for (const item of transcript) {
    if (item.kind === "user") {
      if (item.state === "queued") {
        queued.push(item);
        continue;
      }
      if (item.state !== "included") {
        // An unconfirmed follow-up cannot precede the answer to the prior ask.
        pending.push(item);
        continue;
      }
      finishSegment(false);
      rows.push(item);
      segment = "input/" + item.id;
    } else if (item.kind === "assistant") {
      if (streaming || interrupted) {
        if (liveReply) {
          const prior = liveReply;
          finishSegment(false);
          segment = "after/" + prior.id;
        }
        liveReply = item;
      } else {
        finishSegment(false);
        rows.push(item);
        segment = "after/" + item.id;
      }
    } else {
      parts.push(item);
    }
  }
  const hasReply = Boolean(liveReply || messages.length);
  finishSegment(true);
  addDecisions(rows, run.snapshot);
  messages.forEach((message, index) =>
    rows.push({ kind: "committed", message, index }),
  );
  rows.push(...pending);
  // Mirror the harness scheduler. A correction takes the next step, while
  // follow-ups run after the answer. Each priority preserves submission order.
  if (queued.length)
    rows.push({
      kind: "queue",
      items: queued.sort(
        (a, b) =>
          Number(a.mode === "follow_up") - Number(b.mode === "follow_up"),
      ),
    });
  return { rows, messages, hasReply, streaming };
}
