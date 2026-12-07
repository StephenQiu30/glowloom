"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { listMediaAssets } from "@/api/media";
import type { Project } from "@/components/projects/project";
import { RequestError } from "@/lib/request";

const RichGeneration = dynamic(() =>
  import("@/components/generation/rich-generation").then(
    (m) => m.RichGeneration,
  ),
);

export function ShotGeneration({
  project,
  prompt,
  title,
  disabled,
  onAdopt,
}: {
  project: Project;
  prompt: string;
  title: string;
  disabled: boolean;
  onAdopt: (id: string, revision: number) => void;
}) {
  const [kind, setKind] = useState<"image" | "video">();
  const [busy, setBusy] = useState(false);
  const guard = useRef<(() => Promise<boolean>) | null>(null);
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
        onClick={() => setKind("image")}
      >
        生成分镜图
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => setKind("video")}
      >
        生成镜头视频
      </Button>
      <Dialog
        open={!!kind}
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {title} · {kind === "video" ? "生成镜头视频" : "生成分镜图"}
            </DialogTitle>
            <DialogDescription>
              可编辑分镜内容。确认报价后生成，结果保存到项目素材库。
            </DialogDescription>
          </DialogHeader>
          {kind && (
            <RichGeneration
              key={kind}
              projectID={project.id}
              presentation="home"
              reviewQuote
              seed={{ project, capability: kind, creationType: kind, prompt }}
              onLock={setBusy}
              onCloseGuard={(fn) => {
                guard.current = fn;
              }}
              adoptLabel={
                kind === "video" ? "采用为当前镜头" : "保留到项目素材库"
              }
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
                      onAdopt(id, asset.revision);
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
