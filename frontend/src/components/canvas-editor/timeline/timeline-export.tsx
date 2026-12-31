"use client";
import { Typeset } from "@/components/ui/typeset";
import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import { defaultTimelineResolution } from "./timeline-aspect-ratio.ts";
import { ExportHistory, exportHistoryPageSize } from "./export-history";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useCallback, useEffect, useRef, useState, useId } from "react";
import {
  createMediaExport,
  getMediaExport,
  listMediaExports,
  cancelMediaExport,
  retryMediaExport,
  previewMediaExport,
  downloadMediaExport,
  downloadMediaExportSubtitles,
} from "@/api/mediaExports";
import { RequestError } from "@/lib/request";
import {
  skipJianyingReminder,
  setSkipJianyingReminder,
} from "./timeline-view-preferences.ts";
import { readErrorMessage } from "@/lib/read-error";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { createPortal } from "react-dom";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { Label } from "@/components/ui/label";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  SelectGroup,
  Select,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Download, ChevronDown, X } from "lucide-react";
import { TaskStatusIcon } from "@/components/feedback/task-status-icon";
import type { TimelineEdits } from "./timeline-edits";

import {
  artifactKind,
  exportStatusLabel,
  requireTimelineExport,
  requireTimelinePreview,
  timelineJianyingLaunchURL,
  verifyTimelineDownload,
  verifyArtifactDownload,
} from "./export-contract.ts";
export {
  requireTimelineExport,
  requireTimelinePreview,
  timelineJianyingLaunchURL,
  verifyTimelineDownload,
  verifyArtifactDownload,
} from "./export-contract.ts";
type ExportKind = NonNullable<API.MediatoolCreateInput["output_kind"]>;
const active = (status?: API.MediatoolStatus) =>
  ["queued", "running", "cancel_requested"].includes(status ?? "");
const deliveryLabels = {
  working: "正在交付",
  canvas: "已添加到画布",
  native: "已请求打开剪映专业版",
  local: "已开始下载",
  failed: "交付失败",
};
function exportErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof RequestError) {
    if (cause.status === 409) return "时间线或导出状态已更新，请重试。";
    if ([400, 422].includes(cause.status))
      return "导出设置或素材不可用，请检查后重试。";
    if (
      [401, 403, 404, 429].includes(cause.status) ||
      cause.status >= 500 ||
      [
        "dependency_unavailable",
        "network_error",
        "network_unavailable",
      ].includes(cause.code)
    )
      return readErrorMessage(cause);
    return fallback;
  }
  // Local validation and delivery failures already contain actionable Chinese copy.
  return cause instanceof Error && /\p{Script=Han}/u.test(cause.message)
    ? cause.message
    : fallback;
}

function requestJianyingLaunch(url: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.hidden = true;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
}
export type TimelineExportDelivery = {
  jobID: string;
  assetID: string;
  fileName: string;
};
const resolutionOptions = [
  [480, "480P"],
  [720, "720P"],
  [1080, "1080P"],
  [1440, "2K"],
  [2160, "4K"],
] as const satisfies readonly [
  NonNullable<API.ExportSettings["resolution"]>,
  string,
][];

type ExportProps = {
  prepare: TimelineEdits["prepare"];
  nodeID: string;
  canvasID: string;
  projectID: string;
  disabled: boolean;
  hasVisual: boolean;
  hasCaptions?: boolean;
  resolutionControl?: readonly [number, (value: number) => void];
  aspectRatio: string;
  nodeTitle?: string;
  localDeliveryOnly?: boolean;
  compact?: boolean;
  suspended?: boolean;
  onAddToCanvas?: (result: TimelineExportDelivery) => Promise<void>;
};
export function TimelineExport(props: ExportProps) {
  if (useCanvasPreviewOnly()) return null;
  return (
    <TimelineExportSession
      key={`${props.projectID}/${props.canvasID}/${props.nodeID}`}
      {...props}
    />
  );
}
function TimelineExportSession({
  prepare,
  nodeID,
  canvasID,
  projectID,
  disabled,
  hasVisual,
  hasCaptions,
  resolutionControl,
  nodeTitle = "时间线",
  localDeliveryOnly = false,
  compact = false,
  suspended = false,
  onAddToCanvas,
}: ExportProps) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [nativeConfirm, setNativeConfirm] = useState(false);
  const [skipReminder, setSkipReminder] = useState(false);
  const [nativeHelp, setNativeHelp] = useState(false);
  const nativeLaunch = useRef<{
    key: string;
    url: string;
    expiresAt: number;
  } | null>(null);
  const [fileName, setFileName] = useState(nodeTitle);
  const [destination, setDestination] = useState<"canvas" | "local">(
    localDeliveryOnly ? "local" : "canvas",
  );
  const localResolution = useState(defaultTimelineResolution);
  const [resolution, setResolution] = resolutionControl ?? localResolution;
  const manuallySetResolution = useRef(false);
  const [job, setJob] = useState<API.ExportJobResponse | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloadingCaptions, setDownloadingCaptions] = useState(false);
  const [delivery, setDelivery] = useState<
    "idle" | keyof typeof deliveryLabels
  >("idle");
  const alive = useRef(true),
    inFlight = useRef(false),
    autoDeliver = useRef(false),
    jobRef = useRef<API.ExportJobResponse | null>(null);
  const intent = useRef<{
    key: string;
    input: API.MediatoolCreateInput;
  } | null>(null);
  const lastControl = useRef<{ fingerprint: string; key: string } | null>(null);
  const delivered = useRef(new Set<string>());
  const fieldID = useId();
  const [noticeContainer, setNoticeContainer] = useState<HTMLElement | null>(
    null,
  );
  const bindExportAnchor = useCallback((node: HTMLDivElement | null) => {
    if (node)
      setNoticeContainer(
        node.closest<HTMLElement>(
          ".canvas-timeline:not(.timeline-compact) > .timeline-header",
        ) ??
          node.closest<HTMLElement>('[data-slot="dialog-content"]') ??
          document.body,
      );
  }, []);
  const running = active(job?.status);
  const accept = useCallback(
    (value: API.ExportJobResponse, previous?: API.ExportJobResponse) => {
      const accepted = requireTimelineExport(
        value,
        projectID,
        canvasID,
        nodeID,
        previous,
      );
      jobRef.current = accepted;
      setJob(accepted);
      return accepted;
    },
    [projectID, canvasID, nodeID],
  );
  useEffect(() => {
    alive.current = true;
    const abort = new AbortController();
    const observed = jobRef.current;
    if (!suspended)
      void listMediaExports(
        {
          pid: projectID,
          canvas_id: canvasID,
          node_id: nodeID,
          limit: compact ? 1 : exportHistoryPageSize,
        },
        { signal: abort.signal },
      )
        .then((page) => {
          if (
            abort.signal.aborted ||
            jobRef.current !== observed ||
            inFlight.current
          )
            return;
          const history = page.items?.filter(
            (item) =>
              item.source?.canvas_id === canvasID &&
              item.source?.node_id === nodeID,
          );
          const latest = history?.[0];
          if (latest)
            accept(
              latest,
              latest.id === observed?.id ? (observed ?? undefined) : undefined,
            );
          // Captions use the output's short edge. Restoring the preview must
          // neither replay delivery nor overwrite an edit made while loading.
          if (manuallySetResolution.current) return;
          const video = history?.find(
            (item) =>
              item.output_kind === "video" && item.status === "succeeded",
          );
          if (!video) return;
          const saved = requireTimelineExport(
            video,
            projectID,
            canvasID,
            nodeID,
          ).settings?.resolution;
          if (saved && resolutionOptions.some(([value]) => value === saved))
            setResolution(saved);
        })
        .catch((cause) => {
          if (!abort.signal.aborted)
            setError(exportErrorMessage(cause, "无法读取导出状态"));
        });
    return () => {
      alive.current = false;
      abort.abort();
    };
  }, [projectID, canvasID, nodeID, accept, suspended, compact, setResolution]);
  const deliver = useCallback(
    async (
      current: API.ExportJobResponse,
      repeat = false,
      downloadOnly = false,
    ) => {
      if (current.status !== "succeeded" || !current.id) return;
      const receiptKey = `${current.id}/${current.attempt ?? 1}`;
      if (delivered.current.has(receiptKey) && !repeat) return;
      setDelivery("working");
      setError("");
      setNativeHelp(false);
      try {
        const cached = nativeLaunch.current;
        if (
          current.output_kind === "jianying" &&
          !downloadOnly &&
          cached?.key === receiptKey &&
          cached.expiresAt > Date.now() + 5000
        ) {
          requestJianyingLaunch(cached.url);
          setDelivery("native");
          return;
        }
        const name = current.settings?.file_name || nodeTitle;
        const location = artifactKind(current.output_kind)
          ? "local"
          : current.settings?.destination || "local";
        if (location === "canvas") {
          if (!onAddToCanvas || !current.asset_id)
            throw new Error("无法添加到画布，请重试");
          await onAddToCanvas({
            jobID: current.id,
            assetID: current.asset_id,
            fileName: name,
          });
        } else {
          const params = { job_id: current.id, project_id: projectID };
          const blob = await downloadMediaExport(params, {
            responseType: "blob",
          });
          if (!alive.current) return;
          if (artifactKind(current.output_kind)) {
            const receipt = requireTimelinePreview(
              await previewMediaExport(params),
              current,
            );
            await verifyArtifactDownload(blob, receipt.artifact!);
            if (current.output_kind === "jianying" && !downloadOnly) {
              const url = timelineJianyingLaunchURL(receipt, current);
              if (!alive.current) return;
              nativeLaunch.current = {
                key: receiptKey,
                url,
                expiresAt: Date.parse(receipt.expires_at!),
              };
              requestJianyingLaunch(url);
              delivered.current.add(receiptKey);
              setDelivery("native");
              return;
            }
          } else await verifyTimelineDownload(blob, current.sha256!);
          if (!alive.current) return;
          const saver = await import("file-saver");
          const saveAs = saver.saveAs ?? saver.default;
          saveAs(
            blob,
            `${name}.${artifactKind(current.output_kind) ? "zip" : current.output_kind === "audio" ? "m4a" : "mp4"}`,
          );
        }
        if (alive.current) {
          delivered.current.add(receiptKey);
          setDelivery(location);
        }
      } catch (cause) {
        if (alive.current) {
          setError(exportErrorMessage(cause, "导出交付失败，请重试"));
          setDelivery("failed");
        }
      }
    },
    [nodeTitle, onAddToCanvas, projectID],
  );
  const deliverRef = useRef(deliver);
  useEffect(() => {
    deliverRef.current = deliver;
  }, [deliver]);
  useEffect(() => {
    if (!running || !job?.id) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const poll = async () => {
      try {
        const previous = jobRef.current;
        const value = await getMediaExport(
          { job_id: job.id!, project_id: projectID },
          { signal: abort.signal },
        );
        if (abort.signal.aborted) return;
        const current = accept(value, previous ?? undefined);
        failures = 0;
        setError("");
        if (current.status === "succeeded" && autoDeliver.current) {
          autoDeliver.current = false;
          await deliverRef.current(current);
        }
        if (!active(current.status)) return;
      } catch (cause) {
        if (abort.signal.aborted) return;
        failures++;
        setError(exportErrorMessage(cause, "无法更新导出状态，正在重试"));
      }
      if (!abort.signal.aborted)
        timer = setTimeout(
          () => void poll(),
          Math.min(1500 * 2 ** failures, 10000),
        );
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [running, job?.id, projectID, accept]);
  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      if (alive.current) setError(exportErrorMessage(cause, "导出操作未完成"));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function start(kind: ExportKind = "video") {
    if (kind !== "video") {
      setEditing(false);
      setOpen(false);
    }
    await perform(async () => {
      if (
        disabled ||
        (kind === "video" && !hasVisual) ||
        active(jobRef.current?.status)
      )
        throw new Error("当前时间线不可导出");
      if (intent.current && intent.current.input.output_kind !== kind)
        throw new Error("上次导出结果尚未确认，请重试原导出");
      if (!intent.current) {
        const name = fileName.trim();
        if (
          !name ||
          name.length > 120 ||
          new TextEncoder().encode(name).byteLength > 251 ||
          /[\\/:*?"<>|\x00-\x1f]/.test(name)
        )
          throw new Error("请输入有效的文件名");
        intent.current = {
          key: crypto.randomUUID(),
          input: {
            ...(await prepare(nodeID)),
            output_kind: kind,
            settings: {
              file_name: name,
              destination: artifactKind(kind) ? "local" : destination,
              resolution: resolution as API.ExportSettings["resolution"],
            },
          },
        };
      }
      if (!alive.current) return;
      const value = await createMediaExport(
        { pid: projectID },
        intent.current.input,
        { headers: { "Idempotency-Key": intent.current.key } },
      ).catch((cause: unknown) => {
        // A rejected command has no receipt; retry the latest saved source.
        // Unknown transport outcomes keep their original identity for replay.
        if (
          cause instanceof RequestError &&
          [400, 403, 404, 409, 422].includes(cause.status)
        )
          intent.current = null;
        throw cause;
      });
      if (!alive.current) return;
      const current = requireTimelineExport(value, projectID, canvasID, nodeID);
      if (
        current.source?.revision !== intent.current.input.revision ||
        current.output_kind !== kind
      )
        throw new Error("导出任务与冻结版本不匹配");
      accept(current);
      intent.current = null;
      setEditing(false);
      setOpen(false);
      setDelivery("idle");
      autoDeliver.current = true;
      if (current.status === "succeeded") {
        autoDeliver.current = false;
        await deliver(current);
      }
    });
  }
  async function restore(previous: API.ExportJobResponse) {
    await perform(async () => {
      if (!previous.id || active(jobRef.current?.status)) return;
      const value = await getMediaExport({
        job_id: previous.id,
        project_id: projectID,
      });
      if (!alive.current) return;
      const observed = jobRef.current;
      const latest =
        observed?.id === previous.id && observed.revision! > previous.revision!
          ? observed
          : previous;
      accept(value, latest);
      autoDeliver.current = false;
      nativeLaunch.current = null;
      setNativeHelp(false);
      setDelivery("idle");
      setOpen(false);
      setEditing(false);
    });
  }
  async function control(action: "cancel" | "retry" | "refresh") {
    await perform(async () => {
      const previous = jobRef.current;
      if (!previous?.id || (action !== "refresh" && disabled)) return;
      const params = { job_id: previous.id, project_id: projectID };
      let refreshed: API.ExportJobResponse | undefined;
      if (action !== "refresh") {
        const command = async (job: API.ExportJobResponse) => {
          const fingerprint = [action, job.id, job.revision].join("/");
          if (lastControl.current?.fingerprint !== fingerprint)
            lastControl.current = { fingerprint, key: crypto.randomUUID() };
          await (action === "cancel" ? cancelMediaExport : retryMediaExport)(
            { job_id: previous.id! },
            { project_id: projectID, revision: job.revision },
            { headers: { "Idempotency-Key": lastControl.current.key } },
          );
        };
        try {
          await command(previous);
        } catch (cause) {
          const conflict =
            cause instanceof RequestError && cause.status === 409;
          if (action === "cancel" && !conflict) throw cause;
          if (
            cause instanceof RequestError &&
            cause.status > 0 &&
            cause.status < 500 &&
            !conflict &&
            cause.status !== 408
          )
            throw cause;
          // Reconcile a lost retry acknowledgement against the original job.
          // Repeat cancellation only after a definite conflict on the same attempt.
          const value = await getMediaExport(params);
          if (!alive.current) return;
          refreshed = accept(value, previous);
          if (
            action === "cancel" &&
            conflict &&
            previous.attempt === refreshed.attempt &&
            ["queued", "running"].includes(refreshed.status!)
          ) {
            await command(refreshed);
            refreshed = undefined;
          } else if (refreshed.revision === previous.revision) throw cause;
        }
      }
      const value = refreshed ?? (await getMediaExport(params));
      if (!alive.current) return;
      const current = accept(value, previous);
      if (action === "retry" && !refreshed) {
        setDelivery("idle");
        autoDeliver.current = true;
      }
      if (current.status === "succeeded" && autoDeliver.current) {
        autoDeliver.current = false;
        await deliver(current);
      }
    });
  }
  const status =
    job?.status === "succeeded" && delivery !== "idle"
      ? deliveryLabels[delivery]
      : busy && !running
        ? "正在准备"
        : job
          ? exportStatusLabel(job)
          : "";
  const notice = !suspended && !editing && (job || error || busy);
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <div
            ref={bindExportAnchor}
            className={
              compact
                ? "inline-flex items-center"
                : "inline-flex items-center rounded-lg bg-white/[0.06]"
            }
          >
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size={compact ? "icon-sm" : "sm"}
                    className={hasVisual ? undefined : "opacity-50"}
                    aria-label="导出"
                    title="导出"
                    aria-disabled={!hasVisual || undefined}
                    disabled={
                      disabled || busy || running || delivery === "working"
                    }
                    onClick={() => {
                      if (!hasVisual) return;
                      setFileName(nodeTitle);
                      setEditing(true);
                      setError("");
                      setOpen(!open);
                    }}
                    aria-expanded={open}
                    aria-haspopup="dialog"
                  >
                    <Download />
                    {!compact && (
                      <span className="@max-sm/stage:sr-only">导出</span>
                    )}
                  </Button>
                </TooltipTrigger>
                {!hasVisual && (
                  <TooltipContent>当前时间线暂不支持此操作</TooltipContent>
                )}
              </Tooltip>
            </TooltipProvider>
            {!compact && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="更多导出方式"
                    disabled={
                      disabled || busy || running || delivery === "working"
                    }
                  >
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={() => void start("xmeml")}>
                      导出为 XML
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => void start("media_bundle")}
                    >
                      批量导出时间线素材
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={() => {
                        setOpen(false);
                        setEditing(false);
                        if (skipJianyingReminder()) void start("jianying");
                        else setNativeConfirm(true);
                      }}
                    >
                      导出到剪映
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void start("xmeml")}>
                      导出到 DaVinci Resolve
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void start("xmeml")}>
                      导出到 Premiere
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void start("fcpxml")}>
                      导出到 Final Cut Pro
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {!compact && (job || error) && (
              <ExportHistory
                projectID={projectID}
                canvasID={canvasID}
                nodeID={nodeID}
                disabled={busy || running || delivery === "working"}
                onSelect={(item) => void restore(item)}
              />
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="end"
          sideOffset={8}
          data-canvas-shortcuts-ignore
          aria-labelledby={`${fieldID}-title`}
          className="w-80 max-w-[calc(100vw-2rem)]"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <PopoverHeader>
            <PopoverTitle id={`${fieldID}-title`}>导出设置</PopoverTitle>
          </PopoverHeader>
          <FieldGroup className="gap-3">
            <Field>
              <FieldLabel htmlFor={`${fieldID}-name`}>文件名</FieldLabel>
              <Input
                id={`${fieldID}-name`}
                value={fileName}
                maxLength={120}
                onChange={(event) => setFileName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldID}-destination`}>
                导出位置
              </FieldLabel>
              <Select
                value={destination}
                onValueChange={(value) =>
                  setDestination(value as "canvas" | "local")
                }
              >
                <SelectTrigger id={`${fieldID}-destination`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {!localDeliveryOnly && (
                      <SelectItem value="canvas">添加到画布</SelectItem>
                    )}
                    <SelectItem value="local">下载到本地</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${fieldID}-resolution`}>分辨率</FieldLabel>
              <Select
                value={String(resolution)}
                onValueChange={(value) => {
                  manuallySetResolution.current = true;
                  setResolution(Number(value));
                }}
              >
                <SelectTrigger id={`${fieldID}-resolution`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {resolutionOptions.map(([value, label]) => (
                      <SelectItem key={value} value={String(value)}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          {error && <FeedbackToast message={error} />}
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              className="min-w-20"
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button
              className="min-w-20"
              disabled={busy || running || !hasVisual || !fileName.trim()}
              onClick={() => void start("video")}
            >
              确认
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <Dialog open={nativeConfirm} onOpenChange={setNativeConfirm}>
        <DialogContent
          className="gap-6 sm:max-w-[480px]"
          data-canvas-shortcuts-ignore
        >
          <DialogHeader>
            <DialogTitle>打开剪映专业版</DialogTitle>
            <DialogDescription>
              请确认剪映专业版已升级至最新版本
            </DialogDescription>
          </DialogHeader>
          <Label className="flex items-center gap-2 text-muted-foreground">
            <Checkbox
              checked={skipReminder}
              onCheckedChange={(value) => setSkipReminder(value === true)}
            />
            不再提醒
          </Label>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setNativeConfirm(false)}>
              取消
            </Button>
            <Button
              onClick={() => {
                setSkipJianyingReminder(skipReminder);
                setNativeConfirm(false);
                void start("jianying");
              }}
            >
              打开剪映专业版
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {notice &&
        noticeContainer &&
        createPortal(
          <section
            aria-label="时间线导出通知"
            data-canvas-shortcuts-ignore
            className={
              noticeContainer.matches(".timeline-header")
                ? "timeline-export-status flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground"
                : "fixed right-4 bottom-4 z-50 flex max-w-[calc(100vw-32px)] flex-wrap items-center gap-3 rounded-xl bg-secondary px-4 py-2.5 text-xs text-secondary-foreground shadow-lg"
            }
            onPointerDown={(event) => event.stopPropagation()}
          >
            {(running || busy || delivery === "working") && (
              <TaskStatusIcon
                waiting={job?.status === "queued"}
                className="size-3"
              />
            )}
            <Typeset as="span" role="status">
              {status}
            </Typeset>
            {error && <FeedbackToast message={error} />}
            {running && !disabled && (
              <Button
                variant="ghost"
                size="sm"
                aria-label="取消导出"
                disabled={busy || job?.status === "cancel_requested"}
                onClick={() => void control("cancel")}
              >
                取消
              </Button>
            )}
            {!disabled &&
              ["failed", "cancelled"].includes(job?.status ?? "") && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void control("retry")}
                >
                  重试导出
                </Button>
              )}
            {job?.status === "succeeded" &&
              job.settings?.destination === "canvas" &&
              !onAddToCanvas && (
                <Typeset as="span">打开时间线后可添加到画布</Typeset>
              )}
            {job?.status === "succeeded" &&
              delivery !== "working" &&
              (job.settings?.destination !== "canvas" || onAddToCanvas) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (job) void deliver(job, true);
                  }}
                >
                  {job.output_kind === "jianying"
                    ? delivery === "native"
                      ? "再次打开剪映"
                      : "打开剪映专业版"
                    : delivery === "failed"
                      ? "重试交付"
                      : job.settings?.destination === "canvas"
                        ? "添加到画布"
                        : "下载到本地"}
                </Button>
              )}
            {hasCaptions &&
              job?.status === "succeeded" &&
              job.output_kind === "video" &&
              job.id && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={downloadingCaptions}
                  onClick={async () => {
                    setDownloadingCaptions(true);
                    setError("");
                    try {
                      const data = await downloadMediaExportSubtitles({
                        job_id: job.id!,
                        project_id: projectID,
                      });
                      const saver = await import("file-saver");
                      if (alive.current)
                        (saver.saveAs ?? saver.default)(
                          data,
                          `${job.settings?.file_name || nodeTitle}.srt`,
                        );
                    } catch (cause) {
                      if (alive.current)
                        setError(exportErrorMessage(cause, "字幕下载未完成"));
                    } finally {
                      if (alive.current) setDownloadingCaptions(false);
                    }
                  }}
                >
                  {downloadingCaptions ? "正在下载字幕…" : "下载字幕"}
                </Button>
              )}
            {job?.output_kind === "jianying" &&
              job.status === "succeeded" &&
              (delivery === "native" || delivery === "failed") && (
                <>
                  {!nativeHelp && delivery !== "failed" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setNativeHelp(true)}
                    >
                      无法打开？
                    </Button>
                  )}
                  {(nativeHelp || delivery === "failed") && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void deliver(job, true, true)}
                    >
                      下载工程包
                    </Button>
                  )}
                </>
              )}
            {!disabled && job?.status === "review_required" && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditing(true);
                  setOpen(true);
                }}
              >
                重新导出
              </Button>
            )}
            {error && running && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void control("refresh")}
              >
                刷新状态
              </Button>
            )}
            {!running && !busy && delivery !== "working" && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="关闭导出通知"
                onClick={() => setEditing(true)}
              >
                <X />
              </Button>
            )}
          </section>,
          noticeContainer,
        )}
    </>
  );
}
