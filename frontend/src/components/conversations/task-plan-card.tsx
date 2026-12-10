"use client";

import {
  CheckCircle2,
  Circle,
  Clock,
  LoaderCircle,
  XCircle,
} from "lucide-react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { ConversationTaskPlan } from "./conversation-state";

const stepStatuses = {
  pending: { label: "待执行", icon: Circle, status: "pending" },
  running: { label: "执行中", icon: LoaderCircle, status: "running" },
  waiting_approval: { label: "等待确认", icon: Clock, status: undefined },
  completed: { label: "已完成", icon: CheckCircle2, status: undefined },
  skipped: { label: "已跳过", icon: Circle, status: undefined },
  failed: { label: "未完成", icon: XCircle, status: "error" },
} as const;

export function TaskPlanCard({
  plan,
  active,
}: {
  plan: ConversationTaskPlan;
  active: boolean;
}) {
  if (!plan.steps.length) return null;
  const waiting = plan.steps.find((step) => step.status === "waiting_approval");
  const running = plan.steps.find((step) => step.status === "running");
  const status = waiting
    ? `等待确认：${waiting.title}`
    : (running?.title ?? "执行进度");

  return (
    <Trace aria-label="任务执行计划">
      <TraceCollapsible>
        <TraceCollapsibleTrigger className="min-h-8 pointer-coarse:min-h-11">
          <TraceLine status={active && !waiting ? "running" : undefined}>
            <TraceTitle>{status}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {plan.steps.map((step) => {
              const { label, icon: Icon, status } = stepStatuses[step.status];
              return (
                <TraceLine key={step.step_id} status={status}>
                  <TraceIcon>
                    <Icon />
                  </TraceIcon>
                  <TraceTitle>{step.title}</TraceTitle>
                  <TraceDescription>
                    {step.output_summary
                      ? `${label} · ${step.output_summary}`
                      : label}
                  </TraceDescription>
                </TraceLine>
              );
            })}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
