"use client";

import { useEffect, useRef, useState } from "react";
import { History } from "lucide-react";
import { listProjectOperations } from "@/api/operations";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ContentState } from "@/components/layout/content-state";
import type { Project } from "@/components/projects/project";
import { ProjectPicker } from "@/components/projects/project-picker";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AppButton as Button } from "@/components/shared-ui/button";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";
import { generationStatusLabel, requireTask, type Task } from "./contracts";
import type { GenerationSeed } from "./generation-input";
import { RichGeneration } from "./rich-generation";
import { TaskDetail } from "./task-detail";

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
