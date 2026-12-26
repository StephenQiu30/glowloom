"use client";
import { useEffect, useEffectEvent } from "react";
import { getAgentRun, subscribeAgentEvents } from "@/api/agent";
import { useRefreshCreditWallet } from "@/components/billing/use-credit-wallet";
import { sseAdapter, type ServerEvent } from "@/lib/request";
import { compareCursor, terminalStatuses } from "./conversation-state";

export function useConversationEvents({
  identity,
  projectID,
  sessionID,
  run,
  refreshKey,
  onSnapshot,
  onEvent,
  onConnection,
}: {
  identity: string;
  projectID: string;
  sessionID: string | null;
  run: API.RunSnapshot | undefined;
  refreshKey: number;
  onSnapshot: (snapshot: API.RunSnapshot) => void;
  onEvent: (event: ServerEvent) => void;
  onConnection: (state: "connected" | "recovering" | "offline") => void;
}) {
  const current = useEffectEvent(() => run);
  const refreshWallet = useEffectEvent(useRefreshCreditWallet());
  const receiveSnapshot = useEffectEvent(onSnapshot),
    receiveEvent = useEffectEvent(onEvent),
    connection = useEffectEvent(onConnection);
  const rid = run?.root_run_id;
  useEffect(() => {
    const snapshot = current();
    if (
      !sessionID ||
      !rid ||
      !snapshot ||
      terminalStatuses.has(snapshot.state.status)
    )
      return;
    const controller = new AbortController();
    let cursor = snapshot.snapshot_cursor,
      failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    let finishing: Promise<boolean> | undefined;
    let refreshed = false;
    async function reload() {
      const next = await getAgentRun(
        { pid: projectID, sid: sessionID!, rid: rid! },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return false;
      receiveSnapshot(next);
      if (compareCursor(next.snapshot_cursor, cursor) > 0)
        cursor = next.snapshot_cursor;
      const done = terminalStatuses.has(next.state.status);
      // The wallet socket may be offline when the run settles or releases a hold.
      if (done && !refreshed) {
        refreshed = true;
        refreshWallet();
      }
      return done;
    }
    const receive = (event: ServerEvent) => {
      const isEphemeral = event.id.startsWith("ephemeral:");
      if (
        controller.signal.aborted ||
        seen.has(event.id) ||
        (!isEphemeral && !/^\d+:\d+$/.test(event.id))
      )
        return;
      seen.add(event.id);
      if (seen.size > 10000) seen.delete(seen.values().next().value!);
      if (!isEphemeral) cursor = event.id;
      receiveEvent(event);
      if (
        !isEphemeral &&
        (event.event === "interaction.requested" ||
          event.event === "interaction.resolved" ||
          event.event === "approval.required" ||
          event.event === "approval.accepted")
      ) {
        // A control notification can precede the next state frame. Only the
        // authorized snapshot supplies the active proposal and revision.
        void reload().catch(() => {
          if (!controller.signal.aborted) connection("recovering");
        });
      }
      if (
        !isEphemeral &&
        !finishing &&
        (["run.completed", "run.failed", "run.cancelled"].includes(
          event.event,
        ) ||
          (event.event === "agent.state" &&
            event.data &&
            typeof event.data === "object" &&
            "status" in event.data &&
            typeof event.data.status === "string" &&
            terminalStatuses.has(event.data.status)))
      ) {
        // A terminal frame can precede text in the same committed batch. Read the
        // complete atomic snapshot before closing this subscription.
        finishing = reload();
        void finishing
          .then((done) => {
            if (controller.signal.aborted) return;
            if (done) {
              connection("connected");
              controller.abort();
            } else {
              finishing = undefined;
              connection("recovering");
            }
          })
          .catch(() => {
            finishing = undefined;
            if (!controller.signal.aborted) connection("recovering");
          });
      }
    };
    const connect = async () => {
      if (controller.signal.aborted) return;
      try {
        connection("connected");
        await subscribeAgentEvents(
          { pid: projectID, sid: sessionID, rid },
          {
            signal: controller.signal,
            headers: { "Last-Event-ID": cursor },
            adapter: sseAdapter(receive),
          },
        );
      } catch {
        if (controller.signal.aborted) return;
      }
      if (controller.signal.aborted) return;
      // EOF often arrives while the terminal snapshot is in flight. Share
      // that read within this subscription only, then retry on failure.
      if (!finishing) connection("recovering");
      try {
        const done = await (finishing ?? reload());
        if (controller.signal.aborted) return;
        if (done) {
          connection("connected");
          controller.abort();
          return;
        }
        failures = 0;
      } catch {
        failures++;
      }
      if (controller.signal.aborted) return;
      if (failures >= 5) {
        connection("offline");
        return;
      }
      timer = setTimeout(() => void connect(), 2000);
    };
    void connect();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [identity, projectID, sessionID, rid, refreshKey]);
}
