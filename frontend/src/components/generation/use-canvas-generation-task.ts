"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { getOperation } from "@/api/operations";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";
import {
  activeTask,
  generationQueued,
  requireTask,
  type GenerationStatus,
  type Task,
} from "./contracts";

type Source = {
  projectID: string;
  canvasID: string;
  nodeID: string;
  operationID: string;
  identity: string;
};

// Share only pending labels inside a signed-in workspace. Task outputs and
// delivery still require a fresh, node-bound receipt from the canvas reader.
export function useThreadTaskReaders(identity: string | undefined) {
  const [readers, update] = useState(() => new Map<string, GenerationStatus>());
  return useMemo(() => ({ identity, readers, update }), [identity, readers]);
}

export const ThreadTaskContext = createContext<ReturnType<
  typeof useThreadTaskReaders
> | null>(null);

function taskKey(source: Source) {
  return [
    source.identity,
    source.projectID,
    source.canvasID,
    source.nodeID,
    source.operationID,
  ].join("/");
}

export function usePublishThreadTask(task: Task | null) {
  const { identity, update } = useContext(ThreadTaskContext) ?? {};
  const canvasID = task?.source?.canvas_id;
  const nodeID = task?.source?.node_id;
  const key =
    identity &&
    task &&
    activeTask(task.status) &&
    isProjectID(canvasID) &&
    isProjectID(nodeID)
      ? taskKey({
          identity,
          projectID: task.project_id,
          canvasID,
          nodeID,
          operationID: task.id,
        })
      : undefined;
  const status = task?.status;
  const queued = task?.queued;
  const failure = task?.failure_code;
  useEffect(() => {
    if (!key || !status || !update) return;
    const reading = { status, queued, failure_code: failure };
    update((prev) => new Map(prev).set(key, reading));
    return () =>
      update((prev) => {
        if (prev.get(key) !== reading) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
  }, [key, status, queued, failure, update]);
}

export function useThreadTaskStatus(source: Source) {
  const context = useContext(ThreadTaskContext);
  return context?.identity === source.identity
    ? context.readers.get(taskKey(source))
    : undefined;
}

// The badge and an open composer observe the same task. A response to an
// older request cannot be applied to a new project, node or signed-in user.
export function useCanvasGenerationTask(source: Source | null) {
  return useSWR(
    source ? (["canvas-generation-task", source] as const) : null,
    async ([, { projectID, canvasID, nodeID, operationID }]) => {
      const task = requireTask(
        await getOperation({ id: operationID, project_id: projectID }),
        projectID,
      );
      if (
        task.id !== operationID ||
        task.source?.canvas_id !== canvasID ||
        task.source.node_id !== nodeID
      )
        throw new RequestError("invalid_receipt");
      return task;
    },
    {
      shouldRetryOnError: false,
      dedupingInterval: 800,
      refreshInterval: (task: Task | undefined) => {
        if (!task) return 0;
        if (task.status === "manual" && !task.failure_code) return 15000;
        if (!activeTask(task.status)) return 0;
        if (task.status === "unknown" || task.status === "reconciling")
          return 5000;
        return generationQueued(task) ? 1200 : 1800;
      },
    },
  );
}
