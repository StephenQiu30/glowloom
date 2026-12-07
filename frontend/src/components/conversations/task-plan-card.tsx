"use client";

import {
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  SkipForward,
  XCircle,
} from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type {
  ConversationIntentSummary,
  ConversationTaskPlan,
  ConversationTaskPlanStepStatus,
} from "./conversation-state";

const domainLabels: Record<string, string> = {
  qa_chat: "对话问答",
  knowledge_research: "知识核查",
  canvas_design: "画布编排",
  script_creation: "剧本创作",
  media_generation: "素材生成",
  memory_preference: "记忆偏好",
  composite_workflow: "复合编排",
};

const stepRoleLabels: Record<string, string> = {
  producer: "制片",
  scriptwriter: "编剧",
  asset_director: "美术",
  production: "制作",
  continuity_reviewer: "质检",
};

const stepStatusLabels: Record<ConversationTaskPlanStepStatus, string> = {
  pending: "待执行",
  running: "执行中",
  waiting_approval: "等待确认",
  completed: "已完成",
  skipped: "已跳过",
  failed: "未完成",
};

function StepStatusIcon({
  status,
}: {
  status: ConversationTaskPlanStepStatus;
}) {
  switch (status) {
    case "completed":
      return (
        <CheckCircle2
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-emerald-500"
        />
      );
    case "running":
      return (
        <Loader2
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 animate-spin text-sky-500 motion-reduce:animate-none"
        />
      );
    case "waiting_approval":
      return (
        <Clock
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-amber-500"
        />
      );
    case "skipped":
      return (
        <SkipForward
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        />
      );
    case "failed":
      return (
        <XCircle
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-destructive"
        />
      );
    default:
      return (
        <Circle
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60"
        />
      );
  }
}

function formatDuration(durationMs?: number) {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return null;
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export function TaskPlanCard({
  plan,
  intent,
  active,
}: {
  plan: ConversationTaskPlan;
  intent?: ConversationIntentSummary;
  active: boolean;
}) {
  if (!plan.steps.length) return null;
  const completedCount = plan.steps.filter(
    (step) => step.status === "completed",
  ).length;
  const runningStep = plan.steps.find(
    (step) => step.status === "running" || step.status === "waiting_approval",
  );
  const failedCount = plan.steps.filter(
    (step) => step.status === "failed",
  ).length;
  const domainLabel = intent
    ? (domainLabels[intent.primary_domain] ?? intent.primary_domain)
    : undefined;
  const isInProgress = active || Boolean(runningStep);

  const summaryTitle = runningStep
    ? `执行计划（${completedCount}/${plan.steps.length}）· 正在${runningStep.title}`
    : failedCount > 0
      ? `执行计划（已完成 ${completedCount}/${plan.steps.length}，${failedCount} 项未完成）`
      : `执行计划（已完成 ${completedCount}/${plan.steps.length}）`;

  return (
    <Trace aria-label="任务执行计划">
      <TraceCollapsible defaultOpen={isInProgress}>
        <TraceCollapsibleTrigger className="min-h-8 pointer-coarse:min-h-11">
          <TraceLine status={isInProgress ? "running" : undefined}>
            <TraceTitle>
              {summaryTitle}
              {domainLabel ? (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {domainLabel}
                </span>
              ) : null}
              {plan.replan_count > 0 ? (
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                  · 已局部重规划
                </span>
              ) : null}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <ol className="space-y-2 text-xs">
            {plan.steps.map((step, index) => {
              const roleLabel = stepRoleLabels[step.role] ?? step.role;
              const duration = formatDuration(step.duration_ms);
              return (
                <li
                  key={step.step_id}
                  className="flex items-start gap-2 leading-5"
                >
                  <StepStatusIcon status={step.status} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-foreground">
                        {index + 1}. {step.title}
                      </span>
                      <span className="text-muted-foreground">
                        {roleLabel} · {stepStatusLabels[step.status]}
                        {duration ? ` · ${duration}` : ""}
                      </span>
                    </div>
                    {step.output_summary ? (
                      <p className="mt-0.5 line-clamp-2 text-muted-foreground">
                        {step.output_summary}
                      </p>
                    ) : null}
                    {step.status === "failed" && step.error_code ? (
                      <p className="mt-0.5 text-destructive">
                        原因：{step.error_code}
                      </p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
