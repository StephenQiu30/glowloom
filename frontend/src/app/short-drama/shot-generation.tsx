"use client";

import useSWR from "swr";
import { readStyle } from "@/components/styles/style-api";
import { studioStyleText } from "./studio-input";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { listMediaAssets } from "@/api/media";
import type { Project } from "@/components/projects/project";
import { RequestError } from "@/lib/request";

const RichGeneration = dynamic(
  () =>
    import("@/components/generation/rich-generation").then(
      (m) => m.RichGeneration,
    ),
  {
    loading: () => (
      <div
        role="status"
        className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        正在打开生成工具…
      </div>
    ),
  },
);

type ShotMediaKind = "image" | "video";
type ShotGenerationJob = { draftID?: string; operationID?: string };

const shotGenerationMemory = new Map<string, ShotGenerationJob>();

export function ShotGeneration({
  project,
  taskScope,
  prompt,
  title,
  disabled,
  onAdopt,
}: {
  project: Project;
  taskScope: string;
  prompt: string;
  title: string;
  disabled: boolean;
  onAdopt: (id: string, revision: number) => Promise<boolean>;
}) {
  const [kind, setKind] = useState<ShotMediaKind>();
  const style = useSWR(
    project.style_preset_id
      ? [project.id, "shot-style", project.style_preset_id]
      : null,
    () => readStyle(project.style_preset_id!),
  );
  const [job, setJob] = useState<ShotGenerationJob>({});
  const currentJob = useRef<ShotGenerationJob>({});
  const [busy, setBusy] = useState(false);
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  function storageKey(media: ShotMediaKind) {
    return `glowloom:shot-generation:${project.id}:${taskScope}:${media}`;
  }
  function open(media: ShotMediaKind) {
    const record = shotGenerationMemory.get(storageKey(media));
    const saved: ShotGenerationJob = {
      draftID: isProjectID(record?.draftID) ? record.draftID : undefined,
      operationID: isProjectID(record?.operationID)
        ? record.operationID
        : undefined,
    };
    currentJob.current = saved;
    setJob(saved);
    setKind(media);
  }
  function remember(media: ShotMediaKind, next: ShotGenerationJob) {
    currentJob.current = { ...currentJob.current, ...next };
    shotGenerationMemory.set(storageKey(media), currentJob.current);
  }
  async function close() {
    if (!busy && (!guard.current || (await guard.current())))
      setKind(undefined);
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => open("image")}
      >
        生成分镜图
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => open("video")}
      >
        生成镜头视频
      </Button>
      <Dialog
        open={!!kind}
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
        >
          <DialogHeader>
            <DialogTitle>
              {kind === "video" ? "生成镜头视频" : "生成分镜图"}
            </DialogTitle>
            <p className="truncate text-sm text-muted-foreground">{title}</p>
          </DialogHeader>
          {kind && (
            <RichGeneration
              key={kind}
              projectID={project.id}
              presentation="home"
              reviewQuote
              draftID={job.draftID}
              resumeOperationID={job.operationID}
              inlineTaskName={kind === "image" ? "分镜图" : "镜头视频"}
              onDraftReady={(draftID) => remember(kind, { draftID })}
              onOperationReady={(operationID, draftID) =>
                remember(kind, { operationID, draftID })
              }
              seed={{
                project,
                capability: kind,
                creationType: kind,
                prompt: [prompt, studioStyleText(style.data)]
                  .filter(Boolean)
                  .join("\n"),
                draft: {
                  aspect_ratio: project.aspect_ratio,
                  candidate_count: 1,
                  negative_prompt: style.data?.negative_prompt ?? "",
                },
              }}
              onLock={setBusy}
              onCloseGuard={(fn) => {
                guard.current = fn;
              }}
              adoptLabel={kind === "video" ? "采用为当前镜头" : "完成"}
              onAdopt={async (id, resultKind) => {
                if (kind !== resultKind)
                  throw new RequestError("invalid_receipt");
                if (kind === "video") {
                  let cursor: string | undefined;
                  do {
                    const page = await listMediaAssets({
                      pid: project.id,
                      kind,
                      limit: 50,
                      cursor,
                    });
                    const asset = page.items?.find(
                      (a) =>
                        a.id === id &&
                        a.project_id === project.id &&
                        a.kind === kind,
                    );
                    if (asset?.revision) {
                      if (!(await onAdopt(id, asset.revision)))
                        throw new Error("采用结果尚未确认，请返回分镜核对。");
                      setKind(undefined);
                      return;
                    }
                    cursor = page.next_cursor;
                  } while (cursor);
                  throw new RequestError("invalid_receipt");
                }
                setKind(undefined);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
