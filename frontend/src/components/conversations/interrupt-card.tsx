"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type InterruptKind =
  "clarification" | "plan_review" | "action_approval" | "checkpoint_handoff";

export type InterruptAction =
  "approve" | "edit" | "provide_input" | "reject_with_feedback" | "cancel";

export interface InterruptFieldSpec {
  name: string;
  label: string;
  type: "text" | "textarea" | "select" | "number" | "boolean" | "steps";
  required?: boolean;
  defaultValue?: unknown;
  options?: Array<{ value: string; label: string }>;
  placeholder?: string;
}

export interface InterruptPlanStepItem {
  stepId: string;
  title: string;
  goal: string;
  enabled?: boolean;
}

export interface InterruptCardData {
  id: string;
  kind: InterruptKind;
  status: "pending" | "resolved" | "expired" | "cancelled";
  title: string;
  summary?: string;
  allowedActions: InterruptAction[];
  schema?: {
    fields?: InterruptFieldSpec[];
    editableSteps?: boolean;
    allowFeedback?: boolean;
  };
  payload?: {
    steps?: InterruptPlanStepItem[];
    quoteSummary?: string;
    [key: string]: unknown;
  };
  resolutionAction?: InterruptAction;
}

export interface InterruptCardProps {
  interrupt: InterruptCardData;
  submitting?: boolean;
  onRespond: (response: {
    action: InterruptAction;
    data?: Record<string, unknown>;
    feedback?: string;
  }) => Promise<void> | void;
}

const KIND_LABELS: Record<InterruptKind, string> = {
  clarification: "需要补充信息",
  plan_review: "执行计划审阅",
  action_approval: "关键动作确认",
  checkpoint_handoff: "阶段成果审阅",
};

/**
 * Universal Agent HITL Interrupt Card (Design 58 §4.2):
 * Renders all 4 unified interrupt kinds (`clarification`, `plan_review`,
 * `action_approval`, `checkpoint_handoff`) and supports all 5 recovery actions
 * (`approve`, `edit`, `provide_input`, `reject_with_feedback`, `cancel`).
 */
export function InterruptCard({
  interrupt,
  submitting = false,
  onRespond,
}: InterruptCardProps) {
  const initialFieldValues: Record<string, string> = {};
  for (const field of interrupt.schema?.fields ?? []) {
    initialFieldValues[field.name] =
      field.defaultValue !== undefined ? String(field.defaultValue) : "";
  }
  const [fieldValues, setFieldValues] =
    useState<Record<string, string>>(initialFieldValues);
  const [steps, setSteps] = useState<InterruptPlanStepItem[]>(() =>
    (interrupt.payload?.steps ?? []).map((step) => ({
      ...step,
      enabled: step.enabled !== false,
    })),
  );
  const [feedback, setFeedback] = useState("");
  const [showFeedbackInput, setShowFeedbackInput] = useState(false);

  const isPending = interrupt.status === "pending";
  const can = (action: InterruptAction) =>
    isPending && interrupt.allowedActions.includes(action);

  const handleFieldChange = (name: string, value: string) => {
    setFieldValues((prev) => ({ ...prev, [name]: value }));
  };

  const toggleStep = (stepId: string, checked: boolean) => {
    setSteps((prev) =>
      prev.map((step) =>
        step.stepId === stepId ? { ...step, enabled: checked } : step,
      ),
    );
  };

  const buildEditedData = (): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...fieldValues };
    if (steps.length > 0) {
      out.steps = steps.map((s) => ({
        stepId: s.stepId,
        enabled: s.enabled !== false,
        goal: s.goal,
      }));
    }
    return out;
  };

  return (
    <Card className="border-border bg-card">
      <CardHeader className="gap-1.5 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Badge variant={isPending ? "default" : "secondary"}>
              {KIND_LABELS[interrupt.kind]}
            </Badge>
            <CardTitle className="text-sm font-medium text-foreground">
              {interrupt.title}
            </CardTitle>
          </div>
          {!isPending && (
            <Badge variant="outline">
              {interrupt.status === "resolved"
                ? `已处理 (${interrupt.resolutionAction ?? "done"})`
                : interrupt.status === "expired"
                  ? "已过期"
                  : "已取消"}
            </Badge>
          )}
        </div>
        {interrupt.summary && (
          <CardDescription className="text-xs text-muted-foreground">
            {interrupt.summary}
          </CardDescription>
        )}
      </CardHeader>

      <CardContent className="space-y-3 pt-0">
        {typeof interrupt.payload?.quoteSummary === "string" && (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
            {interrupt.payload.quoteSummary}
          </div>
        )}

        {steps.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">
              计划步骤（可勾选保留或取消）
            </div>
            {steps.map((step) => (
              <div
                key={step.stepId}
                className="flex items-start gap-2 rounded-md border border-border bg-background px-3 py-2"
              >
                <Checkbox
                  id={`step-${interrupt.id}-${step.stepId}`}
                  checked={step.enabled !== false}
                  disabled={!isPending || submitting}
                  onCheckedChange={(checked) =>
                    toggleStep(step.stepId, Boolean(checked))
                  }
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <Label
                    htmlFor={`step-${interrupt.id}-${step.stepId}`}
                    className="text-xs font-medium text-foreground"
                  >
                    {step.title}
                  </Label>
                  <p className="text-xs text-muted-foreground">{step.goal}</p>
                </div>
              </div>
            ))}
          </div>
        )}

        {(interrupt.schema?.fields ?? []).map((field) => (
          <div key={field.name} className="space-y-1.5">
            <Label
              htmlFor={`field-${interrupt.id}-${field.name}`}
              className="text-xs font-medium text-foreground"
            >
              {field.label}
              {field.required ? " *" : ""}
            </Label>
            {field.type === "textarea" ? (
              <Textarea
                id={`field-${interrupt.id}-${field.name}`}
                value={fieldValues[field.name] ?? ""}
                placeholder={field.placeholder}
                disabled={!isPending || submitting}
                onChange={(e) => handleFieldChange(field.name, e.target.value)}
                rows={2}
              />
            ) : (
              <Input
                id={`field-${interrupt.id}-${field.name}`}
                type={field.type === "number" ? "number" : "text"}
                value={fieldValues[field.name] ?? ""}
                placeholder={field.placeholder}
                disabled={!isPending || submitting}
                onChange={(e) => handleFieldChange(field.name, e.target.value)}
              />
            )}
          </div>
        ))}

        {showFeedbackInput && can("reject_with_feedback") && (
          <div className="space-y-1.5">
            <Label
              htmlFor={`feedback-${interrupt.id}`}
              className="text-xs font-medium text-foreground"
            >
              修改建议（Agent 将保留上下文并原地重规划）
            </Label>
            <Textarea
              id={`feedback-${interrupt.id}`}
              value={feedback}
              placeholder="例如：换成更快的模型，或只先生成前 2 个镜头"
              disabled={submitting}
              onChange={(e) => setFeedback(e.target.value)}
              rows={2}
            />
          </div>
        )}
      </CardContent>

      {isPending && (
        <CardFooter className="flex flex-wrap items-center gap-2 pt-0">
          {can("provide_input") && (
            <Button
              size="sm"
              disabled={submitting}
              onClick={() =>
                void onRespond({
                  action: "provide_input",
                  data: fieldValues,
                })
              }
            >
              提交并继续
            </Button>
          )}
          {can("approve") && (
            <Button
              size="sm"
              disabled={submitting}
              onClick={() => void onRespond({ action: "approve" })}
            >
              批准并继续
            </Button>
          )}
          {can("edit") && (
            <Button
              size="sm"
              variant="secondary"
              disabled={submitting}
              onClick={() =>
                void onRespond({
                  action: "edit",
                  data: buildEditedData(),
                })
              }
            >
              按修改续跑
            </Button>
          )}
          {can("reject_with_feedback") &&
            (showFeedbackInput ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting || feedback.trim().length === 0}
                onClick={() =>
                  void onRespond({
                    action: "reject_with_feedback",
                    feedback: feedback.trim(),
                  })
                }
              >
                提交建议重规划
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setShowFeedbackInput(true)}
              >
                提意见重做
              </Button>
            ))}
          {can("cancel") && (
            <Button
              size="sm"
              variant="ghost"
              disabled={submitting}
              onClick={() => void onRespond({ action: "cancel" })}
            >
              取消
            </Button>
          )}
        </CardFooter>
      )}
    </Card>
  );
}
