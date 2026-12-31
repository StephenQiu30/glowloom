"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import type { FlowNode } from "./creation-flow";
import { getRunInteraction, respondRunInteraction } from "@/api/agent";
import { Button } from "@/components/ui/button";
import { ClipboardCheck, MessageSquareText } from "lucide-react";
import { ApprovalCard } from "@/components/ui/assistant-ui/elements/approval-card";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { interactionNotice } from "./conversation-live";
import { ConversationPending } from "./conversation-activity";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { RequestError } from "@/lib/request";

const requestLabels = {
  clarification: "需要补充信息",
  plan_review: "确认执行计划",
  action_approval: "确认本次操作",
  checkpoint_handoff: "确认阶段结果",
} satisfies Record<API.RunInteraction["kind"], string>;

type Props = {
  projectID: string;
  sessionID: string;
  runID: string;
  interactionID: string;
  flow?: FlowNode[];
  disabled: boolean;
  reload: (id: string) => Promise<void>;
};

// The card is keyed by the committed question. Payment decisions always use CreationApproval.
export function RunInteractionCard({
  projectID,
  sessionID,
  runID,
  interactionID,
  flow,
  disabled,
  reload,
}: Props) {
  const [item, setItem] = useState<API.RunInteraction>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [omitted, setOmitted] = useState<string[]>([]);
  const [expired, setExpired] = useState(false);
  const [retry, setRetry] = useState<API.InteractionAnswer>();
  const flight = useRef(false);
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    const { signal } = controller;
    void getRunInteraction(
      { pid: projectID, sid: sessionID, rid: runID },
      { signal },
    )
      .then((view) => {
        if (signal.aborted) return;
        if (view.run_id !== runID || view.id !== interactionID) {
          setError("请求已变化，请刷新本轮记录。");
          return;
        }
        setItem(view);
        setError("");
      })
      .catch((cause: unknown) => {
        if (!signal.aborted) setError(readErrorMessage(cause));
      });
    return () => controller.abort();
  }, [projectID, sessionID, runID, interactionID, attempt]);
  useEffect(() => {
    if (!item || item.status !== "pending") return;
    let id: ReturnType<typeof setTimeout>;
    function checkExpiry(deadline: number) {
      const remaining = deadline - Date.now();
      if (!(remaining > 0)) {
        setExpired(true);
        return;
      }
      id = setTimeout(
        () => checkExpiry(deadline),
        Math.min(remaining, 2147483647),
      );
    }
    checkExpiry(Date.parse(item.expires_at));
    return () => clearTimeout(id);
  }, [item]);
  async function send(body: API.InteractionAnswer) {
    const signal = lifecycle.current?.signal;
    if (
      !item ||
      disabled ||
      flight.current ||
      !signal ||
      signal.aborted ||
      item.status !== "pending" ||
      !item.allowed_actions.includes(body.action) ||
      !(Date.parse(item.expires_at) > Date.now())
    )
      return;
    const route = { pid: projectID, sid: sessionID, rid: runID };
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      const receipt = await respondRunInteraction(route, body, { signal });
      if (signal.aborted) return;
      if (
        receipt.run_id !== runID ||
        receipt.id !== interactionID ||
        receipt.decision_id !== body.decision_id ||
        receipt.resolution_action !== body.action ||
        receipt.status !== "resolved"
      )
        throw new Error("receipt");
      setItem(receipt);
      setRetry(undefined);
      await reload(runID);
    } catch (cause) {
      if (signal.aborted) return;
      // On an ambiguous response, read the original decision before offering the same request again.
      if (
        cause instanceof RequestError &&
        [401, 403, 404].includes(cause.status)
      ) {
        setItem(undefined);
        setError(readErrorMessage(cause));
        return;
      }
      if (cause instanceof RequestError && cause.status === 400) {
        setError("回复内容有误，请检查后重试。");
        setRetry(undefined);
        return;
      }
      setRetry(body);
      try {
        const current = await getRunInteraction(route, { signal });
        if (signal.aborted) return;
        if (current.id !== interactionID || current.run_id !== runID) {
          setItem(undefined);
          setError("请求已变化，请刷新本轮记录。");
        } else {
          setItem(current);
          if (current.status !== "pending") setRetry(undefined);
          else setError("尚未查到确认结果，请核对后重试原回复。");
        }
      } catch (readError) {
        if (signal.aborted) return;
        if (
          readError instanceof RequestError &&
          [401, 403, 404].includes(readError.status)
        ) {
          setItem(undefined);
          setError(readErrorMessage(readError));
        } else setError("回复结果待核对，请重试原回复。");
      }
      if (!signal.aborted) await reload(runID);
    } finally {
      flight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const refresh = () => {
    setAttempt((n) => n + 1);
    void reload(runID);
  };
  if (!item)
    return error ? (
      <ErrorState
        title="无法读取请求"
        detail={error}
        retrying={false}
        onRetry={refresh}
      />
    ) : (
      <ConversationPending label="正在读取请求" />
    );
  const recheck =
    item.kind === "checkpoint_handoff" &&
    !item.steps.length &&
    item.allowed_actions.includes("approve") &&
    !item.allowed_actions.includes("reject_with_feedback");
  if (item.status === "resolved") {
    return (
      <ApprovalCard
        state="done"
        title={item.title}
        icon={<ClipboardCheck className="size-4" />}
        statusLabel={interactionNotice(item.resolution_action)}
      />
    );
  }
  if (item.status !== "pending" || expired)
    return (
      <div role="status" className="text-sm text-muted-foreground">
        {item.status === "cancelled" ? "已取消后续操作" : "请求已过期"}
        {expired && item.status === "pending" && (
          <Button size="sm" variant="ghost" onClick={refresh}>
            刷新
          </Button>
        )}
      </div>
    );
  const allows = (action: API.InteractionAnswer["action"]) =>
    item.allowed_actions.includes(action);
  const locked = disabled || busy || !!retry;
  const input = allows("provide_input");
  const answer = text.trim();
  const reply = (action: API.InteractionAnswer["action"]) =>
    void send({
      interaction_id: interactionID,
      decision_id: crypto.randomUUID(),
      action,
      ...(action === "edit" ? { omit_step_ids: omitted } : {}),
      ...(action === "provide_input" || action === "reject_with_feedback"
        ? { answer }
        : {}),
    });
  // Retrying must replay the original decision ID. Cancel is separate from
  // feedback and never grants or denies permission for future runs.
  const actions = retry ? (
    <Button
      size="sm"
      disabled={busy || disabled}
      onClick={() => void send(retry)}
    >
      重试原回复
    </Button>
  ) : (
    <>
      {allows("cancel") && (
        <Button
          size="sm"
          variant="ghost"
          disabled={locked}
          onClick={() => reply("cancel")}
        >
          取消后续操作
        </Button>
      )}
      {input && (
        <Button
          size="sm"
          disabled={locked || !answer}
          onClick={() => reply("provide_input")}
        >
          提交补充
        </Button>
      )}
      {allows("edit") && omitted.length > 0 && (
        <Button
          size="sm"
          disabled={locked || !!answer || omitted.length === item.steps.length}
          onClick={() => reply("edit")}
        >
          按调整后的计划继续
        </Button>
      )}
    </>
  );
  return (
    <ApprovalCard
      state="request"
      className="max-w-xl rounded-2xl"
      title={item.title}
      subtitle={
        recheck ? "任务已暂停" : input ? undefined : requestLabels[item.kind]
      }
      icon={
        input ? (
          <MessageSquareText className="size-4" />
        ) : (
          <ClipboardCheck className="size-4" />
        )
      }
      aria-busy={busy}
      actions={actions}
      onAllowOnce={
        !retry && allows("approve") && !omitted.length
          ? () => reply("approve")
          : undefined
      }
      allowOnceLabel={recheck ? "重新检查并继续" : "确认继续"}
      allowOnceDisabled={locked || !!answer}
      onDeny={
        !retry && allows("reject_with_feedback")
          ? () => reply("reject_with_feedback")
          : undefined
      }
      denyLabel="退回修改"
      denyDisabled={locked || !answer || omitted.length > 0}
    >
      {item.kind === "plan_review" &&
        allows("edit") &&
        item.steps.length > 0 && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Typeset as="span" aria-live="polite">
              已选 {item.steps.length - omitted.length} / {item.steps.length} 步
            </Typeset>
            {omitted.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={locked}
                onClick={() => setOmitted([])}
              >
                全选
              </Button>
            )}
          </div>
        )}
      {item.steps.length > 0 && (
        <ol className="space-y-2 text-sm">
          {item.steps.map((step) => {
            const node = flow?.find((n) => n.id === step.step_id);
            return (
              <li className="min-w-0 break-words" key={step.step_id}>
                {step.can_omit && allows("edit") ? (
                  <Label className="flex items-center gap-2">
                    <Checkbox
                      disabled={locked}
                      checked={!omitted.includes(step.step_id)}
                      onCheckedChange={(checked) =>
                        setOmitted((old) =>
                          checked
                            ? old.filter((id) => id !== step.step_id)
                            : [...old, step.step_id],
                        )
                      }
                    />
                    {step.title}（可选）
                  </Label>
                ) : (
                  step.title
                )}
                {node && node.task.trim() !== step.title.trim() && (
                  <Typeset variant="caption" className="whitespace-pre-wrap">
                    {node.task}
                  </Typeset>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {(input || allows("reject_with_feedback")) && (
        <Textarea
          aria-label={input ? "补充信息" : "修改意见"}
          aria-keyshortcuts={input ? "Control+Enter Meta+Enter" : undefined}
          placeholder={input ? "输入你的回答" : "填写修改意见后退回"}
          value={text}
          disabled={locked}
          maxLength={2000}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (
              !input ||
              locked ||
              !answer ||
              event.key !== "Enter" ||
              !(event.ctrlKey || event.metaKey) ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            event.preventDefault();
            reply("provide_input");
          }}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {error && (
        <FeedbackToast message={error} onDismiss={() => setError("")} />
      )}
    </ApprovalCard>
  );
}
