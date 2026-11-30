"use client";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import {
  BillingOutcomeView,
  billingFailureMessage,
} from "@/components/billing/billing-outcome";
import { QuoteCostDetail } from "./quote-cost-detail";
import { AudioSubtitles } from "./audio-subtitles";
import { ResultFrame, ResultMediaPreview } from "./result-media-preview";
import { AppSkeleton as Skeleton } from "@/components/shared-ui/skeleton";
import { ResultMediaActions } from "./result-media-actions";
import { ContentState } from "@/components/layout/content-state";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { RichGeneration, type CanvasComposerOwner } from "./rich-generation";
import type { PromptDraft } from "./prompt-document";
import { useEffect, useRef, useState } from "react";
import { History, RotateCw, ChevronDown, FileText } from "lucide-react";
import { GenerationPlaceholder } from "./generation-placeholder";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import { AppButton as Button } from "@/components/shared-ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ProjectPicker } from "@/components/projects/project-picker";
import { type Project } from "@/components/projects/project";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { readErrorMessage } from "@/lib/read-error";
import { saveAs } from "file-saver";
import { RequestError } from "@/lib/request";
import {
  getOperation,
  getOperationText,
  cancelOperation,
  recoverOperation,
  listProjectOperations,
} from "@/api/operations";
import {
  activeTask,
  flowError,
  requireTask,
  usableTextOutput,
  generationStatusLabel,
  type Task,
} from "./contracts";
export type GenerationSeed = {
  creationType?: "image" | "video" | "audio" | "music" | "avatar" | "motion";
  composer?: PromptDraft;
  draftID?: string;
  canvasOwner?: CanvasComposerOwner;
  prompt: string;
  capability: "image" | "video" | "audio" | "text";
  source?: API.CanvasSource;
  project?: Project;
  reuse?: Task;
  draft?: {
    aspect_ratio: string;
    candidate_count: number;
    negative_prompt: string;
  };
  pickSubject?: boolean;
  subject?: import("@/components/subjects/contracts").Subject;
  reference?: { assetID: string; kind: "image" | "video" | "audio" };
};
export function GenerationDialog({
  seed,
  onClose,
  onAdopt,
}: {
  seed: GenerationSeed;
  onClose: () => void;
  onAdopt?: (assetID: string, kind: string) => Promise<void> | void;
}) {
  const [project, setProject] = useState<Project | null>(seed.project ?? null);
  const [locked, setLocked] = useState(false);
  const closeGuard = useRef<(() => Promise<boolean>) | null>(null);
  const [closing, setClosing] = useState(false),
    [closeFailed, setCloseFailed] = useState(false);
  async function closeSaved() {
    setClosing(true);
    try {
      if (!closeGuard.current || (await closeGuard.current())) onClose();
      else setCloseFailed(true);
    } finally {
      setClosing(false);
    }
  }
  useEffect(() => {
    if (!locked) return;
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [locked]);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !locked && !closing) void closeSaved();
      }}
    >
      <DialogContent
        showCloseButton={!locked && !closing}
        className="generation-dialog sm:max-w-4xl"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogTitle>
          {seed.capability === "video"
            ? "视频生成"
            : seed.capability === "audio"
              ? "音频生成"
              : seed.capability === "text"
                ? "文本创作"
                : "图片生成"}
        </DialogTitle>
        <DialogDescription>
          {seed.capability === "audio"
            ? "输入朗读文本并选择模型与音色，确认报价后开始生成。任务保留在所选项目中。"
            : "选择模型与参考素材，确认报价后开始生成。任务保留在所选项目中。"}
        </DialogDescription>
        {closeFailed && (
          <Alert>
            <AlertTitle>保存尚未确认</AlertTitle>
            <AlertDescription>
              离开后可从本地恢复，未确认的生成结果需稍后核对。
            </AlertDescription>
            <div className="col-span-full flex flex-wrap justify-end gap-2">
              <Button disabled={closing} onClick={() => void closeSaved()}>
                重试保存并关闭
              </Button>
              <Button variant="outline" onClick={() => setCloseFailed(false)}>
                继续编辑
              </Button>
              <Button variant="ghost" onClick={onClose}>
                保留恢复分支并离开
              </Button>
            </div>
          </Alert>
        )}
        {!seed.project && (
          <ProjectPicker
            value={project}
            onChange={setProject}
            disabled={locked}
          />
        )}
        {project ? (
          <GenerationForm
            key={project.id}
            project={project}
            seed={seed}
            onAdopt={onAdopt}
            locked={locked}
            onLock={setLocked}
            onCloseGuard={(guard) => {
              closeGuard.current = guard;
            }}
          />
        ) : (
          <ContentState className="min-h-40" title="选择项目，继续创作" />
        )}
      </DialogContent>
    </Dialog>
  );
}
function GenerationForm({
  project,
  seed,
  onAdopt,
  onLock,
  locked,
  onCloseGuard,
}: {
  project: Project;
  seed: GenerationSeed;
  onAdopt?: (id: string, kind: string) => Promise<void> | void;
  locked: boolean;
  onCloseGuard: (guard: (() => Promise<boolean>) | null) => void;
  onLock: (v: boolean) => void;
}) {
  const [reuse, setReuse] = useState<Task | undefined>(seed.reuse);
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const [reuseError, setReuseError] = useState("");
  return (
    <>
      <RichGeneration
        key={reuse?.id ?? seed.draftID ?? "new"}
        projectID={project.id}
        seed={{ ...seed, reuse }}
        draftID={seed.draftID}
        canvas={seed.canvasOwner}
        onAdopt={onAdopt}
        onLock={onLock}
        onCloseGuard={(next) => {
          guard.current = next;
          onCloseGuard(next);
        }}
      />
      {reuseError && <FeedbackToast message={reuseError} />}
      <TaskHistory
        projectID={project.id}
        capability={reuse?.capability ?? seed.capability + ".generate"}
        onAdopt={onAdopt}
        onReuse={(task) => {
          void (async () => {
            if (guard.current && !(await guard.current())) {
              setReuseError(
                "当前草稿尚未确认保存，请先恢复保存或处理未决提交，再复用历史任务。",
              );
              return;
            }
            setReuseError("");
            setReuse(task);
          })();
        }}
        locked={locked}
      />
    </>
  );
}
function TaskHistory({
  projectID,
  capability,
  onAdopt,
  onReuse,
  locked,
}: {
  projectID: string;
  capability: string;
  onAdopt?: (id: string, kind: string) => Promise<void> | void;
  onReuse: (t: Task) => void;
  locked: boolean;
}) {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState<API.TaskSummary[]>([]),
    [cursor, setCursor] = useState<string | undefined>(),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [selected, setSelected] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  async function load(next?: string, size = pageSize) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const r = await listProjectOperations({
        pid: projectID,
        capability,
        limit: size,
        cursor: next,
      });
      if (!Array.isArray(r.items)) throw new RequestError("invalid_receipt");
      r.items.forEach((i) => requireTask(i, projectID));
      setItems((v) => (next ? [...v, ...r.items!] : r.items!));
      setCursor(r.next_cursor ?? undefined);
      setOpen(true);
    } catch (e) {
      setError(readErrorMessage(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="task-history">
      <Button variant="ghost" onClick={() => void load()} disabled={pending}>
        <History />
        {pending ? "正在读取…" : "查看生成历史"}
      </Button>
      {pending ? (
        <ContentState
          className="min-h-40"
          state="loading"
          title="正在读取生成历史"
        />
      ) : error ? (
        <ContentState
          className="min-h-40"
          state="error"
          title="生成历史暂时无法读取"
          description={error}
          actions={<Button onClick={() => void load()}>重试</Button>}
        />
      ) : null}
      {open && !pending && !error && (
        <>
          <div className="task-list">
            {items.map((t) => (
              <Button
                variant="ghost"
                className="h-auto p-0"
                key={t.id}
                onClick={() => setSelected(t.id!)}
              >
                <span>
                  {t.model_name} · {generationStatusLabel(t)}
                </span>
                <small>
                  {new Date(t.create_time!).toLocaleString("zh-CN")}
                </small>
              </Button>
            ))}
          </div>
          {items.length === 0 && (
            <ContentState
              className="min-h-40"
              title="暂无生成任务"
              description="提交后的任务会保留在这里。"
            />
          )}
          <PageSizeSelect
            value={pageSize}
            label="生成任务每页数量"
            onChange={(size) => {
              setPageSize(size);
              void load(undefined, size);
            }}
            disabled={pending}
          />
          {cursor && (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => void load(cursor)}
            >
              更多任务
            </Button>
          )}
        </>
      )}
      {selected && (
        <TaskDetail
          key={selected}
          id={selected}
          projectID={projectID}
          onAdopt={onAdopt}
          onReuse={
            locked
              ? undefined
              : (t) => {
                  onReuse(t);
                  setSelected(null);
                }
          }
        />
      )}
    </section>
  );
}
type TaskDetailProps = {
  adoptLabel?: string;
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
  const ratio =
    task?.params?.aspect_ratio ?? task?.editor_draft?.params?.aspect_ratio;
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
              {onAdopt && (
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
    const notice =
      error ||
      (task &&
      ["unknown", "manual", "failed", "cancelled"].includes(task.status)
        ? generationStatusLabel(task)
        : "");
    const recoverable = task?.billing_outcome?.delivery_state === "recoverable";
    return (
      <section aria-label="生成结果" className="min-w-0" aria-live="polite">
        {notice || recoverable ? (
          <FeedbackToast
            message={notice || "结果可重新取回"}
            action={
              recoverable
                ? { label: "取回结果", onClick: () => void recover() }
                : error || task?.status === "unknown"
                  ? { label: "重新查询", onClick: () => setRetry((n) => n + 1) }
                  : undefined
            }
          />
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
                <BillingOutcomeView outcome={task.billing_outcome} />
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
