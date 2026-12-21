"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import { File, ImageIcon, Music, Video, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { previewLibraryMediaAsset } from "@/api/media";
import {
  requireLibraryThumbnail,
  requirePreview,
  type LibraryItem,
} from "./library";
import { useMediaSource } from "./use-media-source";
import { NearViewport } from "./near-viewport";

export function AssetPreview({
  item,
  projectID,
  readOnly,
  large = false,
}: {
  item: LibraryItem;
  projectID?: string;
  readOnly?: boolean;
  large?: boolean;
}) {
  const preview = (
    <LibraryMediaPreview
      key={JSON.stringify([
        projectID,
        item.id,
        item.revision,
        item.kind,
        readOnly === true,
      ])}
      item={item}
      projectID={projectID}
      readOnly={readOnly}
      large={large}
    />
  );
  if (large) return preview;
  return (
    <NearViewport inline className="relative grid size-full place-items-center">
      {preview}
    </NearViewport>
  );
}

function LibraryMediaPreview({
  item,
  projectID,
  readOnly,
  large,
}: {
  item: LibraryItem;
  projectID?: string;
  readOnly?: boolean;
  large: boolean;
}) {
  const kind = item.kind;
  const visual = kind === "image" || kind === "video";
  const readable = visual || (large && kind === "audio");
  const [url, setURL] = useState("");
  const bindSource = useMediaSource<HTMLMediaElement>(url);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!readable) return;
    const controller = new AbortController();
    previewLibraryMediaAsset(
      {
        item_id: item.id,
        scope: projectID ? "project" : "personal",
        project_id: projectID,
      },
      { signal: controller.signal },
    )
      .then((v) =>
        !large && visual
          ? requireLibraryThumbnail(v, item.id, kind).url
          : requirePreview(v, item.id),
      )
      .then((u) => {
        if (!controller.signal.aborted) setURL(u);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [item.id, kind, large, readable, retry, visual, projectID]);
  const Icon =
    item.kind === "image"
      ? ImageIcon
      : item.kind === "video"
        ? Video
        : item.kind === "audio"
          ? Music
          : File;
  if (!readable)
    return (
      <span className="asset-placeholder">
        <Icon size={36} strokeWidth={1.2} />
        {large && <span>{readOnly ? "预览暂不可用" : "下载原件以查看"}</span>}
      </span>
    );
  if (failed)
    return (
      <span className="asset-placeholder">
        <Icon />
        <span className={large ? undefined : "sr-only"}>预览暂不可用</span>
        {large && (
          <Button
            variant="ghost"
            onClick={() => {
              setFailed(false);
              setURL("");
              setRetry((n) => n + 1);
            }}
          >
            <RotateCw />
            重试预览
          </Button>
        )}
      </span>
    );
  if (url && (kind === "image" || (!large && kind === "video")))
    return (
      <Image
        src={url}
        alt={large ? item.title : ""}
        fill
        unoptimized
        sizes="(max-width:700px) 50vw,25vw"
        className={large ? "object-contain" : "object-cover"}
        onError={() => setFailed(true)}
      />
    );
  if (url && large && item.kind === "video")
    return (
      <video
        ref={bindSource}
        controls
        controlsList={readOnly ? "nodownload" : undefined}
        playsInline
        className="h-full w-full"
        onError={() => setFailed(true)}
      />
    );
  if (url && large && item.kind === "audio")
    return (
      <audio
        ref={bindSource}
        controls
        controlsList={readOnly ? "nodownload" : undefined}
        className="w-full"
        onError={() => setFailed(true)}
      />
    );
  return (
    <span className="asset-placeholder">
      <Icon size={36} strokeWidth={1.2} />
      <span className={large ? undefined : "sr-only"}>加载预览…</span>
    </span>
  );
}
