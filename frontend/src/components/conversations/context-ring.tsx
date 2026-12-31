import { ContextDisplayRing } from "@/components/ui/assistant-ui/elements/context-display";
import { terminalStatuses } from "./conversation-state";
import { readContextUsage } from "./context-usage";

type ContextRun = Pick<
  API.RunSnapshot,
  "root_run_id" | "session_id" | "events" | "state" | "history_incomplete"
> &
  Partial<Pick<API.RunSnapshot, "messages_page">>;

export function ContextRing({
  run,
  previous,
}: {
  run?: ContextRun;
  previous?: ContextRun;
}) {
  if (!run || run.history_incomplete) return null;
  const completed = run.state?.status === "completed";
  const unsuccessful = !completed && terminalStatuses.has(run.state?.status);
  const data = unsuccessful
    ? undefined
    : readContextUsage(run.events ?? [], run.root_run_id);
  if (
    !data &&
    !unsuccessful &&
    !(
      completed && run.messages_page?.items.some((m) => m.kind === "assistant")
    ) &&
    !run.events?.some((e) => e.event_type === "context.usage")
  )
    return null;
  const earlier =
    unsuccessful &&
    previous &&
    !previous.history_incomplete &&
    previous.session_id === run.session_id &&
    previous.state.status === "completed" &&
    previous.state.execution_revision < run.state.execution_revision
      ? readContextUsage(previous.events ?? [], previous.root_run_id)
      : undefined;
  return (
    <ContextDisplayRing
      usage={data}
      previous={earlier}
      label={completed ? "上次回答" : "本次"}
    />
  );
}
