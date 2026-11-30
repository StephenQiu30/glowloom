"use client";
import Image from "next/image";
import { useEffect, useState } from "react";
import { FileText, ImageIcon, RotateCw } from "lucide-react";
import { getMediaPreview, downloadDocumentAsset } from "@/api/media";
import { DownloadButton } from "./download-button";
import { RequestError } from "@/lib/request";
import { developmentMediaURL } from "@/lib/development-transport";
import { Button } from "@/components/ui/button";
import { AppSkeleton as Skeleton } from "@/components/shared-ui/skeleton";
import dynamic from "next/dynamic";
type PreviewProps = {
  projectID: string;
  id: string;
  kind?: string;
  large?: boolean;
  fit?: "contain" | "cover";
  interactive?: boolean;
  playOnOpen?: boolean;
  compact?: boolean;
};
export function ProjectMediaPreview(props: PreviewProps) {
  return (
    <MediaPreview
      key={props.projectID + ":" + props.id + ":" + props.kind}
      {...props}
    />
  );
}
function MediaPreview({
  projectID,
  id,
  kind = "image",
  large = false,
  fit = large ? "contain" : "cover",
  interactive = large,
  compact = false,
  playOnOpen = false,
}: PreviewProps) {
  const [url, setURL] = useState(""),
    [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0),
    [decoded, setDecoded] = useState(false);
  useEffect(() => {
    if (kind === "document") return;
    const c = new AbortController();
    getMediaPreview({ pid: projectID, asset_id: id }, { signal: c.signal })
      .then((r) => {
        if (
          r.asset?.id !== id ||
          r.asset?.project_id !== projectID ||
          !r.url ||
          (!/^https?:\/\//.test(r.url) && !developmentMediaURL(r.url)) ||
          !Number.isFinite(Date.parse(r.expires_at ?? "")) ||
          Date.parse(r.expires_at ?? "") <= Date.now()
        )
          throw new RequestError("invalid_receipt");
        if (!c.signal.aborted) {
          setURL(r.url);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true);
      });
    return () => c.abort();
  }, [projectID, id, kind, retry]);
  if (kind === "document")
    return (
      <div className="flex size-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <FileText className="size-5" />
        <span>小说文档</span>
        {large && (
          <DownloadButton
            load={() => downloadDocumentAsset({ pid: projectID, asset_id: id })}
            filename="参考文档"
          >
            下载原件
          </DownloadButton>
        )}
      </div>
    );
  if (failed)
    return (
      <span
        className="media-unavailable flex h-full items-center justify-center gap-2 text-xs text-muted-foreground"
        title="预览暂时不可用"
      >
        <ImageIcon className="size-4 shrink-0" />
        <span className={compact ? "sr-only" : undefined}>预览暂时不可用</span>
        {large && (
          <Button
            variant="ghost"
            onClick={() => {
              setURL("");
              setDecoded(false);
              setFailed(false);
              setRetry((n) => n + 1);
            }}
          >
            <RotateCw />
            重试
          </Button>
        )}
      </span>
    );
  if (!url)
    return (
      <Skeleton className="size-full" role="status">
        <span className="sr-only">正在读取预览…</span>
      </Skeleton>
    );
  if (kind === "video")
    return (
      <video
        src={url}
        aria-label="视频素材"
        controls={interactive}
        autoPlay={playOnOpen}
        playsInline
        preload={playOnOpen ? "none" : "metadata"}
        className={
          compact && fit === "cover"
            ? "size-full object-cover"
            : "size-full object-contain"
        }
        onPointerDown={(event) => {
          if (interactive) event.stopPropagation();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onError={() => setFailed(true)}
      />
    );
  if (kind === "audio")
    return (
      <audio
        src={url}
        aria-label="音频素材"
        controls
        preload="metadata"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onError={() => setFailed(true)}
      />
    );
  return (
    <>
      {!decoded && <Skeleton className="absolute inset-0" aria-hidden />}
      <Image
        src={url}
        onLoad={() => setDecoded(true)}
        alt="素材预览"
        fill
        sizes={large ? "80vw" : "280px"}
        unoptimized
        className={fit === "contain" ? "object-contain" : "object-cover"}
        onError={() => setFailed(true)}
      />
    </>
  );
}
const AssetDialog = dynamic(() =>
  import("./project-asset-dialog").then((m) => m.ProjectAssetDialog),
);
export function ProjectMediaPicker({
  projectID,
  onSelect,
  onClose,
  kind = "image",
  allowDocuments = false,
}: {
  projectID: string;
  kind?: string;
  allowDocuments?: boolean;
  onSelect: (asset: API.AssetSummary) => void;
  onClose: () => void;
}) {
  return (
    <AssetDialog
      projectID={projectID}
      initialKind={kind}
      reference
      allowDocumentSelection={allowDocuments}
      onClose={onClose}
      onAdd={(assets) => {
        for (const asset of assets) onSelect(asset);
      }}
    />
  );
}
