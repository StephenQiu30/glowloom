"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { createPortal } from "react-dom";
import {
  useCanvasGenerationTask,
  useThreadTaskStatus,
} from "@/components/generation/use-canvas-generation-task";
import { GenerationPlaceholder } from "@/components/generation/generation-placeholder";
import {
  activeTask,
  generationStatusLabel,
  interruptedTaskRead,
  taskLabels,
  type Task,
} from "@/components/generation/contracts";
import { toast } from "@/components/feedback/notification";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ResultMediaPreview } from "@/components/generation/result-media-preview";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";

const idle = () => undefined;
const noSubscription = () => () => {};

export function CanvasOperationStatus(props: {
  projectID: string;
  canvasID: string;
  nodeID: string;
  operationID: string;
  identity: string;
  overlay?: boolean;
  heading?: HTMLSpanElement | null;
  frozen?: boolean;
  client?: Pick<
    CanvasYjsLiveSession,
    "subscribePresence" | "getLocalActivity" | "getPresence"
  >;
  reviewCandidate?: boolean;
  currentAsset?: string;
  onDismiss?: (nodeID: string, operationID: string) => void;
  onStopped?: (nodeID: string, operationID: string) => void;
  onCompleted?: (
    nodeID: string,
    operationID: string,
    task: Task,
  ) => void | Promise<void>;
}) {
  return (
    <OperationStatus
      key={`${props.identity}/${props.projectID}/${props.canvasID}/${props.nodeID}/${props.operationID}`}
      {...props}
    />
  );
}

function OperationStatus({
  projectID,
  canvasID,
  nodeID,
  operationID,
  identity,
  overlay,
  heading,
  client,
  frozen: pending,
  reviewCandidate,
  currentAsset,
  onDismiss,
  onStopped,
  onCompleted,
}: Parameters<typeof CanvasOperationStatus>[0]) {
  const source = {
    identity,
    projectID,
    canvasID,
    nodeID,
    operationID,
  };
  const threadStatus = useThreadTaskStatus(source);
  const query = useCanvasGenerationTask(threadStatus ? null : source);
  const completed = useRef(false);
  const task = query.data;
  const interrupted =
    task?.status === "unknown" && interruptedTaskRead(query.error);
  const refresh = query.mutate;
  // SWR pauses polling on error. Retry the scoped read once per interruption,
  // keeping the confirmed order visible until a fresh status arrives.
  useEffect(() => {
    if (!interrupted) return;
    const timer = setTimeout(() => void refresh(), 5000);
    return () => clearTimeout(timer);
  }, [interrupted, refresh]);
  // Drag previews are intentionally independent of React's persisted graph.
  // Only a ready result observes the reason for waiting, never pointer coordinates.
  const watching = task?.status === "completed" ? client : undefined;
  const waitingFor = useSyncExternalStore(
    watching?.subscribePresence ?? noSubscription,
    () => {
      if (!watching) return;
      const activity = watching.getLocalActivity();
      if (activity?.kind === "edit") return "editing" as const;
      if (activity && activity.kind !== "select") return "release" as const;
      if (
        watching
          .getPresence()
          .some(
            (peer) =>
              peer.writable &&
              peer.activity &&
              peer.activity.kind !== "select" &&
              peer.activity.nodeIds.includes(nodeID),
          )
      )
        return "peer" as const;
    },
    idle,
  );
  const frozen = !!pending || !!waitingFor;
  const stopped = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !onStopped ||
      !task ||
      !["manual", "failed", "cancelled"].includes(task.status)
    )
      return;
    const unresolved = task.status === "manual" && !task.failure_code;
    const outcome = unresolved ? "waiting" : task.status;
    if (stopped.current === outcome) return;
    stopped.current = outcome;
    if (task.requested_by_me !== false) {
      const message = generationStatusLabel(task);
      if (
        task.status === "cancelled" ||
        (task.status === "manual" && message === taskLabels.manual)
      )
        toast.info(message, { id: `canvas-operation:${task.id}` });
      else toast.error(message, { id: `canvas-operation:${task.id}` });
    }
    if (!unresolved) onStopped(nodeID, operationID);
  }, [onStopped, task, nodeID, operationID]);
  const candidate =
    reviewCandidate && task?.status === "completed"
      ? task.outputs?.find(
          (o) =>
            o.kind === "video" &&
            o.moderation_status === "passed" &&
            isProjectID(o.media_asset_id),
        )?.media_asset_id
      : undefined;
  const alreadyAdopted = !!candidate && currentAsset === candidate;
  const peerDelivery =
    task?.status === "completed" &&
    task.requested_by_me === false &&
    !reviewCandidate;
  useEffect(() => {
    if ((alreadyAdopted || peerDelivery) && !completed.current)
      onDismiss?.(nodeID, operationID);
  }, [alreadyAdopted, peerDelivery, onDismiss, nodeID, operationID]);
  const [chosen, setChosen] = useState<string>();
  const needsChoice =
    reviewCandidate &&
    (!candidate || (currentAsset !== candidate && chosen !== candidate));
  const [deliveryError, setDeliveryError] = useState("");
  useEffect(() => {
    if (
      task?.status !== "completed" ||
      peerDelivery ||
      alreadyAdopted ||
      needsChoice ||
      frozen ||
      deliveryError ||
      completed.current ||
      !onCompleted
    )
      return;
    completed.current = true;
    void Promise.resolve()
      .then(() => onCompleted(nodeID, operationID, task))
      .catch((cause: unknown) => {
        completed.current = false;
        setDeliveryError(
          cause instanceof Error ? cause.message : "生成结果暂时无法显示",
        );
      });
  }, [
    task,
    peerDelivery,
    frozen,
    alreadyAdopted,
    needsChoice,
    nodeID,
    operationID,
    onCompleted,
    deliveryError,
  ]);
  const problem =
    deliveryError ||
    (query.error
      ? "生成状态暂时无法读取"
      : onStopped &&
          task &&
          ["manual", "failed", "cancelled"].includes(task.status)
        ? ""
        : task?.status === "failed"
          ? "生成失败"
          : task?.status === "cancelled"
            ? "生成已取消"
            : task?.status === "manual"
              ? generationStatusLabel(task)
              : "");
  if (peerDelivery) return null;
  if (
    !problem &&
    reviewCandidate &&
    task?.status === "completed" &&
    needsChoice
  ) {
    if (!candidate)
      return (
        <Typeset variant="body" role="status" className="p-2">
          本次任务尚无可采用的视频。
        </Typeset>
      );
    return (
      <div
        data-canvas-no-drag
        className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <ResultMediaPreview
          kind="video"
          projectID={projectID}
          assetID={candidate}
        />
        <Button
          size="sm"
          disabled={frozen || !onCompleted}
          onClick={() => setChosen(candidate)}
        >
          采用这版视频
        </Button>
        {onDismiss && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onDismiss(nodeID, operationID)}
          >
            暂不采用
          </Button>
        )}
      </div>
    );
  }
  const feedback = problem ? (
    <FeedbackToast
      message={problem}
      action={{
        label: deliveryError ? "重新载入" : "重新查询",
        onClick: () => (deliveryError ? setDeliveryError("") : void refresh()),
      }}
    />
  ) : null;
  if (
    (!problem || interrupted) &&
    (!task || activeTask(task.status) || task.status === "completed")
  ) {
    const status = (
      <>
        <GenerationPlaceholder
          task={threadStatus ?? task ?? null}
          waitingFor={waitingFor}
          inline={overlay}
        />
        {feedback}
      </>
    );
    if (!overlay) return status;
    // The body keeps its editor / video and the task keeps one subscription,
    // even while the heading is temporarily hidden or being renamed.
    return heading ? (
      createPortal(status, heading)
    ) : (
      <div className="absolute right-2 bottom-2 max-w-full">{status}</div>
    );
  }
  return feedback;
}
