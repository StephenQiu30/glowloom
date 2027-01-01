"use client";

import { Typeset } from "@/components/ui/typeset";
import { specialistLabels } from "./studio-receipts";
import { useState } from "react";
import { useToolCharges } from "@/components/generation/thread-receipts";
import {
  interactionNotice,
  toolActivity,
  toolSummary,
} from "./conversation-live";
import type { ActivityPart } from "./conversation-turn";
import { readableReply } from "./studio-ui";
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
  running: "处理中",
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
    case "waiting_delivery":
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

function activeToolLabel(
  tool: ConversationStreamingState["activeTools"][number],
) {
  if (tool.stage === "checking") return "正在核对工具结果";
  if (tool.stage === "delegating") return "正在交给专家处理";
  const activity = toolActivity(tool.name);
  return activity ? "正在" + activity : "正在执行工具";
}

function stepDuration(ms: number | undefined) {
  if (ms === undefined) return;
  if (ms < 1000) return "不到 1 秒";
  return Math.round(ms / 100) / 10 + " 秒";
}

export function ConversationPending({
  label,
  announce = true,
}: {
  label: string;
  announce?: boolean;
}) {
  return (
    <RunActivity
      announce={announce}
      status="running"
      statusLabel={label}
      entries={[]}
    />
  );
}

type Props = {
  state: API.AgentState;
  status: string;
  taskPlan?: ConversationTaskPlan;
  streaming?: ConversationStreamingState;
  waiting: boolean;
  stopping: boolean;
  hasReply: boolean;
  episode: boolean;
  studio?: boolean;
  announce?: boolean;
  parts?: ActivityPart[];
  previous?: boolean;
  decisions?: string[];
  appliedSkills?: string[];
  hasAction?: boolean;
  operationIDs?: string[];
};

// Use one visible status for the active segment. Previous segments contain
// only their own public actions. Plans belong to the current segment.
export function ConversationActivity({
  state,
  status,
  taskPlan,
  streaming,
  waiting,
  stopping,
  hasReply,
  episode,
  studio,
  announce = true,
  parts = [],
  previous = false,
  decisions = [],
  appliedSkills = [],
  hasAction,
  operationIDs = [],
}: Props) {
  const charges = useToolCharges(operationIDs);
  const expectedCharges = new Set(operationIDs).size;
  const missingCharges = expectedCharges - charges.length;
  const [expanded, setExpanded] = useState<{
    running: boolean;
    open: boolean;
  }>();
  const phase = previous
    ? "complete"
    : stopping
      ? "running"
      : waiting
        ? "requires-action"
        : activityStatus(state.status);
  const live = phase === "running" && !stopping;
  const steps = !previous ? taskPlan?.steps : undefined;
  const plan = !previous ? state.plan : undefined;
  const running = !!studio && live && !waiting && !hasAction;
  const entries: RunActivityEntry[] = [];
  for (const { id, label, status, charge } of charges) {
    entries.push({
      id: "operation/" + id,
      kind: "tool",
      content: [label, status, charge].join(" · "),
    });
  }
  if (charges.length && missingCharges > 0)
    entries.push({
      id: "pending-charges",
      kind: "tool",
      content: `另有 ${missingCharges} 项暂无费用回执`,
    });
  if (appliedSkills.length)
    entries.push({
      id: "applied-skills",
      kind: "tool",
      content: "已加载技能 · " + appliedSkills.join("、"),
    });
  const items = steps?.length ? steps : (plan ?? []);
  const completed = items.filter((step) => step.status === "completed").length;
  const count = items.length;
  const approval = steps?.find((step) => step.status === "waiting_approval");
  const current = items.find((step) => step.status === "running");
  const failedSteps = items.filter((step) => step.status === "failed").length;
  if (steps?.length) {
    for (const step of steps) {
      const [cardState, label] = stepStates[step.status];
      entries.push({
        id: "step/" + step.step_id,
        kind: "tool",
        content: (
          <TaskCard
            compact
            state={cardState}
            label={step.title}
            elapsed={stepDuration(step.duration_ms)}
            meta={[roleLabels[step.role], label].filter(Boolean).join(" · ")}
            result={
              step.output_summary && step.output_summary !== step.title
                ? step.output_summary
                : undefined
            }
          />
        ),
      });
    }
  } else {
    for (const item of plan ?? []) {
      entries.push({
        id: "plan/" + item.id,
        kind: "tool",
        content: (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <Typeset as="span" className="text-foreground">
              {item.title}
            </Typeset>
            <Typeset as="span" className="text-xs">
              {runStatusLabels[item.status] ?? "同步中"}
            </Typeset>
          </div>
        ),
      });
    }
  }
  for (const item of previous ? [] : (state.delegations ?? [])) {
    entries.push({
      id: "delegate/" + item.task_id,
      kind: "tool",
      content: [
        roleLabels[item.role] ?? "专业任务",
        runStatusLabels[item.status] ?? "同步中",
      ].join(" · "),
    });
  }
  const acting = !previous && !stopping && hasAction;
  // An approval can interrupt a tool without finishing it.
  const tools = live || acting ? (streaming?.activeTools ?? []) : [];
  const delegates = live || acting ? (streaming?.activeDelegations ?? []) : [];
  const writing =
    live &&
    hasReply &&
    state.status === "running" &&
    !tools.length &&
    !delegates.length &&
    !current &&
    !streaming?.reasoningActive;
  // A single known operation is its own summary. Keep a distinct row only
  // when the heading has to cover more than that operation.
  const operations = parts.flatMap((part) =>
    part.kind === "tools" ? part.operations : [],
  );
  const calls = operations.length;
  const failed = operations.filter((op) => op.failed).length;
  const singleTool =
    (phase === "complete" || writing) &&
    !acting &&
    calls === 1 &&
    !failed &&
    !count &&
    operations[0]?.label !== "工具调用"
      ? operations[0]?.label
      : undefined;
  for (const part of parts) {
    if (part.kind === "tools") {
      if (singleTool) continue;
      for (const [i, content] of toolSummary(part).entries())
        entries.push({
          id: "calls/" + part.id + "/" + i,
          kind: "tool",
          content,
        });
    } else {
      entries.push({
        id: "note/" + part.id,
        kind: "commentary",
        content: readableReply(part.text),
      });
    }
  }
  for (const item of tools) {
    if (
      live &&
      !acting &&
      !approval &&
      tools.length === 1 &&
      (!item.stage || item.stage === "executing")
    )
      continue;
    entries.push({
      id: "live/" + item.id,
      kind: "tool",
      content: toolActivity(item.name) ?? "工具调用",
    });
  }
  for (const item of delegates) {
    if (state.delegations?.some((d) => d.task_id === item.id)) continue;
    entries.push({
      id: "live-delegate/" + item.id,
      kind: "tool",
      content:
        (specialistLabels[item.expertId] ??
          roleLabels[item.role] ??
          "专业任务") + "处理中",
    });
  }

  // A clarification alone adds nothing to a short answer. Keep explicit
  // approvals and edits visible even when there is no public work to expand.
  const hasWork = entries.length > 0 || !!singleTool;
  const actions = hasWork
    ? decisions
    : decisions.filter((action) => action !== "provide_input");
  if (!hasWork && phase === "complete" && actions.length)
    return (
      <RunActivity
        announce={announce && !previous}
        status="complete"
        statusLabel={actions.map(interactionNotice).join(" · ")}
        entries={[]}
      />
    );
  actions.forEach((action, index) =>
    entries.push({
      id: "decision/" + index,
      kind: "commentary",
      content: interactionNotice(action),
    }),
  );

  let title = status;
  const thinking =
    live &&
    !acting &&
    !approval &&
    !tools.length &&
    !delegates.length &&
    !current &&
    !!streaming?.reasoningActive;
  if (phase === "complete" || writing || acting) {
    if (!singleTool && !entries.length) return null;
    if (failed)
      title =
        (state.status === "completed" && hasReply ? "回复完成 · " : "") +
        `${failed} 次工具调用失败`;
    else if (failedSteps) title = `${failedSteps} 步未完成`;
    else if (count)
      title =
        completed === count
          ? `已完成 ${count} 步`
          : `执行过程 · ${completed}/${count}`;
    else if (singleTool) title = "已" + singleTool;
    else if (calls) title = `${calls} 次工具调用`;
    else title = "执行过程";
  } else if (
    !stopping &&
    !waiting &&
    approval &&
    (live || phase === "requires-action")
  ) {
    title = "等待确认：" + approval.title;
  } else if (live) {
    const sources = streaming?.sourceActivity;
    if (tools.length > 1) title = `正在处理 ${tools.length} 项任务`;
    else if (
      sources &&
      !delegates.length &&
      !hasReply &&
      (!tools.length ||
        tools[0]?.name === "read_project_evidence" ||
        tools[0]?.name === "search_project_evidence")
    ) {
      title = `已检索 ${sources.searches} 次 · 查阅依据 ${sources.reads} 次`;
    } else if (tools.length) title = activeToolLabel(tools[0]!);
    else if (delegates.length)
      title =
        (specialistLabels[delegates[0]!.expertId] ??
          roleLabels[delegates[0]!.role] ??
          "专业任务") + "处理中";
    else if (current) title = current.title;
    else if (episode && state.status === "running") title = "正在制作分镜";
    else if (appliedSkills.length === 1) title = "正在使用" + appliedSkills[0];
    else if (thinking) title = "思考中";
  }
  // The action card itself is the waiting state. Keep failures visible even
  // when the user has never expanded the disclosure.
  if (phase !== "complete" && !writing && !acting) {
    if (!stopping && (live || phase === "requires-action") && count > 1)
      title += ` · ${completed}/${count}`;
    if (failed) title += ` · ${failed} 次工具调用失败`;
    if (failedSteps) title += ` · ${failedSteps} 步未完成`;
  }
  if (charges.length) {
    if (missingCharges > 0)
      title += ` · 费用回执 ${charges.length}/${expectedCharges}`;
    else if (charges.length === 1) title += " · " + charges[0]!.charge;
    else title += ` · ${charges.length} 项费用`;
  }
  return (
    <RunActivity
      announce={!previous && announce}
      status={writing ? "complete" : thinking ? "thinking" : phase}
      statusLabel={title}
      warning={!!(failed || failedSteps)}
      entries={entries}
      open={expanded?.running === running ? expanded.open : running}
      onOpenChange={(open) => setExpanded({ running, open })}
    />
  );
}
