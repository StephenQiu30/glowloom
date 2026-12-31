"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import {
  ChevronDown,
  FileText,
  Info,
  PencilLine,
  RefreshCw,
  RotateCw,
} from "lucide-react";
import { saveAs } from "file-saver";
import {
  cancelOperation,
  getOperation,
  getOperationText,
  recoverOperation,
} from "@/api/operations";
import { settlementBlockMessage } from "@/components/billing/credit-block";
import {
  BillingOutcomeView,
  billingFailureMessage,
  generationNotSent,
} from "@/components/billing/billing-outcome";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ContentState } from "@/components/layout/content-state";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { GenerationProgress } from "@/components/motion";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { TaskCard } from "@/components/ui/assistant-ui/elements/task-card";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { RequestError } from "@/lib/request";
import { AudioSubtitles } from "./audio-subtitles";
import {
  activeTask,
  creditAuthorization,
  flowError,
  generationSettled,
  generationStatusLabel,
  interruptedTaskRead,
  requireTask,
  requiresReferenceQuote,
  usableTextOutput,
  type Task,
} from "./contracts";
import {
  GenerationPlaceholder,
  GenerationStatusIcon,
} from "./generation-placeholder";
import {
  generationImageSizeLabel,
  generationImageSizeRatio,
  generationQualityLabel,
} from "./generation-parameters";
import { QuoteCostDetail } from "./quote-cost-detail";
import { usePublishThreadTask } from "./use-canvas-generation-task";
import {
  taskCharge,
  usePublishReceipt,
  referenceableOutput,
  useReferenceAdvice,
} from "./thread-receipts";
import { referenceRoleLabel } from "./reference-source";
import { isProjectID } from "@/components/projects/project";
import { ResultImageGallery } from "./result-image-gallery";
import { useSpace } from "@/components/spaces/space-context";
import { ResultMediaActions } from "./result-media-actions";
import {
  ConversationPlayer,
  ResultFrame,
  ResultMediaPreview,
} from "./result-media-preview";

const expiredQuote = "报价已失效，请驳回后重新获取。";

type TaskDetailProps = {
  adoptLabel?: string;
  taskName?: string;
  projectID: string;
  id: string;
  onAdopt?: (
    id: string,
    kind: string,
    revision?: number,
  ) => Promise<void> | void;
  onReference?: (
    assetID: string,
    kind: "image" | "video",
    revision?: number,
  ) => Promise<void>;
  onAdoptText?: (operationID: string, outputID: string) => Promise<void> | void;
  onReuse?: (task: Task) => void;
  onRegenerate?: (task: Task) => void;
  onHistoryPrompt?: (id: string, prompt: string | null) => void;
  outputID?: string;
  presentation?:
    "default" | "asset" | "inline" | "workspace" | "conversation" | "quote";
  resultActions?: boolean;
  onAvailabilityChange?: (available: boolean) => void;
  expectedQuoteMicros?: number | undefined;
  expectedAuthorizedMicros?: number | undefined;
  expectedMode?: string;
  onSettled?: (operationID: string) => void;
  assetActions?: ReactNode;
  readOnly?: boolean;
};
function imageLimitLabel(code?: string | null) {
  switch (code) {
    case "provider_request_limited":
      return "图片请求受限";
    case "provider_insufficient_quota":
      return "图片服务额度受限";
    case "provider_rate_limited":
      return "图片请求过于频繁";
  }
}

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
  onReference,
  onReuse,
  onRegenerate,
  onHistoryPrompt,
  outputID,
  presentation = "default",
  resultActions = false,
  onAvailabilityChange,
  expectedQuoteMicros,
  expectedAuthorizedMicros,
  expectedMode,
  onSettled,
  assetActions,
  readOnly = false,
}: TaskDetailProps) {
  const historyPreview = presentation === "asset" && assetActions != null;
  const previewOnly = useSpace().selected?.writable === false;
  const inThread =
    presentation === "workspace" || presentation === "conversation";
  const [loadedTask, setTask] = useState<Task | null>(null),
    [failure, setFailure] = useState<{
      scope: string;
      message: string;
      read?: boolean;
      interrupted?: boolean;
    } | null>(null),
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
  // The card owns the single recheck action while its last receipt is pending.
  // Never keep a denied or malformed read on the canvas.
  usePublishThreadTask(
    inThread &&
      (!failure?.read || (failure.interrupted && task?.status === "unknown"))
      ? task
      : null,
  );
  const verifiedTask =
    inThread && !(failure?.scope === scope && failure.read) ? task : null;
  const canReference = !!onReference && !previewOnly && !readOnly;
  usePublishReceipt(verifiedTask, canReference);
  const referenceAdvice = useReferenceAdvice(inThread ? projectID : undefined);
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
  const [referencing, setReferencing] = useState(false);
  async function reference(
    asset: string,
    kind: "image" | "video",
    revision: number,
  ) {
    if (!onReference || referencing || adopting) return;
    setReferencing(true);
    setError("");
    try {
      await onReference(asset, kind, revision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "参考素材暂不可用");
    } finally {
      setReferencing(false);
    }
  }
  const [adopting, setAdopting] = useState(false);
  const [assetDenied, setAssetDenied] = useState(false);
  async function adopt(asset: string, kind: string, revision?: number) {
    if (adopting) return;
    setAdopting(true);
    setError("");
    try {
      if (revision === undefined) await onAdopt?.(asset, kind);
      else await onAdopt?.(asset, kind, revision);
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
    let recheckIfOffline = false;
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
        if (t.id !== id || (onHistoryPrompt && !t.requested_by_me))
          throw new RequestError("invalid_receipt");
        if (presentation === "quote") {
          const remaining = Date.parse(t.quote_expires_at ?? "") - Date.now();
          const expire = () => {
            if (c.signal.aborted) return;
            onAvailabilityChange?.(false);
            setFailure({ scope, message: expiredQuote });
          };
          if (
            t.status !== "quoted" ||
            (expectedMode !== undefined && expectedMode !== t.mode) ||
            (requiresReferenceQuote(t.mode) &&
              !t.inputs?.some(
                (ref) =>
                  isProjectID(ref.media_asset_id) &&
                  (t.mode !== "image2video" || ref.role === "first_frame"),
              )) ||
            !Number.isSafeInteger(expectedQuoteMicros) ||
            t.quote_micros !== expectedQuoteMicros ||
            creditAuthorization(
              t.quote_detail,
              expectedQuoteMicros,
              expectedAuthorizedMicros,
            ) === null ||
            !Number.isFinite(remaining) ||
            remaining <= 0
          ) {
            expire();
            return;
          }
          timer = setTimeout(expire, remaining);
          onAvailabilityChange?.(true);
        }
        setTask(t);
        recheckIfOffline = inThread && t.status === "unknown";
        setFailure({ scope: `${projectID}/${id}`, message: "" });
        if (generationSettled(t) && !t.billing_outcome?.reconciliation_required)
          onSettled?.(id);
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
          if (
            inThread &&
            e instanceof RequestError &&
            [401, 403, 404].includes(e.status)
          )
            setTask(null);
          if (
            onHistoryPrompt &&
            e instanceof RequestError &&
            e.code === "invalid_receipt"
          )
            setTask(null);
          if (presentation === "quote") onAvailabilityChange?.(false);
          if (presentation === "asset") {
            setTask(null);
            onAvailabilityChange?.(false);
            setConfirmCancel(false);
            setAssetDenied(
              e instanceof RequestError && [401, 403, 404].includes(e.status),
            );
          }
          const interrupted = inThread && interruptedTaskRead(e);
          setFailure({
            scope: `${projectID}/${id}`,
            message: interrupted
              ? "暂时无法查询原任务，请勿重复提交"
              : flowError(e),
            read: true,
            interrupted,
          });
          if (interrupted && recheckIfOffline) {
            recheckIfOffline = false;
            timer = setTimeout(() => void read(), 5000);
          }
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
    inThread,
    onSettled,
    onHistoryPrompt,
    onAvailabilityChange,
    expectedQuoteMicros,
    expectedAuthorizedMicros,
    expectedMode,
    scope,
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
  const size = typeof task?.params?.size === "string" ? task.params.size : "";
  const ratio =
    readRatio(task?.params as Record<string, unknown> | undefined) ??
    readRatio(
      task?.editor_draft?.params as Record<string, unknown> | undefined,
    ) ??
    generationImageSizeRatio(size);
  const seconds =
    typeof task?.params?.duration_ms === "number"
      ? task.params.duration_ms / 1000
      : (task?.params?.duration_seconds ?? task?.params?.duration);
  const imageRequest =
    (presentation === "quote" || presentation === "conversation") &&
    task?.capability === "image.generate";
  const quality = task?.params?.quality;
  const qualityLabel =
    imageRequest && typeof quality === "string"
      ? generationQualityLabel(quality)
      : undefined;
  const count = imageRequest ? task.output_count : undefined;
  const summary = [
    task?.model_name,
    count === 1 ? "1 张" : count && count > 1 ? `最多 ${count} 张` : undefined,
    qualityLabel && qualityLabel !== quality
      ? qualityLabel === "中"
        ? "中等画质"
        : `${qualityLabel}画质`
      : undefined,
    typeof seconds === "number" && seconds > 0 ? `${seconds} 秒` : undefined,
    ratio,
    typeof task?.params?.resolution === "string"
      ? task.params.resolution
      : generationImageSizeLabel(size),
  ].filter(Boolean);
  const notSent =
    task?.status === "cancelled" && generationNotSent(task.billing_outcome);
  const taskStatus = notSent
    ? "生成请求未发出，预占已释放"
    : task && generationStatusLabel(task);
  const prompt = task?.inputs
    ?.filter((input) => input.role === "prompt" && input.text)
    .map((input) => input.text)
    .join("\n");
  useEffect(() => {
    if (task || error) onHistoryPrompt?.(id, task ? (prompt ?? "") : null);
  }, [onHistoryPrompt, id, task, error, prompt]);
  const mediaKind = task?.capability?.split(".")[0];
  const visual = mediaKind === "image" || mediaKind === "video";
  const { outputs, numbered, gallery } = useMemo(() => {
    const outputs =
      task?.outputs?.filter(
        (o) =>
          (!outputID || o.id === outputID) &&
          o.media_asset_id &&
          o.moderation_status === "passed",
      ) ?? [];
    const numbered =
      inThread &&
      !outputID &&
      ((task?.output_count ?? 1) > 1 ||
        outputs.length > 1 ||
        (outputs[0]?.sequence ?? 0) > 0) &&
      outputs.every(
        (o) =>
          typeof o.sequence === "number" &&
          Number.isSafeInteger(o.sequence) &&
          o.sequence >= 0,
      ) &&
      new Set(outputs.map((o) => o.sequence)).size === outputs.length;
    // This is the filtered copy. Never reorder the shared API response.
    if (numbered) outputs.sort((a, b) => a.sequence! - b.sequence!);
    const gallery =
      numbered &&
      task?.status === "completed" &&
      outputs.length > 1 &&
      outputs.length === task.outputs?.length &&
      outputs.length === (task.output_count ?? outputs.length) &&
      new Set(outputs.map((o) => o.id)).size === outputs.length &&
      outputs.every((o, index) => o.kind === "image" && o.sequence === index);
    return { outputs, numbered, gallery };
  }, [task, inThread, outputID]);
  if (presentation === "quote") {
    if (error) {
      return (
        <Alert>
          <AlertDescription>
            {error === expiredQuote ? error : "暂时无法读取生成内容"}
          </AlertDescription>
          {error !== expiredQuote && (
            <AlertAction>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setRetry((value) => value + 1)}
              >
                重试
              </Button>
            </AlertAction>
          )}
        </Alert>
      );
    }
    if (!task) {
      return <Skeleton aria-label="正在读取生成内容" className="h-9 w-full" />;
    }
    return (
      <div className="flex min-w-0 flex-col gap-1">
        {task.inputs?.map((input) => {
          const role = input.role;
          if (
            !role ||
            ![
              "reference_image",
              "character_image",
              "first_frame",
              "last_frame",
              "reference_video",
              "reference_audio",
              "driving_video",
              "driving_audio",
            ].includes(role) ||
            !isProjectID(input.media_asset_id)
          )
            return null;
          return (
            <div
              className="flex items-center gap-2 text-xs text-muted-foreground"
              key={input.sequence}
            >
              <div className="relative size-12 shrink-0 overflow-hidden rounded-md">
                <ProjectMediaPreview
                  projectID={projectID}
                  id={input.media_asset_id}
                  revision={input.media_asset_revision}
                  kind={
                    role.endsWith("_video")
                      ? "video"
                      : role.endsWith("_audio")
                        ? "audio"
                        : "image"
                  }
                  compact
                  fit="contain"
                  interactive
                />
              </div>
              <span>{referenceRoleLabel(role)}</span>
            </div>
          );
        })}
        {prompt && (
          <Typeset variant="body" className="wrap-anywhere whitespace-pre-wrap">
            {prompt}
          </Typeset>
        )}
        {summary.length > 0 && (
          <Typeset
            variant="caption"
            className="text-balance wrap-anywhere break-keep"
          >
            {summary.join(" · ")}
          </Typeset>
        )}
      </div>
    );
  }
  const pendingVisual =
    visual && task && activeTask(task.status) && !outputs.length && !error ? (
      <ResultFrame kind={mediaKind} ratio={ratio}>
        {inThread ? (
          <GenerationProgress
            label={generationStatusLabel(task) ?? "正在生成"}
            role="status"
          />
        ) : (
          <GenerationPlaceholder task={task} />
        )}
      </ResultFrame>
    ) : null;
  const editAction =
    inThread &&
    task?.editor_draft &&
    onReuse &&
    ["completed", "failed", "cancelled", "expired"].includes(task.status) &&
    task.billing_outcome?.regenerate !== "blocked" ? (
      <>
        <Button
          variant={presentation === "workspace" ? "secondary" : "ghost"}
          size="sm"
          onClick={() => onReuse(task)}
        >
          <PencilLine data-icon="inline-start" aria-hidden />
          重新编辑
        </Button>
        {onRegenerate &&
          task.requested_by_me &&
          !task.billing_outcome?.reconciliation_required &&
          generationSettled(task) && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onRegenerate(task)}
            >
              <RefreshCw data-icon="inline-start" aria-hidden />
              重新生成
            </Button>
          )}
      </>
    ) : null;
  const actionsBelowMedia = inThread && resultActions && outputs.length === 1;
  const feeAction =
    presentation === "conversation" &&
    task &&
    (task.billing_outcome || task.quote_detail) ? (
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="sm">
            费用明细
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="max-h-(--radix-popover-content-available-height) overflow-y-auto"
        >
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
        </PopoverContent>
      </Popover>
    ) : null;
  const inMenu = presentation === "workspace" && resultActions;
  const referenceButton = (o: API.TaskOutput) => {
    if (
      task?.status !== "completed" ||
      !canReference ||
      (inThread && !verifiedTask) ||
      (o.kind !== "image" && o.kind !== "video")
    )
      return null;
    const item = referenceableOutput(o);
    if (!item)
      return (
        <Typeset as="span" variant="caption">
          暂缺素材版本，无法引用
        </Typeset>
      );
    const hint = referenceAdvice?.(item);
    return (
      <Button
        aria-label="用作参考"
        aria-description={hint}
        size="sm"
        variant={inMenu ? "ghost" : "outline"}
        className="max-md:min-h-11 pointer-coarse:min-h-11"
        disabled={adopting || referencing}
        onClick={() => {
          void reference(item.assetID, item.kind, item.revision);
        }}
      >
        用作参考
        {hint && (
          <Typeset as="span" variant="caption">
            {hint}
          </Typeset>
        )}
      </Button>
    );
  };
  const renderOutput = (o: API.TaskOutput, thumbnail?: ReactNode) =>
    task && (
      <div key={o.id} data-generation-output>
        {numbered &&
          typeof o.sequence === "number" &&
          (o.kind === "image" || o.kind === "video") && (
            <Typeset variant="caption" className="mb-1.5">
              第 {o.sequence + 1} {o.kind === "image" ? "张" : "段"}
            </Typeset>
          )}
        {thumbnail ??
          (historyPreview && (o.kind === "image" || o.kind === "video") ? (
            <div
              className={cn(
                "relative grid h-[min(52dvh,32rem)] min-h-48 place-items-center overflow-hidden rounded-xl",
                outputs.length === 1 && !task.audio_subtitle && "lg:h-full",
              )}
            >
              <ProjectMediaPreview
                projectID={projectID}
                id={o.media_asset_id!}
                revision={o.media_asset_revision}
                kind={o.kind}
                large
                fit="contain"
              />
            </div>
          ) : inThread && (o.kind === "video" || o.kind === "audio") ? (
            <ConversationPlayer
              kind={o.kind}
              projectID={projectID}
              assetID={o.media_asset_id!}
              revision={o.media_asset_revision}
              ratio={ratio}
            />
          ) : o.kind === "image" || o.kind === "video" ? (
            <ResultFrame
              key={`${o.media_asset_id}/${o.media_asset_revision}`}
              kind={o.kind}
              ratio={ratio}
              fitImage={inThread && outputs.length === 1}
            >
              <ResultMediaPreview
                kind={o.kind}
                projectID={projectID}
                assetID={o.media_asset_id!}
                revision={o.media_asset_revision}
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
                  <Typeset>
                    {previewOnly
                      ? "预览暂不可用"
                      : task.status === "completed"
                        ? "正式文档仅提供原件，下载原件以查看。"
                        : "文档结果尚未完成，暂不可下载。"}
                  </Typeset>
                </div>
              ) : (
                <ProjectMediaPreview
                  projectID={projectID}
                  id={o.media_asset_id!}
                  revision={o.media_asset_revision}
                  kind={o.kind}
                  large
                  fit={presentation === "asset" ? "contain" : undefined}
                />
              )}
            </div>
          ))}
        {resultActions ? (
          <ResultMediaActions
            projectID={projectID}
            assetID={o.media_asset_id!}
            revision={o.media_asset_revision}
            kind={o.kind}
            completed={task.status === "completed"}
            compact={inThread}
            hasPreview={
              !!thumbnail ||
              (inThread && (o.kind === "video" || o.kind === "audio"))
            }
            leadingAction={
              <>
                {actionsBelowMedia && editAction}
                {inMenu && referenceButton(o)}
              </>
            }
            overflow={inMenu}
            trailingAction={
              !inMenu && actionsBelowMedia ? feeAction : undefined
            }
          />
        ) : null}
        {task.status === "completed" &&
          (onAdopt || (onReference && !inMenu)) &&
          (o.kind === "image" ||
            o.kind === "video" ||
            (onAdopt && o.kind === "audio")) && (
            <div className="flex flex-wrap items-center gap-2">
              {!inMenu && referenceButton(o)}
              {onAdopt && (
                <Button
                  size="sm"
                  className="max-md:min-h-11 pointer-coarse:min-h-11"
                  disabled={adopting || referencing}
                  onClick={() =>
                    void adopt(
                      o.media_asset_id!,
                      o.kind!,
                      o.media_asset_revision,
                    )
                  }
                >
                  {adopting ? "正在保存结果…" : adoptLabel}
                </Button>
              )}
            </div>
          )}
      </div>
    );
  const outputList = task && (
    <div
      className={cn(
        outputs.length === 1 || presentation === "asset"
          ? "grid min-w-0 gap-4"
          : "generation-results",
        historyPreview &&
          outputs.length === 1 &&
          !task.audio_subtitle &&
          "lg:min-h-full",
      )}
    >
      {outputs.map((o) => renderOutput(o))}
    </div>
  );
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
                <Typeset variant="muted">
                  此文本未经内容审核，请确认后采用。
                </Typeset>
              )}
              <Typeset
                as="pre"
                variant="body"
                className="max-h-96 overflow-auto rounded-lg border p-4 break-words whitespace-pre-wrap"
              >
                {o.text}
              </Typeset>
              {o.text_truncated && (
                <Typeset variant="body">
                  仅显示最多 64 KiB 预览。请下载完整文本，预览不能直接采用。
                </Typeset>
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
              {onAdoptText &&
                !o.text_truncated &&
                (!inThread ||
                  (task.status === "completed" &&
                    o.moderation_status === "passed")) && (
                  <Button
                    disabled={adopting}
                    onClick={() => void adoptText(o.id!)}
                  >
                    {adopting ? "正在保存结果…" : "采用结果到画布"}
                  </Button>
                )}
            </div>
          ))}
      {outputs.length > 0 &&
        task &&
        (gallery ? (
          <ResultImageGallery
            key={task.id}
            projectID={projectID}
            outputs={outputs}
            renderOutput={renderOutput}
            fallback={outputList}
          />
        ) : (
          outputList
        ))}
    </>
  );
  if (inThread) {
    const charge = verifiedTask ? taskCharge(verifiedTask) : undefined;
    const recoverable = task?.billing_outcome?.delivery_state === "recoverable";
    const uncertain =
      task && ["unknown", "reconciling", "manual"].includes(task.status);
    const billingPending =
      task &&
      (presentation === "workspace" ||
        task.billing_outcome?.charge_state === "pending" ||
        task.billing_outcome?.reconciliation_required) &&
      ["completed", "failed", "cancelled", "expired"].includes(task.status) &&
      (!generationSettled(task) ||
        task.billing_outcome?.reconciliation_required);
    const status = task ? taskStatus : "正在读取结果";
    const hasResult =
      outputs.length > 0 ||
      Boolean(task?.audio_subtitle) ||
      task?.outputs?.some(
        (output) =>
          (!outputID || output.id === outputID) && usableTextOutput(output),
      );
    // Keep the original order and its focused query button mounted when a
    // status read is interrupted. Only the explanation changes on recovery.
    const limit =
      (!error || failure?.interrupted) &&
      !recoverable &&
      !hasResult &&
      task?.status === "unknown" &&
      task.capability === "image.generate"
        ? imageLimitLabel(task.failure_code)
        : undefined;
    const agentLimit =
      presentation === "conversation" && task?.origin === "agent_creation"
        ? limit
        : undefined;
    const statusMessage =
      error ||
      (recoverable ? "结果可取回" : undefined) ||
      (limit ? `${limit}。结果和费用待核对，请勿重复提交。` : undefined) ||
      (uncertain ? "结果待核对，请勿重复提交" : undefined) ||
      (billingPending ? "费用仍在核对，请查询原任务。" : undefined) ||
      (task?.failure_code
        ? status || billingFailureMessage(task.failure_code)
        : undefined);

    return (
      <article
        aria-label="生成任务"
        data-workspace-result={presentation === "workspace" || undefined}
        className="flex min-w-0 flex-col gap-3"
      >
        {presentation === "workspace" && task && (
          <div className="text-sm leading-6 wrap-anywhere">
            {prompt && (
              <span
                aria-label="创作提示词"
                className="me-3 whitespace-pre-wrap"
              >
                {prompt}
              </span>
            )}
            <Typeset as="span" className="text-muted-foreground">
              {summary.join(" · ")}
            </Typeset>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="link"
                  size="sm"
                  className="px-2 text-muted-foreground"
                >
                  详细信息
                  <Info aria-hidden data-icon="inline-end" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="max-h-(--radix-popover-content-available-height) space-y-3 overflow-y-auto text-sm"
              >
                <Typeset className="font-medium">生成详情</Typeset>
                {!!summary.length && <Typeset>{summary.join(" · ")}</Typeset>}
                {task.create_time &&
                  Number.isFinite(Date.parse(task.create_time)) && (
                    <Typeset>
                      提交于{" "}
                      {new Date(task.create_time).toLocaleString("zh-CN")}
                    </Typeset>
                  )}
                {task.billing_outcome && (
                  <BillingOutcomeView
                    outcome={task.billing_outcome}
                    credits={task.quote_detail?.version === "gateway.v1"}
                  />
                )}
                {task.quote_detail && (
                  <QuoteCostDetail
                    amount={task.quote_micros}
                    detail={task.quote_detail}
                  />
                )}
              </PopoverContent>
            </Popover>
          </div>
        )}
        {presentation === "conversation" &&
          (summary.length > 0 || taskName) && (
            <Typeset
              variant="caption"
              className="text-balance wrap-anywhere break-keep"
            >
              {[presentation === "conversation" && taskName, ...summary]
                .filter(Boolean)
                .join(" · ")}
            </Typeset>
          )}
        {error && failure?.read && !recoverable && !uncertain ? (
          <ErrorState
            title="无法读取生成结果"
            detail={error}
            retrying={pending}
            onRetry={() => setRetry((value) => value + 1)}
          />
        ) : agentLimit ? (
          <TaskCard
            role="status"
            state="waiting"
            label={agentLimit}
            meta="待核对"
            actions={
              <div className="flex flex-col gap-2">
                <Typeset variant="muted">
                  {error || "结果和费用尚未确认，请勿重复提交。"}
                </Typeset>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {feeAction}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    重新查询
                  </Button>
                </div>
              </div>
            }
          />
        ) : statusMessage ? (
          <Alert variant={error ? "destructive" : "default"}>
            <AlertDescription>{statusMessage}</AlertDescription>
            {(error || recoverable || uncertain || billingPending) && (
              <AlertAction>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    if (recoverable) void recover();
                    else setRetry((value) => value + 1);
                  }}
                >
                  {recoverable ? "取回结果" : "重新查询"}
                </Button>
              </AlertAction>
            )}
          </Alert>
        ) : pendingVisual ? (
          pendingVisual
        ) : !hasResult ? (
          task?.status === "completed" ? (
            <ContentState
              title={
                missingDocumentBody
                  ? "此结果没有可导出的正文"
                  : "暂无可预览结果"
              }
            />
          ) : !task || activeTask(task.status) ? (
            <GenerationProgress
              role="status"
              label={status ?? "正在读取结果"}
            />
          ) : (
            <Typeset role="status">{status}</Typeset>
          )
        ) : null}
        {preview}
        {charge && (
          <Typeset as="span" variant="caption" className="tabular-nums">
            {hasResult &&
              verifiedTask?.status === "completed" &&
              `${status} · `}
            {charge}
          </Typeset>
        )}
        {!agentLimit && !actionsBelowMedia && (editAction || feeAction) && (
          <div className="flex flex-wrap items-center gap-2">
            {editAction}
            {feeAction}
          </div>
        )}
      </article>
    );
  }
  if (presentation === "inline") {
    const phase = task ? taskStatus : "正在读取原任务";
    const notice =
      error ||
      (task &&
      ["unknown", "manual", "failed", "cancelled"].includes(task.status)
        ? taskStatus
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
            {(!task || activeTask(task.status)) && (
              <GenerationStatusIcon task={task} />
            )}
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
              <div className="relative aspect-video max-h-52 overflow-hidden rounded-lg">
                <GenerationPlaceholder task={task} />
              </div>
            ))
          : preview}
      </section>
    );
  }
  const parameters = !historyPreview && (prompt || summary.length > 0) && (
    <div className="flex min-w-0 flex-col gap-1">
      {prompt && (
        <Typeset className="wrap-anywhere whitespace-pre-wrap">
          {prompt}
        </Typeset>
      )}
      {summary.length > 0 && (
        <Typeset variant="caption">{summary.join(" · ")}</Typeset>
      )}
    </div>
  );
  return (
    <section
      className={
        historyPreview
          ? "grid min-h-0 min-w-0 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_minmax(19rem,26%)] lg:overflow-hidden"
          : presentation === "asset" && resultActions
            ? "grid min-w-0 gap-2"
            : presentation === "asset"
              ? "grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"
              : "task-detail"
      }
      aria-live="polite"
    >
      {presentation === "asset" && (
        <div
          className={cn(
            "min-w-0",
            historyPreview &&
              "bg-background px-3 py-3 sm:p-5 lg:min-h-0 lg:overflow-y-auto",
          )}
          aria-label="选定结果预览"
        >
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
          historyPreview
            ? "flex min-h-0 min-w-0 flex-col gap-4 border-t p-4 sm:p-5 lg:overflow-y-auto lg:border-s lg:border-t-0"
            : presentation === "asset"
              ? "grid min-w-0 content-start gap-4"
              : "contents"
        }
      >
        {assetActions}
        {historyPreview && task && (
          <div className="flex min-w-0 flex-col gap-2">
            {prompt && (
              <>
                <Typeset as="h3" variant="label">
                  提示词
                </Typeset>
                <Typeset className="leading-relaxed wrap-break-word whitespace-pre-wrap">
                  {prompt}
                </Typeset>
              </>
            )}
            {!!summary.length && (
              <Typeset
                variant="caption"
                className="leading-relaxed wrap-break-word"
              >
                {summary.join(" · ")}
              </Typeset>
            )}
          </div>
        )}
        {(!historyPreview ||
          (task && (task.status !== "completed" || error))) && (
          <div className="flex items-center gap-3">
            <Typeset as="h3" className="text-base font-medium">
              {task
                ? taskStatus
                : presentation === "asset" && error
                  ? "生成记录"
                  : "读取任务…"}
            </Typeset>
            {task && activeTask(task.status) && (
              <GenerationStatusIcon task={task} label="任务进行中" />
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
        )}
        {error && presentation !== "asset" && <FeedbackToast message={error} />}
        {parameters}
        {task?.billing_outcome?.reconciliation_required && (
          <Typeset variant="muted" role="status">
            费用仍在核对，请保留原任务，避免重复提交。
          </Typeset>
        )}
        {!readOnly &&
          task?.billing_outcome?.delivery_state === "recoverable" && (
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => void recover()}
            >
              {pending ? "正在请求核查…" : "继续取回原任务"}
            </Button>
          )}
        {task &&
          (!historyPreview ||
            (task.requested_by_me !== false &&
              (task.billing_outcome || task.quote_detail))) && (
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
          <Typeset>{billingFailureMessage(task.failure_code)}</Typeset>
        )}
        {(task?.status === "completed" ||
          task?.billing_outcome?.delivery_state === "ready") &&
          !task.outputs?.some(
            (o) =>
              (o.moderation_status === "passed" && o.media_asset_id) ||
              usableTextOutput(o),
          ) && (
            <Typeset>
              任务已结束，当前没有通过审核的可用结果。费用与交付状态仍需分别核对。
            </Typeset>
          )}
        {task && ["unknown", "reconciling", "manual"].includes(task.status) && (
          <Typeset>结果正在核对，请保留此任务，避免重复提交。</Typeset>
        )}
        {settlementBlockMessage(task?.billing_outcome?.reason) && (
          <Typeset>
            {settlementBlockMessage(task?.billing_outcome?.reason)}
          </Typeset>
        )}
        {task?.status === "cancelled" && !notSent && (
          <Typeset>
            已记录取消。是否收费以账务事实为准，请先核对原任务。
          </Typeset>
        )}
        {presentation === "default" && (pendingVisual ?? preview)}
        {!readOnly &&
          task &&
          activeTask(task.status) &&
          task.status !== "cancelling" && (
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
            <Button
              variant="outline"
              className={historyPreview ? "mt-auto self-start" : undefined}
              onClick={() => onReuse(task)}
            >
              {historyPreview && <PencilLine data-icon="inline-start" />}
              {historyPreview ? "重新编辑" : "复用参数重新报价"}
            </Button>
          )}
        {confirmCancel && (
          <div className="quote-card">
            <Typeset as="h4">取消这个任务？</Typeset>
            <Typeset variant="muted" className="my-2.5">
              已开始的任务可能仍会完成，取消与费用结果以任务状态为准。
            </Typeset>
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
