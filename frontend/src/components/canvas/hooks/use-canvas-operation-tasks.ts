"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { listCanvasOperationNodes } from "@/api/operations";
import { toast } from "@/components/feedback/notification";
import { isProjectID } from "@/components/projects/project";
import { isRequestCancellation, RequestError } from "@/lib/request";
import type { CanvasYjsLiveSession } from "../yjs-live-session";

// Space switches retire the old lookup. The canvas access gate already
// handles a revoked project, so a retry for that old scope is misleading.
function canRetryLookup(error: unknown) {
  return (
    !isRequestCancellation(error) &&
    !(error instanceof RequestError && [403, 404].includes(error.status))
  );
}

type Client = Pick<
  CanvasYjsLiveSession,
  "subscribePresence" | "getPresence" | "notifyOperation"
>;
type Change = { version: number; id?: string; dismissed?: string };

// Order by request start. An older page or a slow peer lookup must never
// hide a new submission. No user data is shared across SWR identities.
let sequence = 0;
async function readBindings(
  projectID: string,
  canvasID: string,
  nodeID?: string,
) {
  const version = ++sequence;
  const items: Record<string, string> = {};
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listCanvasOperationNodes({
      pid: projectID,
      canvas_id: canvasID,
      node_id: nodeID,
      cursor,
    });
    if (!Array.isArray(page.items)) throw new RequestError("invalid_receipt");
    for (const item of page.items) {
      if (
        !isProjectID(item?.node_id) ||
        !isProjectID(item.operation_id) ||
        (nodeID && nodeID !== item.node_id) ||
        Object.hasOwn(items, item.node_id)
      )
        throw new RequestError("invalid_receipt");
      items[item.node_id] = item.operation_id;
    }
    if (
      page.next_cursor != null &&
      (typeof page.next_cursor !== "string" ||
        cursors.has(page.next_cursor) ||
        nodeID)
    )
      throw new RequestError("invalid_receipt");
    cursor = page.next_cursor || undefined;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return { version, items };
}

export function useCanvasOperationTasks({
  enabled = true,
  projectID,
  canvasID,
  admission,
  identity,
  client,
}: {
  projectID: string;
  canvasID: string;
  identity: string;
  admission?: { nodeID: string; operationID: string };
  client?: Client;
  enabled?: boolean;
}) {
  const scope = useMemo(
    () => ({ projectID, canvasID, identity }),
    [projectID, canvasID, identity],
  );
  const [local, setLocal] = useState<{
    scope: typeof scope;
    changes: Record<string, Change>;
  }>();
  const { data, error, mutate } = useSWR(
    enabled ? ["canvas-operation-tasks", identity, projectID, canvasID] : null,
    () => readBindings(projectID, canvasID),
    { shouldRetryOnError: false },
  );
  const update = useCallback(
    (nodeID: string, change: Change) => {
      setLocal((previous) => {
        const changes = previous?.scope === scope ? previous.changes : {};
        const last = changes[nodeID];
        if (last && last.version > change.version) return previous;
        return {
          scope,
          changes: {
            ...changes,
            [nodeID]: {
              ...change,
              dismissed: change.dismissed ?? last?.dismissed,
            },
          },
        };
      });
    },
    [scope],
  );
  const tasks = useMemo(() => {
    const result = { ...data?.items };
    if (local?.scope === scope)
      for (const [nodeID, change] of Object.entries(local.changes)) {
        if (change.version > (data?.version ?? 0) && change.id)
          result[nodeID] = change.id;
        if (result[nodeID] === change.dismissed) delete result[nodeID];
      }
    return result;
  }, [data, local, scope]);
  const register = useCallback(
    (nodeID: string, id: string) => {
      update(nodeID, { id, version: ++sequence });
      client?.notifyOperation(nodeID);
    },
    [client, update],
  );
  const complete = useCallback(
    (nodeID: string, id: string) => {
      setLocal((previous) => {
        const changes = previous?.scope === scope ? previous.changes : {};
        const last = changes[nodeID];
        const current =
          last?.id && last.version > (data?.version ?? 0)
            ? last.id
            : data?.items[nodeID];
        if (current !== id || last?.dismissed === id) return previous;
        return {
          scope,
          changes: {
            ...changes,
            [nodeID]: { ...last, version: last?.version ?? 0, dismissed: id },
          },
        };
      });
    },
    [scope, data],
  );
  const retry = useCallback(() => {
    toast.error("生成状态暂时无法读取", {
      id: `canvas-operation-tasks:${identity}:${canvasID}`,
      action: { label: "重试", onClick: () => void mutate() },
    });
  }, [identity, canvasID, mutate]);
  useEffect(() => {
    if (enabled && error && canRetryLookup(error)) retry();
  }, [enabled, error, retry]);

  const { nodeID, operationID } = admission ?? {};
  useEffect(() => {
    if (!enabled || !isProjectID(nodeID) || !isProjectID(operationID)) return;
    let disposed = false;
    void readBindings(projectID, canvasID, nodeID)
      .then((page) => {
        if (disposed || page.items[nodeID] !== operationID) return;
        update(nodeID, { id: operationID, version: page.version });
        client?.notifyOperation(nodeID);
      })
      .catch((cause: unknown) => {
        if (!disposed && canRetryLookup(cause)) retry();
      });
    return () => {
      disposed = true;
    };
  }, [
    enabled,
    nodeID,
    operationID,
    projectID,
    canvasID,
    client,
    update,
    retry,
  ]);

  useEffect(() => {
    if (!enabled || !client) return;
    const seen = new Map<string, number>();
    // One slot per live writer. A burst of repeated presence snapshots
    // should neither queue HTTP calls nor block other editors' lookups.
    const pending = new Map<string, string>();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let nextLookup = 0;
    // An idle room should show a teammate's first submission immediately.
    // Coalesce repeated hints only while a lookup is running or cooling down.
    const schedule = () => {
      if (stopped || running || timer !== undefined || !pending.size) return;
      const remaining = nextLookup - performance.now();
      if (remaining > 0) timer = setTimeout(lookup, remaining);
      else void lookup();
    };
    const lookup = async () => {
      timer = undefined;
      running = true;
      nextLookup = performance.now() + 100;
      const nodes = new Set(pending.values());
      pending.clear();
      await Promise.all(
        Array.from(nodes, async (nodeID) => {
          try {
            const page = await readBindings(projectID, canvasID, nodeID);
            if (stopped) return;
            const id = page.items[nodeID];
            if (id) update(nodeID, { version: page.version, id });
          } catch (error) {
            if (!stopped && canRetryLookup(error)) retry();
          }
        }),
      );
      running = false;
      schedule();
    };
    const receive = () => {
      const peers = client.getPresence();
      for (const id of seen.keys()) {
        if (!peers.some((peer) => peer.clientId === id)) seen.delete(id);
      }
      for (const peer of peers) {
        const hint = peer.operation;
        if (
          !peer.writable ||
          !hint ||
          !isProjectID(hint.nodeId) ||
          !Number.isSafeInteger(hint.seq) ||
          hint.seq <= 0 ||
          (seen.get(peer.clientId) ?? 0) >= hint.seq
        )
          continue;
        seen.set(peer.clientId, hint.seq);
        pending.set(peer.clientId, hint.nodeId);
      }
      schedule();
    };
    const unsubscribe = client.subscribePresence(receive);
    receive();
    return () => {
      stopped = true;
      unsubscribe();
      clearTimeout(timer);
    };
  }, [enabled, client, projectID, canvasID, update, retry]);
  return { tasks, register, complete };
}
