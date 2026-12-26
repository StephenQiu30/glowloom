"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { attachAgentOperation } from "@/api/agent";
import { captureRequestContext } from "@/lib/request";
import {
  useConversationContext,
  type DirectEditor,
} from "./conversation-context";

/** Bind an already accepted receipt. No quoting or generation in this path. */
export async function recordOperation(
  projectID: string,
  sessionID: string | undefined,
  operationID: string,
  signal: AbortSignal,
) {
  const session = await attachAgentOperation(
    { pid: projectID },
    {
      operation_id: operationID,
      ...(sessionID ? { session_id: sessionID } : {}),
    },
    { signal },
  );
  if (
    !session?.id ||
    session.project_id !== projectID ||
    (sessionID && session.id !== sessionID)
  )
    throw new Error("无法核对生成记录所属的会话。");
  return session;
}

export function useDirectHistory(
  projectID: string,
  sessionID: string | undefined,
  onCreated: (id: string) => void,
  onFailure?: (entry: DirectEditor) => void,
) {
  const memory = useConversationContext();
  const resumed =
    sessionID && projectID
      ? memory?.readEditor?.(projectID + "/" + sessionID)
      : undefined;
  const [revision, setRevision] = useState(0);
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<DirectEditor | null>(null);
  const [saving, setSaving] = useState(false);
  const onSettled = useCallback((id: string) => {
    setSettled((previous) =>
      previous.has(id) ? previous : new Set([...previous, id]),
    );
  }, []);
  const flight = useRef<AbortController | null>(null);
  const linked = useRef(new Set<string>());
  useEffect(
    () => () => {
      flight.current?.abort();
      flight.current = null;
    },
    [projectID, sessionID],
  );
  async function link(entry: DirectEditor) {
    if (
      !projectID ||
      flight.current ||
      linked.current.has(entry.operationID) ||
      resumed?.operationID === entry.operationID
    )
      return;
    const controller = new AbortController();
    flight.current = controller;
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    setSaving(true);
    setFailed(null);
    try {
      const result = await recordOperation(
        projectID,
        sessionID,
        entry.operationID,
        signal,
      );
      if (controller.signal.aborted || !isCurrent()) return;
      linked.current.add(entry.operationID);
      memory?.rememberEditor?.(projectID + "/" + result.id, entry);
      memory?.changed();
      if (sessionID) setRevision((n) => n + 1);
      else onCreated(result.id);
    } catch {
      if (!controller.signal.aborted && isCurrent()) {
        if (onFailure) onFailure(entry);
        else setFailed(entry);
      }
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        setSaving(false);
      }
    }
  }
  return { link, failed, saving, resumed, revision, settled, onSettled };
}
