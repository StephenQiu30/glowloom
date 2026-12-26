import type { ConversationFilter } from "./conversation-filter";
import type { ConversationController } from "./use-conversation";
import { piTranscript } from "./conversation-live";
import {
  evidenceHidden,
  terminalStatuses,
  isApprovalOutcomeUnknown,
} from "./conversation-state";

type Entry = {
  id: string;
  created_at: string;
} & (
  | { kind: "agent"; summary: API.RunSummary }
  | { kind: Exclude<API.ConversationEntry["kind"], "agent"> }
);

function orderedEntries(c: ConversationController): Entry[] {
  const summaries = new Map(
    c.summaries.map((item) => [item.root_run_id, item]),
  );
  const entries: Entry[] = [];
  for (const entry of c.timeline ?? []) {
    if (entry.kind !== "agent") {
      entries.push({ ...entry, kind: entry.kind });
      continue;
    }
    const summary = summaries.get(entry.id);
    if (summary) {
      entries.push({ ...entry, kind: "agent", summary });
      summaries.delete(entry.id);
    }
  }
  // A newly admitted run can arrive on the event stream before the next page read.
  for (const summary of summaries.values())
    entries.push({
      id: summary.root_run_id,
      kind: "agent",
      created_at: summary.created_at,
      summary,
    });
  return entries;
}

function dayLabel(date: Date, now: Date) {
  if (!Number.isFinite(date.getTime())) return "";
  const year =
    date.getFullYear() === now.getFullYear() ? "" : date.getFullYear() + "年";
  return year + (date.getMonth() + 1) + "月" + date.getDate() + "日";
}
function visibleText(run: ConversationController["runMap"][string]) {
  const { snapshot } = run;
  if (evidenceHidden(snapshot)) return "";
  const parts = new Map<string, string>();
  for (const part of run.messages)
    if (part.kind === "assistant")
      parts.set(
        part.message_id,
        (parts.get(part.message_id) ?? "") + part.content,
      );
  const transcript = piTranscript(
    snapshot,
    terminalStatuses.has(snapshot.state.status) ? undefined : run.streaming,
  );
  return [
    snapshot.input?.plain_text,
    ...parts.values(),
    ...transcript.map((row) => (row.kind === "tools" ? "" : row.text)),
  ].join("\n");
}

export function conversationTimeline(
  c: ConversationController,
  filter: ConversationFilter,
  media: ReadonlyMap<string, string | null>,
  now = new Date(),
) {
  const query = filter.query.trim().toLocaleLowerCase();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - filter.days + 1);
  let day = "",
    pending = false,
    unavailable = false,
    protectedItems = false;
  const earlier: string[] = [];
  // Revisions also advance on stop or approval. Count turns before filtering
  // so narrowing the search or interleaving media never renumbers a reply.
  let turns = 0;
  const rows = orderedEntries(c).map((entry) => {
    const turn = entry.kind === "agent" ? ++turns : undefined;
    const date = new Date(entry.created_at);
    const run = entry.kind === "agent" ? c.runMap[entry.id] : undefined;
    const needsAction =
      run &&
      (!terminalStatuses.has(run.snapshot.state.status) ||
        isApprovalOutcomeUnknown(run.snapshot.state) ||
        c.unresolved?.includes(entry.id));
    let visible =
      (!filter.type || entry.kind === filter.type) &&
      (!filter.days || date >= start);
    if (visible && query) {
      const body =
        entry.kind === "agent"
          ? run
            ? visibleText(run)
            : undefined
          : media.get(entry.id);
      if (run?.older && !evidenceHidden(run.snapshot)) earlier.push(entry.id);
      if (body === undefined && !c.failedHistory?.includes(entry.id))
        pending = true;
      else if (body == null) unavailable = true;
      else visible = body.toLocaleLowerCase().includes(query);
    }
    if (needsAction && !visible) {
      protectedItems = true;
      visible = true;
    }
    const label = dayLabel(date, now);
    const heading = visible && day !== label ? label : "";
    if (visible) day = label;
    return { entry, visible, heading, turn };
  });
  return { rows, pending, earlier, unavailable, protectedItems };
}
