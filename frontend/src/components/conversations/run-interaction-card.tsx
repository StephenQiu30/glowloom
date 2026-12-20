"use client";

import { useEffect, useRef, useState } from "react";
import type { FlowNode } from "./creation-flow";
import { getRunInteraction, respondRunInteraction } from "@/api/agent";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";

const notices: Record<API.InteractionAnswer["action"], string> = {
  provide_input: "已补充信息",
  edit: "已调整计划",
  approve: "已确认继续",
  reject_with_feedback: "已提交反馈",
  cancel: "已取消后续操作",
};
export function interactionNotice(value: unknown) {
  return typeof value === "string" && Object.hasOwn(notices, value)
    ? notices[value as keyof typeof notices]
    : "已回复";
}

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
    const remaining = Date.parse(item.expires_at) - Date.now();
    const id = setTimeout(() => setExpired(true), Math.max(0, remaining));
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
    return (
      <div role="status" className="text-sm text-muted-foreground">
        {error || "正在读取请求…"}
        {error && (
          <Button size="sm" variant="ghost" onClick={refresh}>
            刷新
          </Button>
        )}
      </div>
    );
  if (item.status !== "pending" || expired)
    return (
      <div role="status" className="text-sm text-muted-foreground">
        {item.status === "resolved"
          ? interactionNotice(item.resolution_action)
          : item.status === "cancelled"
            ? "已取消后续操作"
            : "请求已过期"}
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
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{item.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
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
                  {node && (
                    <p className="text-xs whitespace-pre-wrap text-muted-foreground">
                      {node.task}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {(input || allows("reject_with_feedback")) && (
          <Textarea
            aria-label={input ? "补充信息" : "修改意见"}
            placeholder={input ? "输入补充信息" : "如需退回，请填写修改意见"}
            value={text}
            disabled={locked}
            maxLength={2000}
            onChange={(event) => setText(event.target.value)}
          />
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        {retry ? (
          <Button
            size="sm"
            disabled={busy || disabled}
            onClick={() => void send(retry)}
          >
            重试原回复
          </Button>
        ) : (
          <>
            {input && (
              <Button
                size="sm"
                disabled={locked || !answer}
                onClick={() => reply("provide_input")}
              >
                提交补充
              </Button>
            )}
            {allows("approve") && !omitted.length && (
              <Button
                size="sm"
                disabled={locked || !!answer}
                onClick={() => reply("approve")}
              >
                确认继续
              </Button>
            )}
            {allows("edit") && omitted.length > 0 && (
              <Button
                size="sm"
                disabled={
                  locked || !!answer || omitted.length === item.steps.length
                }
                onClick={() => reply("edit")}
              >
                按调整后的计划继续
              </Button>
            )}
            {allows("reject_with_feedback") && (
              <Button
                size="sm"
                variant="outline"
                disabled={locked || !answer || omitted.length > 0}
                onClick={() => reply("reject_with_feedback")}
              >
                退回修改
              </Button>
            )}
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
          </>
        )}
      </CardFooter>
    </Card>
  );
}
