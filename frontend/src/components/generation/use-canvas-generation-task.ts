"use client";

import useSWR from "swr";
import { getOperation } from "@/api/operations";
import { RequestError } from "@/lib/request";
import {
  activeTask,
  generationQueued,
  requireTask,
  type Task,
} from "./contracts";

type Source = {
  projectID: string;
  canvasID: string;
  nodeID: string;
  operationID: string;
  identity: string;
};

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
