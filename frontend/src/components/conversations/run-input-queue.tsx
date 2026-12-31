import { MessageQueue } from "@/components/ui/assistant-ui/elements/message-queue";
import type { LiveItem } from "./conversation-live";
import { useRunInputWithdrawal } from "./run-input-withdrawals";

// Only authenticated run.input.queued events enter the list. Keep its rows
// separate from confirmed messages, so collapsing it cannot hide an answer.
export function RunInputQueue({
  items: received,
  runID,
}: {
  runID: string;
  items: Extract<LiveItem, { kind: "user" }>[];
}) {
  const withdrawal = useRunInputWithdrawal();
  const items = received.filter((item) => !withdrawal?.removed(runID, item.id));
  return (
    <MessageQueue
      queued={items}
      label={(item) =>
        item.mode === "steer" ? "调整本轮 · 已排队" : "追问 · 已排队"
      }
      onCancel={withdrawal?.runID === runID ? withdrawal.start : undefined}
      pendingId={withdrawal?.pendingId}
      disabled={withdrawal?.busy}
    />
  );
}
