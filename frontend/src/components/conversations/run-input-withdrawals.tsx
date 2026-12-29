"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { withdrawRunInput } from "@/api/agent";
import { captureRequestContext, RequestError } from "@/lib/request";
import { inputWindow, type LiveItem } from "./conversation-live";
import type { ConversationController } from "./use-conversation";

type Entry = Extract<LiveItem, { kind: "user" }>;
type Target = {
  entry: Entry;
  attempt: string;
  runID: string;
  sessionID: string;
  projectID: string;
};
type Withdrawal = {
  target: Target;
  status: "pending" | "confirmed" | "uncertain" | "conflict";
};
type Actions = {
  runID?: string;
  busy: boolean;
  pendingId?: string;
  removed: (runID: string, id: string) => boolean;
  start: (entry: Entry) => void;
  result?: Withdrawal;
  retry: () => void;
  dismiss: () => void;
};
const Context = createContext<Actions | null>(null);
export const useRunInputWithdrawal = () => useContext(Context);

// Queue rows can unmount before the POST completes. Own the request above
// both the thread and the editor, scoped to the current workspace identity.
export function RunInputWithdrawals({
  conversation: c,
  projectID,
  enabled,
  children,
}: {
  conversation: ConversationController;
  projectID: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const run = c.activeRunID ? c.runMap[c.activeRunID]?.snapshot : undefined;
  const window = inputWindow(run);
  const available = enabled && !c.stopping && window?.canWithdraw;
  const [request, setRequest] = useState<Withdrawal>();
  const [receipts, setReceipts] = useState<{
    runID: string;
    ids: Set<string>;
  }>();
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const target = request?.target;
  // A replay in a different tab removes its row without populating that tab's draft.
  const witnessed =
    target &&
    c.runMap[target.runID]?.snapshot?.events?.findLast(
      ({ event_type, payload }) => {
        if (payload.attempt !== target.attempt) return false;
        if (event_type === "run.input.included")
          return (
            Array.isArray(payload.request_ids) &&
            payload.request_ids.includes(target.entry.id)
          );
        return (
          (event_type === "run.input.withdrawn" ||
            event_type === "run.input.claimed") &&
          payload.request_id === target.entry.id
        );
      },
    );
  const result: Withdrawal | undefined =
    witnessed && target
      ? {
          target,
          status:
            witnessed.event_type === "run.input.withdrawn"
              ? "confirmed"
              : "conflict",
        }
      : request;
  const dismiss = () => {
    flight.current?.abort();
    flight.current = null;
    setRequest(undefined);
  };
  async function withdraw(item: Target) {
    if (flight.current || projectID !== item.projectID) return;
    const { runID, sessionID, attempt, entry } = item;
    const controller = new AbortController();
    flight.current = controller;
    const { isCurrent } = captureRequestContext();
    setRequest({ target: item, status: "pending" });
    try {
      const receipt = await withdrawRunInput(
        { pid: projectID, sid: sessionID, rid: runID },
        { attempt, request_id: entry.id },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || !isCurrent()) return;
      if (
        receipt?.withdrawn !== true ||
        receipt.run_id !== runID ||
        receipt.attempt !== attempt ||
        receipt.request_id !== entry.id ||
        !Number.isSafeInteger(receipt.sequence) ||
        receipt.sequence < 1
      )
        throw new Error("invalid_receipt");
      setReceipts((last) => ({
        runID,
        ids: new Set(last?.runID === runID ? last.ids : []).add(entry.id),
      }));
      setRequest({ target: item, status: "confirmed" });
    } catch (error) {
      if (controller.signal.aborted || !isCurrent()) return;
      setRequest({
        target: item,
        status:
          error instanceof RequestError && error.status === 409
            ? "conflict"
            : "uncertain",
      });
    } finally {
      if (flight.current === controller) flight.current = null;
      if (!controller.signal.aborted && isCurrent()) void c.loadRun(runID);
    }
  }
  return (
    <Context.Provider
      value={{
        runID: available ? run?.root_run_id : undefined,
        busy: !!request,
        pendingId: result?.status === "pending" ? target?.entry.id : undefined,
        removed: (runID, id) =>
          receipts?.runID === runID && receipts.ids.has(id),
        start: (entry) => {
          if (
            !available ||
            !run ||
            !window ||
            request ||
            entry.state !== "queued"
          )
            return;
          void withdraw({
            entry,
            attempt: window.attempt,
            runID: run.root_run_id,
            sessionID: run.session_id,
            projectID,
          });
        },
        result,
        retry: () => {
          if (request?.status === "uncertain") void withdraw(request.target);
        },
        dismiss,
      }}
    >
      {children}
    </Context.Provider>
  );
}
