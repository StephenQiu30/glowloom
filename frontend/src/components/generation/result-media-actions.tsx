"use client";

import { Ellipsis } from "lucide-react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { useSpace } from "@/components/spaces/space-context";
import { ResultMediaPreview } from "./result-media-preview";
import { useState, type ReactNode } from "react";
import { downloadDocumentAsset, downloadMediaOriginal } from "@/api/media";
import { DownloadButton } from "@/components/media/download-button";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTitle,
  DialogTrigger,
  DialogContent,
} from "@/components/ui/dialog";

/** Reuses project-authorized media endpoints; never downloads the preview URL. */
export function ResultMediaActions({
  projectID,
  assetID,
  revision,
  kind,
  completed,
  leadingAction,
  trailingAction,
  compact = false,
  overflow = false,
  hasPreview = false,
}: {
  projectID: string;
  assetID: string;
  revision?: number;
  kind?: string;
  completed: boolean;
  leadingAction?: ReactNode;
  trailingAction?: ReactNode;
  compact?: boolean;
  overflow?: boolean;
  hasPreview?: boolean;
}) {
  const canDownload = useSpace().selected?.writable !== false;
  const [open, setOpen] = useState(false);
  const previewable = ["image", "video", "audio"].includes(kind ?? "");
  const extras =
    (previewable && !hasPreview) ||
    (canDownload && completed && (previewable || kind === "document")) ||
    !!trailingAction;
  const actions = (
    <>
      {previewable && !hasPreview ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              variant={compact ? "ghost" : "outline"}
              size={compact ? "sm" : "default"}
              onClick={(event) => {
                event.currentTarget
                  .closest("[data-generation-output]")
                  ?.querySelector("video")
                  ?.pause();
              }}
            >
              预览结果
            </Button>
          </DialogTrigger>
          <DialogContent
            aria-describedby={undefined}
            className="sm:max-w-[calc(100vw-3rem)] lg:max-w-6xl max-md:[&_[data-slot=dialog-close]]:size-11"
          >
            <DialogTitle>结果预览</DialogTitle>

            <div className="relative flex h-[65dvh] min-h-40 min-w-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
              {kind === "image" || kind === "video" ? (
                <ResultMediaPreview
                  key={assetID}
                  kind={kind}
                  assetID={assetID}
                  revision={revision}
                  projectID={projectID}
                />
              ) : (
                <ProjectMediaPreview
                  projectID={projectID}
                  id={assetID}
                  revision={revision}
                  kind={kind}
                  large
                  fit="contain"
                />
              )}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {canDownload && completed && (previewable || kind === "document") ? (
        <DownloadButton
          variant={compact ? "ghost" : "outline"}
          size={compact ? "sm" : "default"}
          filename={`生成结果-${assetID}`}
          load={() =>
            (kind === "document"
              ? downloadDocumentAsset
              : downloadMediaOriginal)(
              { pid: projectID, asset_id: assetID },
              { responseType: "blob" },
            )
          }
        >
          下载原件
        </DownloadButton>
      ) : null}
      {trailingAction}
    </>
  );
  return (
    <div
      className={
        overflow
          ? "mt-3 flex flex-wrap items-center gap-1"
          : "mt-2 flex flex-wrap items-center gap-1 max-md:[&_button]:min-h-11"
      }
    >
      {leadingAction}
      {overflow
        ? extras && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="更多作品操作"
                  title="更多作品操作"
                >
                  <Ellipsis aria-hidden />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                className="grid w-36 gap-1 p-1 [&_button]:justify-start max-md:[&_button]:min-h-11 pointer-coarse:[&_button]:min-h-11"
                align="start"
              >
                {actions}
              </PopoverContent>
            </Popover>
          )
        : actions}
    </div>
  );
}
