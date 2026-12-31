"use client";
import { Typeset } from "@/components/ui/typeset";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  createMediaTransfer,
  retryMediaTransfer,
  reconcileMediaTransfer,
  getMediaTransfer,
  getMediaLibraryItem,
  listMediaLibrary,
  getMediaPreview,
} from "@/api/media";
import { getProject } from "@/api/projects";
import { Button } from "@/components/ui/button";
import {
  createSubjectVoiceRecovery,
  useSubjectVoiceJob,
} from "@/components/subjects/unified-voice-job";
import { UnifiedSubjectVoiceControls } from "@/components/subjects/unified-voice-controls";
import type { RequestContext } from "@/lib/request";
import {
  projectSubjectMedia,
  type CanvasSubjectMedia,
} from "./subject-node-state.ts";
import { requireVoiceTransfer } from "./subject-voice-transfer.ts";

type Attempt = {
  key: string;
  input: API.TransferInput;
  job?: API.TransferJob;
  control?: { key: string; action: "retry" | "reconcile"; revision: number };
};
export function createSubjectNodeVoiceRecovery() {
  return {
    synthesis: createSubjectVoiceRecovery(),
    transfer: null as Attempt | null,
  };
}
export type SubjectNodeVoiceRecovery = ReturnType<
  typeof createSubjectNodeVoiceRecovery
>;
export function finishSubjectNodeVoiceRecovery(
  recovery: SubjectNodeVoiceRecovery,
  resolvedAssetID?: string,
) {
  const job = recovery.transfer?.job;
  const item = job?.items?.[0];
  if (
    !resolvedAssetID ||
    job?.status !== "succeeded" ||
    item?.target_asset_id !== resolvedAssetID
  )
    return;
  recovery.transfer = null;
  if (
    recovery.synthesis.operation?.job?.result?.library_item_id ===
    item.source_item_id
  ) {
    recovery.synthesis.operation = null;
  }
}

export function SubjectNodeVoice({
  triggerRef,
  actorID,
  context,
  scopeID,
  projectID,
  disabled,
  canAdopt,
  subscribeCanvas,
  recovery,
  appliedVoiceAssetID,
  onReady,
}: {
  triggerRef?: React.Ref<HTMLButtonElement>;
  actorID: string;
  context: RequestContext;
  scopeID: string;
  projectID: string;
  disabled: boolean;
  canAdopt: () => boolean;
  subscribeCanvas: (listener: () => void) => () => void;
  recovery: SubjectNodeVoiceRecovery;
  appliedVoiceAssetID?: string;
  onReady: (name: string, media: CanvasSubjectMedia) => void;
}) {
  const [transfer, setTransfer] = useState(() => recovery.transfer);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const publishVoice = useRef(onReady);
  const flight = useRef<AbortController | null>(null);
  const voice = useSubjectVoiceJob({
    actorID,
    scopeID,
    recovery: recovery.synthesis,
  });
  const ready =
    voice.phase === "ready" && voice.job?.result
      ? { name: voice.job.name, media: voice.job.result }
      : null;
  const attempt =
    ready && transfer?.input.items?.[0]?.id === ready.media.library_item_id
      ? transfer
      : null;
  const job = attempt?.job;
  const applied =
    !!appliedVoiceAssetID &&
    job?.status === "succeeded" &&
    job.items?.[0]?.target_asset_id === appliedVoiceAssetID;
  const pauseVoiceIfBlocked = useEffectEvent(() => {
    if (disabled || !canAdopt()) voice.pause();
  });
  useLayoutEffect(() => {
    publishVoice.current = onReady;
  }, [onReady]);
  useLayoutEffect(() => {
    return () => {
      flight.current?.abort();
      flight.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (disabled) {
      flight.current?.abort();
      pauseVoiceIfBlocked();
    }
  }, [disabled]);
  useLayoutEffect(() => {
    if (voice.active) return subscribeCanvas(() => pauseVoiceIfBlocked());
  }, [subscribeCanvas, voice.active]);
  async function adopt(action?: "retry" | "reconcile") {
    if (
      !ready ||
      disabled ||
      flight.current ||
      !context.isCurrent() ||
      !canAdopt()
    )
      return;
    const controller = new AbortController();
    flight.current = controller;
    const { signal, isCurrent } = context.withSignal(controller.signal);
    const unsubscribe = subscribeCanvas(() => {
      if (!canAdopt()) controller.abort();
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
    const active = () => {
      signal.throwIfAborted();
      if (!canAdopt()) throw new Error("画布已变化或当前不可编辑");
    };
    setBusy(true);
    setError("");
    try {
      const options = { signal };
      const remember = (next: Attempt) => {
        recovery.transfer = next;
        setTransfer(next);
        return next;
      };
      let current = attempt;
      if (!current) {
        const [source, target, detail, project] = await Promise.all([
          listMediaLibrary(
            { scope: "personal", page: 1, page_size: 1 },
            options,
          ),
          listMediaLibrary(
            { scope: "project", project_id: projectID, page: 1, page_size: 1 },
            options,
          ),
          getMediaLibraryItem(
            { scope: "personal", item_id: ready.media.library_item_id! },
            options,
          ),
          getProject({ pid: projectID }, options),
        ]);
        active();
        if (
          source.current_actor_id !== actorID ||
          target.current_actor_id !== actorID ||
          source.scope?.kind !== "personal" ||
          target.scope?.project_id !== projectID ||
          detail.id !== ready.media.library_item_id ||
          detail.asset_id !== ready.media.asset_id ||
          detail.media?.revision !== ready.media.asset_revision ||
          detail.kind !== "audio" ||
          project.id !== projectID ||
          !Number.isSafeInteger(project.revision) ||
          !Number.isSafeInteger(source.revision) ||
          !Number.isSafeInteger(target.revision) ||
          !Number.isSafeInteger(detail.revision)
        )
          throw new Error("生成音频或项目版本已变化，请重新读取");
        current = remember({
          key: crypto.randomUUID(),
          input: {
            source: { kind: "personal" },
            target: { kind: "project", project_id: projectID },
            items: [{ id: detail.id, revision: detail.revision }],
            expected_source_revision: source.revision,
            expected_target_revision: target.revision,
            expected_project_revision: project.revision,
          },
        });
      }
      let value: unknown;
      if (action && current.job && !current.control)
        current = remember({
          ...current,
          control: {
            key: crypto.randomUUID(),
            action,
            revision: current.job.revision!,
          },
        });
      if (current.control && current.job) {
        const command = current.control;
        const run =
          command.action === "retry"
            ? retryMediaTransfer
            : reconcileMediaTransfer;
        value = await run(
          { job_id: current.job.id! },
          { revision: command.revision },
          { ...options, headers: { "Idempotency-Key": command.key } },
        );
      } else
        value = current.job
          ? await getMediaTransfer({ job_id: current.job.id! }, options)
          : await createMediaTransfer(current.input, {
              ...options,
              headers: { "Idempotency-Key": current.key },
            });

      for (;;) {
        active();
        const job = requireVoiceTransfer(
          value,
          actorID,
          projectID,
          ready.media.library_item_id!,
          current.job,
        );
        current = remember({
          ...current,
          job,
          control:
            current.control && job.revision! <= current.control.revision
              ? current.control
              : undefined,
        });
        if (job.status === "succeeded") {
          const preview = await getMediaPreview(
            { pid: projectID, asset_id: job.items![0].target_asset_id! },
            options,
          );
          active();
          if (
            !preview.asset ||
            preview.asset.id !== job.items![0].target_asset_id ||
            preview.asset.kind !== "audio"
          )
            throw new Error("项目音频尚未就绪");
          publishVoice.current(
            ready.name,
            projectSubjectMedia(preview.asset, projectID),
          );
          break;
        }
        if (
          !["queued", "running"].includes(job.status!) ||
          job.needs_reconciliation ||
          job.execution_unconfirmed
        )
          throw new Error("音频转移尚未完成，请恢复读取；不会重新生成音色。");
        await new Promise<void>((resolve, reject) => {
          signal.throwIfAborted();
          const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
          };
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
          }, 1200);
          signal.addEventListener("abort", abort, { once: true });
        });
        active();
        value = await getMediaTransfer({ job_id: job.id! }, options);
      }
    } catch (cause) {
      if (isCurrent() && canAdopt())
        setError(
          cause instanceof Error
            ? cause.message
            : "音频加入项目尚未确认，请恢复原请求",
        );
    } finally {
      if (!signal.aborted) unsubscribe();
      signal.removeEventListener("abort", unsubscribe);
      if (flight.current === controller) {
        flight.current = null;
        if (context.isCurrent()) setBusy(false);
      }
    }
  }
  return (
    <div
      className="grid gap-2"
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Button
        ref={triggerRef}
        variant="outline"
        disabled={disabled || busy || voice.active || (!!ready && !applied)}
        onClick={() => void voice.begin()}
      >
        智能配音
      </Button>
      <UnifiedSubjectVoiceControls owner={voice} disabled={disabled} />
      {ready && !applied && (
        <>
          <Typeset variant="body">
            {ready.name} 已生成。加入当前项目后可保存为此主体音色。
          </Typeset>
          <Button
            variant="outline"
            disabled={disabled || busy}
            onClick={() => void adopt()}
          >
            {busy
              ? "正在保存项目音频…"
              : attempt
                ? "恢复读取原音频转移"
                : "使用生成音色"}
          </Button>
        </>
      )}
      {job &&
        ["failed", "partial_failed", "needs_reconciliation"].includes(
          job.status ?? "",
        ) && (
          <Button
            variant="outline"
            disabled={disabled || busy}
            onClick={() =>
              void adopt(
                job.status === "needs_reconciliation" ? "reconcile" : "retry",
              )
            }
          >
            {job.status === "needs_reconciliation"
              ? "核验音频转移"
              : "重试音频转移"}
          </Button>
        )}
      {(busy || (attempt && !applied)) && (
        <Typeset variant="caption">
          关闭编辑不会取消已提交的配音或音频转移任务。
        </Typeset>
      )}
      {error && <FeedbackToast message={error} />}
    </div>
  );
}
