"use client";

import { toolActivity } from "./conversation-live";
import { useState } from "react";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { GenerationLoader } from "@/components/ui/assistant-ui/elements/loading-state";
import {
  RunActivity,
  type RunActivityEntry,
  type RunActivityStatus,
} from "@/components/ui/assistant-ui/elements/run-activity";
import {
  TaskCard,
  type TaskCardState,
} from "@/components/ui/assistant-ui/elements/task-card";
import type {
  ConversationStreamingState,
  ConversationTaskPlan,
  ConversationTaskPlanStepStatus,
} from "./conversation-state";

export const runStatusLabels: Record<string, string> = {
  waiting_input: "等待补充资料",
  pending: "待执行",
  skipped: "已跳过",
  cancelled: "已取消",
  queued: "正在排队",
  accepted: "已受理",
  running: "正在创作",
  waiting_approval: "等待确认方案",
  waiting_delivery: "等待制作产物",
  paused: "已暂停",
  failed: "回复失败",
  stopped: "已停止",
  completed: "已完成",
  needs_reconciliation: "原任务结果待核对",
  rejected: "方案已驳回",
};
const roleLabels: Record<string, string> = {
  scriptwriter: "编剧",
  asset_director: "美术指导",
  production: "制作",
  continuity_reviewer: "连戏审稿",
  tool_operator: "工具调用",
  workflow_worker: "工作流",
  script: "编剧",
  art: "美术",
  storyboard: "分镜",
  shot: "镜头",
  voice: "声音",
  edit: "剪辑",
  qa: "质检",
};

const stepStates = {
  pending: ["waiting", "待执行"],
  running: ["working", "执行中"],
  waiting_approval: ["waiting", "等待确认"],
  completed: ["done", "已完成"],
  skipped: ["cancelled", "已跳过"],
  failed: ["failed", "未完成"],
} satisfies Record<ConversationTaskPlanStepStatus, [TaskCardState, string]>;

function activityStatus(status: string): RunActivityStatus {
  switch (status) {
    case "accepted":
    case "queued":
    case "running":
      return "running";
    case "completed":
      return "complete";
    case "waiting_input":
    case "waiting_approval":
    case "paused":
      return "requires-action";
    case "cancelled":
    case "stopped":
    case "rejected":
      return "cancelled";
    case "failed":
      return "error";
    default:
      return "incomplete";
  }
}

// Only public plan summaries and role labels belong in the disclosure.
// Streaming reasoning, tool arguments and identifiers never become content.
export function ConversationActivity({
  state,
  status,
  taskPlan,
  streaming,
  waiting,
  stopping,
  hasReply,
  episode,
  tick,
  announce = true,
  standalone = false,
  completedTools,
}: {
  state: API.AgentState;
  status: string;
  taskPlan?: ConversationTaskPlan;
  streaming?: ConversationStreamingState;
  waiting: boolean;
  stopping: boolean;
  hasReply: boolean;
  episode: boolean;
  tick: number;
  announce?: boolean;
  standalone?: boolean;
  completedTools?: string;
}) {
  const [open, setOpen] = useState(false);
  const role = announce ? "status" : undefined;
  if (stopping)
    return <GenerationLoader role={role} label={status} tick={tick} />;
  const phase = waiting ? "requires-action" : activityStatus(state.status);
  const steps = taskPlan?.steps;
  let title = status;
  const entries: RunActivityEntry[] = [];
  if (steps?.length) {
    const approval = steps.find((step) => step.status === "waiting_approval");
    const current = steps.find((step) => step.status === "running");
    if (!waiting && (phase === "running" || phase === "requires-action")) {
      title = approval
        ? `等待确认：${approval.title}`
        : (current?.title ?? status);
    }
    const completed = steps.filter(
      (step) => step.status === "completed",
    ).length;
    if (steps.length > 1) title += " · " + completed + "/" + steps.length;
    for (const step of steps) {
      const [cardState, label] = stepStates[step.status];
      entries.push({
        id: step.step_id,
        kind: "tool",
        label: "",
        content: (
          <TaskCard
            state={cardState}
            label={step.title}
            meta={[roleLabels[step.role], label].filter(Boolean).join(" · ")}
            result={step.output_summary || undefined}
          />
        ),
      });
    }
  } else {
    for (const item of state.plan ?? []) {
      const label = runStatusLabels[item.status] ?? "正在同步状态";
      entries.push({
        id: "plan/" + item.id,
        kind: "tool",
        label: item.title,
        content: (
          <>
            {item.title} <span className="text-muted-foreground">{label}</span>
          </>
        ),
      });
    }
  }
  for (const item of state.delegations ?? []) {
    const label = `${roleLabels[item.role] ?? "专业任务"} · ${runStatusLabels[item.status] ?? "正在同步状态"}`;
    entries.push({
      id: "delegate/" + item.task_id,
      kind: "tool",
      label,
      content: label,
    });
  }
  if (completedTools) {
    entries.push({
      id: "completed-tools",
      kind: "tool",
      label: completedTools,
      content: completedTools,
    });
  }
  if (phase === "running" && streaming?.activeTools.length) {
    for (const tool of streaming.activeTools) {
      const activity = toolActivity(tool.name);
      const label =
        tool.stage === "checking"
          ? "正在核对工具结果"
          : tool.stage === "delegating"
            ? "正在交给专家处理"
            : activity
              ? `正在${activity}`
              : "正在执行工具";
      entries.push({ id: tool.id, kind: "tool", label, content: label });
    }
    if (streaming.activeTools.length > 1)
      title = `正在处理 ${streaming.activeTools.length} 项任务`;
  }
  if (!entries.length && phase === "running") {
    if (streaming?.activeDelegations.length) {
      for (const item of streaming.activeDelegations) {
        const label = `正在处理${roleLabels[item.role] ?? "专业任务"}…`;
        entries.push({ id: item.id, kind: "tool", label, content: label });
      }
    } else {
      const label = streaming?.reasoningActive ? "正在创作…" : undefined;
      if (hasReply && !label && state.status === "running") return null;
      return (
        <GenerationLoader
          role={role}
          tick={tick}
          label={
            label ??
            (episode && state.status === "running" ? "正在制作分镜…" : status)
          }
        />
      );
    }
  }
  if (!entries.length && standalone)
    return (
      <p
        role={role}
        className="flex min-h-9 items-center text-sm text-muted-foreground"
      >
        {title}
      </p>
    );
  if (!entries.length)
    return (
      <Marker role={role}>
        <MarkerContent>{title}</MarkerContent>
      </Marker>
    );
  return (
    <RunActivity
      announce={announce}
      status={phase}
      statusLabel={title}
      entries={entries}
      open={open}
      onOpenChange={setOpen}
    />
  );
}
