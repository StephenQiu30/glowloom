"use client";
import { useEffect, useEffectEvent, useRef } from "react";
import { getAgentRun, subscribeAgentEvents } from "@/api/agent";
import { useRefreshCreditWallet } from "@/components/billing/use-credit-wallet";
import { isTransientReadError } from "@/lib/read-error";
import { RequestError, sseAdapter, type ServerEvent } from "@/lib/request";
import { compareCursor, terminalStatuses } from "./conversation-state";

function isTextPart(
  part: unknown,
): part is Record<string, unknown> & { offset: number; delta: string } {
  if (!part || typeof part !== "object") return false;
  const data = part as Record<string, unknown>;
  return (
    !data.replay &&
    !data.delegation_id &&
    typeof data.delta === "string" &&
    !!data.delta &&
    typeof data.offset === "number" &&
    Number.isSafeInteger(data.offset) &&
    data.offset >= 0 &&
    typeof data.message_id === "string" &&
    !!data.message_id
  );
}
function textPart(event: ServerEvent) {
  if (
    event.event !== "assistant.text.delta" ||
    !event.id.startsWith("ephemeral:") ||
    !isTextPart(event.data)
  )
    return;
  return event.data;
}

// Never bridge a gap, a different attempt or another message. In particular
// a later recovery prefix might repair a missing earlier segment on its own.
function joinText(
  first: ServerEvent,
  next: ServerEvent,
): ServerEvent | undefined {
  const a = textPart(first),
    b = textPart(next);
  if (
    !a ||
    !b ||
    a.root_run_id !== b.root_run_id ||
    a.attempt !== b.attempt ||
    a.role !== b.role ||
    a.message_id !== b.message_id ||
    a.message_order !== b.message_order ||
    a.content_index !== b.content_index ||
    a.offset + a.delta.length !== b.offset ||
    (b.prefix !== undefined && a.offset > 0 && a.prefix === undefined) ||
    a.delta.length + b.delta.length > 16384
  )
    return;
  return { ...first, data: { ...a, delta: a.delta + b.delta } };
}

export function useConversationEvents({
  identity,
  projectID,
  sessionID,
  run,
  pendingRunID,
  refreshKey,
  onSnapshot,
  onEvent,
  onConnection,
}: {
  identity: string;
  projectID: string;
  sessionID: string | null;
  run: API.RunSnapshot | undefined;
  pendingRunID?: string | null;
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
  const rid = run?.root_run_id ?? pendingRunID;
  // The first text deltas are transient. Connect as soon as we have an
  // admission receipt, in parallel with the authorized snapshot request.
  const ready = useRef<((snapshot: API.RunSnapshot) => void) | null>(null);
  useEffect(() => {
    const snapshot = current();
    if (
      !sessionID ||
      !rid ||
      (snapshot && terminalStatuses.has(snapshot.state.status))
    )
      return;
    const controller = new AbortController();
    let cursor = snapshot?.snapshot_cursor ?? "0:0",
      failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    let finishing: Promise<boolean> | undefined;
    let terminalSeen = false;
    let refreshed = false;
    let pending: ServerEvent | undefined;
    let frame: number | undefined;
    function flush() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      const event = pending;
      pending = undefined;
      if (event && !controller.signal.aborted) receiveEvent(event);
    }
    let streaming = false;
    let lastActivity = Date.now();
    let checking = false;
    async function reload(terminalOnly = false) {
      const next = await getAgentRun(
        { pid: projectID, sid: sessionID!, rid: rid! },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return false;
      // A silent-stream check must not roll back an active preview or race
      // the newer snapshot requested by a terminal event.
      if (
        terminalOnly &&
        (!streaming ||
          finishing ||
          !terminalStatuses.has(next.state.status) ||
          compareCursor(next.snapshot_cursor, cursor) < 0)
      )
        return false;
      flush();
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
    const dispatch = (event: ServerEvent) => {
      const isEphemeral = event.id.startsWith("ephemeral:");
      if (
        controller.signal.aborted ||
        (terminalSeen && isEphemeral) ||
        seen.has(event.id) ||
        (!isEphemeral && !/^\d+:\d+$/.test(event.id))
      )
        return;
      seen.add(event.id);
      if (seen.size > 10000) seen.delete(seen.values().next().value!);
      if (!isEphemeral) {
        if (compareCursor(event.id, cursor) <= 0) return;
        cursor = event.id;
      }
      lastActivity = Date.now();
      // Paint the opening immediately. Collapse only consecutive suffixes
      // within a frame and flush before any tool, receipt or status change.
      if (pending) {
        const combined = joinText(pending, event);
        if (combined) {
          pending = combined;
          return;
        }
        flush();
      }
      if (textPart(event)?.offset && !document.hidden) {
        pending = event;
        frame = requestAnimationFrame(flush);
        return;
      }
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
        // Freeze the preview, even if the read fails. Only durable events
        // (including later text in this committed batch) can supersede it.
        terminalSeen = true;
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
    let awaitingSnapshot = !snapshot;
    const early: ServerEvent[] = [];
    const receive = (event: ServerEvent) => {
      if (controller.signal.aborted) return;
      if (!awaitingSnapshot) return dispatch(event);
      // Bound memory even if a snapshot stalls. A gap is recovered from
      // the authoritative snapshot, never by presenting a partial suffix.
      const tail = early.at(-1);
      const joined = tail && joinText(tail, event);
      if (joined) early[early.length - 1] = joined;
      else if (early.length < 512) early.push(event);
      else if (!event.id.startsWith("ephemeral:")) {
        const i = early.findLastIndex((item) =>
          item.id.startsWith("ephemeral:"),
        );
        if (i >= 0) {
          early.splice(i, 1);
          early.push(event);
        }
      }
    };
    ready.current = (initial) => {
      if (!awaitingSnapshot || initial.root_run_id !== rid) return;
      awaitingSnapshot = false;
      if (terminalStatuses.has(initial.state.status)) {
        early.length = 0;
        controller.abort();
        return;
      }
      if (compareCursor(initial.snapshot_cursor, cursor) > 0)
        cursor = initial.snapshot_cursor;
      for (const event of early) dispatch(event);
      early.length = 0;
    };
    async function reconcile() {
      if (controller.signal.aborted) return;
      flush();
      // EOF often arrives while the terminal snapshot is in flight. Share
      // that read within this subscription only, then retry on failure.
      if (!finishing && failures < 5) connection("recovering");
      try {
        const done = await (finishing ?? reload());
        if (controller.signal.aborted) return;
        if (done) {
          connection("connected");
          controller.abort();
          return;
        }
        failures = 0;
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof RequestError && !isTransientReadError(error)) {
          connection("offline");
          return;
        }
        failures++;
        if (failures >= 5) {
          connection("offline");
          // Keep manual reconnect available during longer outages. Probe
          // only this run's snapshot before resuming the subscription.
          if (failures < 10 && isTransientReadError(error))
            timer = setTimeout(
              () => void reconcile(),
              Math.min(60_000, 15_000 * 2 ** (failures - 5)),
            );
          return;
        }
      }
      timer = setTimeout(() => void connect(), 2000);
    }
    // An occluded window can miss the last event while the HTTP stream
    // stays open. Only read this admitted run, never replay its submission.
    async function checkQuietRun(minIdle: number) {
      if (
        controller.signal.aborted ||
        !streaming ||
        checking ||
        finishing ||
        awaitingSnapshot ||
        // Chrome can keep the stream open while an occluded studio stops
        // receiving events. Reconcile at most once a minute in the background.
        Date.now() - lastActivity < (document.hidden ? 60_000 : minIdle)
      )
        return;
      checking = true;
      lastActivity = Date.now();
      try {
        if (await reload(true)) {
          connection("connected");
          controller.abort();
        }
      } catch (error) {
        if (
          !controller.signal.aborted &&
          error instanceof RequestError &&
          !isTransientReadError(error)
        ) {
          connection("offline");
          controller.abort();
        }
      } finally {
        checking = false;
      }
    }
    const resume = () => void checkQuietRun(5000);
    const connect = async () => {
      if (controller.signal.aborted) return;
      streaming = true;
      lastActivity = Date.now();
      const interval = window.setInterval(
        () => void checkQuietRun(15000),
        5000,
      );
      window.addEventListener("focus", resume);
      document.addEventListener("visibilitychange", resume);
      const stop = () => {
        streaming = false;
        window.clearInterval(interval);
        window.removeEventListener("focus", resume);
        document.removeEventListener("visibilitychange", resume);
      };
      controller.signal.addEventListener("abort", stop, { once: true });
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
      } finally {
        controller.signal.removeEventListener("abort", stop);
        stop();
      }
      await reconcile();
    };
    void connect();
    return () => {
      ready.current = null;
      early.length = 0;
      controller.abort();
      flush();
      if (timer) clearTimeout(timer);
    };
  }, [identity, projectID, sessionID, rid, refreshKey]);
  useEffect(() => {
    if (run) ready.current?.(run);
  }, [run]);
}
