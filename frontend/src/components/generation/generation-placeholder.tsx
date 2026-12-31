"use client";

import { Typeset } from "@/components/ui/typeset";
import { Progress as ObservableProgress } from "@ui-sdk/react/progress";
import { cn } from "cn";
import { TaskStatusIcon } from "@/components/feedback/task-status-icon";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  generationQueued,
  generationStatusLabel,
  type GenerationStatus,
} from "./contracts";

const deliveryLabels = {
  release: "松手后载入",
  editing: "编辑结束后载入",
  peer: "等待对方结束编辑",
} as const;

type Pending = {
  task?: GenerationStatus | null;
  waitingFor?: keyof typeof deliveryLabels;
};

function progressLabel({ task, waitingFor }: Pending) {
  if (task === null) return "正在读取生成状态";
  if (!task) return "生成中";
  if (task.status === "completed")
    return waitingFor ? deliveryLabels[waitingFor] : "正在载入结果";
  return generationStatusLabel(task);
}

export function GenerationStatusIcon({
  task,
  waitingFor,
  label,
}: Pending & { label?: string }) {
  return (
    <TaskStatusIcon
      label={label}
      waiting={
        !!task &&
        (generationQueued(task) ||
          task.status === "unknown" ||
          (task.status === "completed" && !!waitingFor))
      }
    />
  );
}

export function GenerationStatusBadge(props: Pending) {
  return (
    <Badge variant="secondary" className="max-w-full">
      <GenerationStatusIcon {...props} />
      <Typeset as="span" className="truncate">
        {progressLabel(props)}
      </Typeset>
    </Badge>
  );
}

/** A queue has no percentage. Preserve the agent's indeterminate progress
 * semantics while the editor, history and result views share the same UI. */
export function GenerationPlaceholder({
  task,
  waitingFor,
  inline = false,
}: Pending & { inline?: boolean }) {
  const running =
    task === undefined ||
    (task?.status === "submitted" && !generationQueued(task));
  const labelled =
    inline ||
    (task?.status === "completed" && !!waitingFor) ||
    (!running && task !== null && task?.status !== "completed");
  if (task?.status === "unknown") {
    return (
      <div
        role="status"
        className={cn(
          "pointer-events-none grid overflow-hidden rounded-[inherit]",
          inline ? "max-w-full" : "size-full place-items-center bg-muted",
        )}
      >
        <GenerationStatusBadge task={task} />
      </div>
    );
  }
  return (
    <ObservableProgress
      value={null}
      aria-label={running ? "生成中" : progressLabel({ task, waitingFor })}
      aria-live="polite"
      className={cn(
        "pointer-events-none grid overflow-hidden rounded-[inherit]",
        inline ? "max-w-full" : "relative size-full place-items-center",
      )}
    >
      {!inline && (
        <Skeleton
          aria-hidden
          className="absolute inset-0 size-full animate-none rounded-[inherit]"
        />
      )}
      <div className="relative flex max-w-full min-w-0 items-center justify-center">
        {labelled ? (
          <GenerationStatusBadge task={task} waitingFor={waitingFor} />
        ) : (
          task !== null && <GenerationStatusIcon task={task} />
        )}
      </div>
    </ObservableProgress>
  );
}
