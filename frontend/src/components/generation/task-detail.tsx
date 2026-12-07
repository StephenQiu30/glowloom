"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, FileText, RotateCw } from "lucide-react";
import { saveAs } from "file-saver";
import {
  cancelOperation,
  getOperation,
  getOperationText,
  recoverOperation,
} from "@/api/operations";
import {
  BillingOutcomeView,
  billingFailureMessage,
} from "@/components/billing/billing-outcome";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ContentState } from "@/components/layout/content-state";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { RequestError } from "@/lib/request";
import { AudioSubtitles } from "./audio-subtitles";
import {
  activeTask,
  flowError,
  generationStatusLabel,
  requireTask,
  usableTextOutput,
  type Task,
} from "./contracts";
import { GenerationPlaceholder } from "./generation-placeholder";
import { QuoteCostDetail } from "./quote-cost-detail";
import { ResultMediaActions } from "./result-media-actions";
import { ResultFrame, ResultMediaPreview } from "./result-media-preview";

type TaskDetailProps = {
  adoptLabel?: string;
  taskName?: string;
  projectID: string;
  id: string;
  onAdopt?: (id: string, kind: string) => Promise<void> | void;
  onAdoptText?: (operationID: string, outputID: string) => Promise<void> | void;
  onReuse?: (task: Task) => void;
  outputID?: string;
  presentation?: "default" | "asset" | "inline";
  resultActions?: boolean;
  onAvailabilityChange?: (available: boolean) => void;
};
export function TaskDetail(props: TaskDetailProps) {
  return <ScopedTaskDetail key={`${props.projectID}/${props.id}`} {...props} />;
}
function ScopedTaskDetail({
  projectID,
  id,
  onAdopt,
  adoptLabel = "采用结果到画布",
  taskName,
  onAdoptText,
  onReuse,
  outputID,
  presentation = "default",
  resultActions = false,
  onAvailabilityChange,
}: TaskDetailProps) {
  const [loadedTask, setTask] = useState<Task | null>(null),
    [failure, setFailure] = useState<{ scope: string; message: string } | null>(
      null,
    ),
    [retry, setRetry] = useState(0),
    [confirmCancel, setConfirmCancel] = useState(false),
    [pendingScope, setPendingScope] = useState<string | null>(null),
    [recoveryScope, setRecoveryScope] = useState<string | null>(null);
  const scope = `${projectID}/${id}`;
  const pending = pendingScope === scope;
  const error = failure?.scope === scope ? failure.message : "";
  function setError(message: string) {
    setFailure({ scope, message });
  }
  const task =
    loadedTask?.id === id && loadedTask.project_id === projectID
      ? loadedTask
      : null;
  const cancelKey = useRef<string | null>(null);
  const recoverKey = useRef<{
    scope: string;
    key: string;
    inFlight: boolean;
  } | null>(null);
  const actionScope = useRef(`${projectID}/${id}`);
  useEffect(() => {
    actionScope.current = `${projectID}/${id}`;
    return () => {
      actionScope.current = "";
      recoverKey.current = null;
    };
  }, [projectID, id]);
  async function recover() {
    if (pending) return;
    const scope = `${projectID}/${id}`;
    if (recoverKey.current?.scope !== scope)
      recoverKey.current = { scope, key: crypto.randomUUID(), inFlight: false };
    const intent = recoverKey.current;
    if (intent.inFlight) return;
    intent.inFlight = true;
    setPendingScope(scope);
    setError("");
    try {
      const receipt = await recoverOperation(
        { id },
        { project_id: projectID },
        { headers: { "Idempotency-Key": intent.key } },
      );
      if (actionScope.current !== scope || recoverKey.current !== intent)
        return;
      if (
        receipt.target_id !== id ||
        receipt.target_type !== "operation" ||
        receipt.action !== "recover" ||
        typeof receipt.accepted !== "boolean"
      )
        throw new RequestError("invalid_receipt");
      recoverKey.current = null;
      if (receipt.accepted) setRecoveryScope(scope);
      setRetry((n) => n + 1);
    } catch (e) {
      if (actionScope.current === scope && recoverKey.current === intent)
        setError(flowError(e));
    } finally {
      intent.inFlight = false;
      if (
        actionScope.current === scope &&
        (!recoverKey.current || recoverKey.current === intent)
      )
        setPendingScope(null);
    }
  }
  const [adopting, setAdopting] = useState(false);
  const [assetDenied, setAssetDenied] = useState(false);
  async function adopt(asset: string, kind: string) {
    if (adopting) return;
    setAdopting(true);
    setError("");
    try {
      await onAdopt?.(asset, kind);
    } catch (e) {
      setError(e instanceof Error ? e.message : "采用结果未确认，请重试。");
    } finally {
      setAdopting(false);
    }
  }
  async function adoptText(output: string) {
    if (adopting || !onAdoptText) return;
    setAdopting(true);
    setError("");
    try {
      await onAdoptText(id, output);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "采用结果未确认，请重试。",
      );
    } finally {
      setAdopting(false);
    }
  }
  useEffect(() => {
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const t = requireTask(
          await getOperation(
            { id, project_id: projectID },
            { signal: c.signal },
          ),
          projectID,
        );
        if (c.signal.aborted) return;
        if (t.id !== id) throw new RequestError("invalid_receipt");
        setTask(t);
        setFailure({ scope: `${projectID}/${id}`, message: "" });
        if (presentation === "asset") setAssetDenied(false);
        if (presentation === "asset")
          onAvailabilityChange?.(
            !outputID ||
              !!t.outputs?.some(
                (output) =>
                  output.id === outputID &&
                  (output.moderation_status === "passed" ||
                    usableTextOutput(output)),
              ),
          );
        const recovering =
          recoveryScope === `${projectID}/${id}` &&
          ["pending", "recoverable"].includes(
            t.billing_outcome?.delivery_state ?? "",
          );
        if (activeTask(t.status) || recovering)
          timer = setTimeout(() => void read(), 3000);
      } catch (e) {
        if (!c.signal.aborted) {
          if (presentation === "asset") {
            setTask(null);
            onAvailabilityChange?.(false);
            setConfirmCancel(false);
            setAssetDenied(
              e instanceof RequestError && [401, 403, 404].includes(e.status),
            );
          }
          setFailure({ scope: `${projectID}/${id}`, message: flowError(e) });
        }
      }
    }
    void read();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [
    id,
    projectID,
    retry,
    recoveryScope,
    presentation,
    onAvailabilityChange,
    outputID,
  ]);
  async function cancel() {
    if (pending) return;
    setPendingScope(scope);
    cancelKey.current ??= crypto.randomUUID();
    try {
      const receipt = await cancelOperation(
        { id },
        { project_id: projectID },
        { headers: { "Idempotency-Key": cancelKey.current } },
      );
      if (
        typeof receipt.accepted !== "boolean" ||
        receipt.target_id !== id ||
        receipt.target_type !== "operation" ||
        receipt.action !== "cancel"
      )
        throw new RequestError("invalid_receipt");
      if (actionScope.current !== scope) return;
      setConfirmCancel(false);
      setRetry((n) => n + 1);
    } catch (e) {
      if (actionScope.current === scope) {
        setError(flowError(e));
      }
    } finally {
      if (actionScope.current === scope) setPendingScope(null);
    }
  }
  const missingDocumentBody =
    (task?.status === "completed" ||
      task?.billing_outcome?.delivery_state === "ready") &&
    (task.capability?.startsWith("text.") ||
      task.capability?.startsWith("document.")) &&
    task.outputs?.some(
      (output) =>
        (!outputID || output.id === outputID) &&
        output.kind === "json" &&
        output.moderation_status === "passed" &&
        !output.text,
    );
  const readRatio = (params?: Record<string, unknown>) =>
    typeof params?.aspect_ratio === "string"
      ? params.aspect_ratio
      : typeof params?.ratio === "string"
        ? params.ratio
        : undefined;
  const ratio =
    readRatio(task?.params as Record<string, unknown> | undefined) ??
    readRatio(
      task?.editor_draft?.params as Record<string, unknown> | undefined,
    );
  const mediaKind = task?.capability?.split(".")[0];
  const visual = mediaKind === "image" || mediaKind === "video";
  const outputs =
    task?.outputs?.filter(
      (o) =>
        (!outputID || o.id === outputID) &&
        o.media_asset_id &&
        o.moderation_status === "passed",
    ) ?? [];
  const pendingVisual =
    visual && task && activeTask(task.status) && !outputs.length && !error ? (
      <ResultFrame kind={mediaKind} ratio={ratio}>
        <Skeleton className="absolute inset-0" aria-hidden />
        <span className="relative text-sm text-muted-foreground">
          {generationStatusLabel(task)}
        </span>
      </ResultFrame>
    ) : null;
  const preview = (
    <>
      {(task?.status === "completed" ||
        task?.billing_outcome?.delivery_state === "ready") &&
        task.audio_subtitle && (
          <AudioSubtitles subtitle={task.audio_subtitle} />
        )}
      {(task?.status === "completed" ||
        task?.billing_outcome?.delivery_state === "ready") &&
        (task.capability?.startsWith("text.") ||
          task.capability?.startsWith("document.")) &&
        task.outputs
          ?.filter(
            (o) => (!outputID || o.id === outputID) && usableTextOutput(o),
          )
          .map((o) => (
            <div key={o.id} className="space-y-2">
              {o.output_policy === "unreviewed_text_v1" && (
                <p className="text-sm text-muted-foreground">
                  此文本未经内容审核，请确认后采用。
                </p>
              )}
              <pre className="max-h-96 overflow-auto rounded-lg border p-4 text-sm break-words whitespace-pre-wrap">
                {o.text}
              </pre>
              {o.text_truncated && (
                <p className="text-sm">
                  仅显示最多 64 KiB 预览。请下载完整文本，预览不能直接采用。
                </p>
              )}
              <Button
                variant="outline"
                onClick={() =>
                  void getOperationText(
                    { id, project_id: projectID },
                    { responseType: "text" },
                  )
                    .then((text) =>
                      saveAs(
                        new Blob([text], { type: "text/plain;charset=utf-8" }),
                        "generated-text.txt",
                      ),
                    )
                    .catch((e: unknown) => setError(flowError(e)))
                }
              >
                下载完整文本
              </Button>
              {onAdoptText && !o.text_truncated && (
                <Button
                  disabled={adopting}
                  onClick={() => void adoptText(o.id!)}
                >
                  {adopting ? "正在保存结果…" : "采用结果到画布"}
                </Button>
              )}
            </div>
          ))}
      {outputs.length > 0 && task && (
        <div
          className={
            outputs.length === 1 || presentation === "asset"
              ? "grid min-w-0 gap-4"
              : "generation-results"
          }
        >
          {outputs.map((o) => (
            <div key={o.id} data-generation-output>
              {o.kind === "image" || o.kind === "video" ? (
                <ResultFrame kind={o.kind} ratio={ratio}>
                  <ResultMediaPreview
                    key={o.media_asset_id}
                    kind={o.kind}
                    projectID={projectID}
                    assetID={o.media_asset_id!}
                  />
                </ResultFrame>
              ) : (
                <div
                  className={
                    presentation === "asset"
                      ? "relative flex h-[min(55dvh,34rem)] min-h-64 w-full items-center justify-center overflow-hidden rounded-lg bg-muted"
                      : "generation-result-preview"
                  }
                >
                  {o.kind === "document" ? (
                    <div className="grid justify-items-center gap-3 p-6 text-center text-muted-foreground">
                      <FileText className="size-10" />
                      <p>
                        {task.status === "completed"
                          ? "正式文档仅提供原件，下载原件以查看。"
                          : "文档结果尚未完成，暂不可下载。"}
                      </p>
                    </div>
                  ) : (
                    <ProjectMediaPreview
                      projectID={projectID}
                      id={o.media_asset_id!}
                      kind={o.kind}
                      large
                      fit={presentation === "asset" ? "contain" : undefined}
                    />
                  )}
                </div>
              )}
              {resultActions ? (
                <ResultMediaActions
                  projectID={projectID}
                  assetID={o.media_asset_id!}
                  kind={o.kind}
                  completed={task.status === "completed"}
                />
              ) : null}
              {onAdopt && task.status === "completed" && (
                <Button
                  disabled={adopting}
                  onClick={() => void adopt(o.media_asset_id!, o.kind!)}
                >
                  {adopting ? "正在保存结果…" : adoptLabel}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
  if (presentation === "inline") {
    const phase = task
      ? (
          {
            confirmed: "已确认，等待执行",
            submitting: "正在提交",
            submitted: "模型正在生成",
            succeeded: "正在处理模型结果",
            ingesting: "正在保存到项目素材库",
            unknown: "正在核对原任务结果",
            reconciling: "正在核对原任务结果",
            completed: "已保存到项目素材库",
          } as Record<string, string>
        )[task.status ?? ""]
      : "正在读取原任务";
    const notice =
      error ||
      (task &&
      ["unknown", "manual", "failed", "cancelled"].includes(task.status)
        ? generationStatusLabel(task)
        : "");
    const recoverable = task?.billing_outcome?.delivery_state === "recoverable";
    return (
      <section
        aria-label="生成结果"
        className="min-w-0 space-y-2"
        aria-live="polite"
      >
        {taskName && phase && !notice && (
          <div
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            {task?.status !== "completed" && <Spinner aria-hidden />}
            <span>
              {taskName} · {phase}
            </span>
          </div>
        )}
        {notice || recoverable ? (
          taskName ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
              <span>{notice || "结果可取回"}</span>
              {recoverable || error || task?.status === "unknown" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    if (recoverable) void recover();
                    else setRetry((n) => n + 1);
                  }}
                >
                  {recoverable ? "取回结果" : "重新查询"}
                </Button>
              ) : null}
            </div>
          ) : (
            <FeedbackToast
              message={notice || "结果可重新取回"}
              action={
                recoverable
                  ? { label: "取回结果", onClick: () => void recover() }
                  : error || task?.status === "unknown"
                    ? {
                        label: "重新查询",
                        onClick: () => setRetry((n) => n + 1),
                      }
                    : undefined
              }
            />
          )
        ) : null}
        {!notice &&
        !recoverable &&
        !outputs.length &&
        (!task || activeTask(task.status))
          ? (pendingVisual ?? (
              <div className="aspect-video max-h-52 overflow-hidden rounded-lg">
                <GenerationPlaceholder />
              </div>
            ))
          : preview}
      </section>
    );
  }
  const parameters = task && (
    <dl className="grid min-w-0 gap-2 text-sm">
      <div>
        <dt className="text-muted-foreground">模型与模式</dt>
        <dd className="break-words">
          {[task.model_name || task.model_key, task.capability, task.mode]
            .filter(Boolean)
            .join(" · ") || "未提供"}
        </dd>
      </div>
      {task.inputs?.some((input) => input.role === "prompt" && input.text) && (
        <div>
          <dt className="text-muted-foreground">提示词</dt>
          <dd className="max-h-48 overflow-auto break-words whitespace-pre-wrap">
            {task.inputs
              .filter((input) => input.role === "prompt" && input.text)
              .map((input) => input.text)
              .join("\n")}
          </dd>
        </div>
      )}
      {task.params && Object.keys(task.params).length > 0 && (
        <div>
          <dt className="text-muted-foreground">生成参数</dt>
          <dd>
            <pre className="max-h-48 overflow-auto break-words whitespace-pre-wrap">
              {JSON.stringify(task.params, null, 2)}
            </pre>
          </dd>
        </div>
      )}
    </dl>
  );
  return (
    <section
      className={
        presentation === "asset" && resultActions
          ? "grid min-w-0 gap-2"
          : presentation === "asset"
            ? "grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"
            : "task-detail"
      }
      aria-live="polite"
    >
      {presentation === "asset" && (
        <div className="min-w-0" aria-label="选定结果预览">
          {preview}
          {task &&
            !error &&
            !task.outputs?.some(
              (output) =>
                (!outputID || output.id === outputID) &&
                ((output.moderation_status === "passed" &&
                  output.media_asset_id) ||
                  usableTextOutput(output)),
            ) &&
            (pendingVisual ?? (
              <ContentState
                title={
                  activeTask(task.status)
                    ? "结果生成中"
                    : missingDocumentBody
                      ? "此结果没有可导出的正文"
                      : outputID
                        ? "所选结果已不可用"
                        : "暂无可预览结果"
                }
                description={
                  activeTask(task.status)
                    ? "生成完成后将在这里显示结果。"
                    : missingDocumentBody
                      ? "该记录未提供文档正文，无法导出PDF或Markdown。你仍可查看生成参数。"
                      : "请刷新生成记录，或稍后重试。"
                }
              />
            ))}
          {error ? (
            <ContentState
              state="error"
              title={
                assetDenied ? "此生成记录已不可访问" : "暂时无法读取生成记录"
              }
              description={error}
              actions={
                <Button
                  onClick={() => {
                    setError("");
                    setRetry((n) => n + 1);
                  }}
                >
                  重试读取详情
                </Button>
              }
            />
          ) : (
            !task && <ContentState state="loading" title="正在读取结果" />
          )}
        </div>
      )}
      <div
        className={
          presentation === "asset"
            ? "grid min-w-0 content-start gap-4"
            : "contents"
        }
      >
        <div className="flex items-center gap-3">
          <h3>
            {task
              ? generationStatusLabel(task)
              : presentation === "asset" && error
                ? "生成记录"
                : "读取任务…"}
          </h3>
          {task && activeTask(task.status) && (
            <Spinner aria-label="任务进行中" />
          )}
          <Button
            variant="ghost"
            className="ml-auto"
            aria-label="刷新任务"
            onClick={() => setRetry((n) => n + 1)}
          >
            <RotateCw />
          </Button>
        </div>
        {error && presentation !== "asset" && <FeedbackToast message={error} />}
        {task &&
          (resultActions ? (
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm">
                  任务详情
                  <ChevronDown data-icon="inline-end" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>{parameters}</CollapsibleContent>
            </Collapsible>
          ) : (
            parameters
          ))}
        {task?.editor_draft && (
          <Collapsible className="rounded border p-3 text-sm">
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="group/collapsible h-auto w-full justify-between whitespace-normal"
              >
                <span>当时使用的完整输入</span>
                <ChevronDown
                  data-icon="inline-end"
                  className="transition-transform group-data-[state=open]/collapsible:rotate-180"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent
              forceMount
              className="pt-3 data-[state=closed]:hidden"
            >
              <p>
                模式：{task.editor_draft.mode} · 编译：
                {task.editor_compiler_version}
              </p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
                {task.inputs
                  ?.filter((i) => i.text)
                  .map((i) => i.text)
                  .join("\n")}
              </pre>
              <ul>
                {task.editor_reference_mapping?.map((m) => (
                  <li key={m.reference_id}>
                    {m.label} · {m.role} · 媒体位置{" "}
                    {m.media_seq_nos?.join("、") || "仅描述"}
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        )}
        {task?.billing_outcome?.reconciliation_required && (
          <p role="status" className="text-sm text-muted-foreground">
            费用仍在核对，请保留原任务，避免重复提交。
          </p>
        )}
        {task?.billing_outcome?.delivery_state === "recoverable" && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => void recover()}
          >
            {pending ? "正在请求核查…" : "继续取回原任务"}
          </Button>
        )}
        {task && (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="group/collapsible"
              >
                费用记录
                <ChevronDown
                  data-icon="inline-end"
                  className="transition-transform group-data-[state=open]/collapsible:rotate-180"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="flex flex-col gap-3 pt-3">
                <BillingOutcomeView
                  outcome={task.billing_outcome}
                  credits={task.quote_detail?.version === "gateway.v1"}
                />
                {task.quote_detail && (
                  <QuoteCostDetail
                    amount={task.quote_micros}
                    detail={task.quote_detail}
                  />
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}
        {task?.failure_code && (
          <p>
            {billingFailureMessage(task.failure_code)}
            <small className="block text-muted-foreground">
              错误编号：{task.failure_code}
            </small>
          </p>
        )}
        {(task?.status === "completed" ||
          task?.billing_outcome?.delivery_state === "ready") &&
          !task.outputs?.some(
            (o) =>
              (o.moderation_status === "passed" && o.media_asset_id) ||
              usableTextOutput(o),
          ) && (
            <p>
              任务已结束，当前没有通过审核的可用结果。费用与交付状态仍需分别核对。
            </p>
          )}
        {task && ["unknown", "reconciling", "manual"].includes(task.status) && (
          <p>结果正在核对，请保留此任务，避免重复提交。</p>
        )}
        {task?.billing_outcome?.reason === "credits_insufficient" && (
          <p>积分不足，到账后将自动扣费并交付。</p>
        )}
        {task?.status === "cancelled" && (
          <p>已记录取消。是否收费以账务事实为准，请先核对原任务。</p>
        )}
        {presentation === "default" && (pendingVisual ?? preview)}
        {task && activeTask(task.status) && task.status !== "cancelling" && (
          <Button variant="outline" onClick={() => setConfirmCancel(true)}>
            取消任务
          </Button>
        )}
        {task &&
          ["failed", "cancelled", "expired", "completed"].includes(
            task.status,
          ) &&
          task.billing_outcome?.regenerate !== "blocked" &&
          task.billing_outcome?.regenerate != null &&
          onReuse && (
            <Button variant="outline" onClick={() => onReuse(task)}>
              复用参数重新报价
            </Button>
          )}
        {confirmCancel && (
          <div className="quote-card">
            <h4>取消这个任务？</h4>
            <p>已开始的任务可能仍会完成，取消与费用结果以任务状态为准。</p>
            <div className="flex gap-3">
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => setConfirmCancel(false)}
              >
                继续等待
              </Button>
              <Button disabled={pending} onClick={() => void cancel()}>
                {pending ? "正在请求…" : "确认取消"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
