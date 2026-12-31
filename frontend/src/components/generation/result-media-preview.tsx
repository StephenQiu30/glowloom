"use client";

import { useState, type ReactNode } from "react";
import { Play } from "lucide-react";
import { parseAspectRatio } from "@/components/canvas/runtime/lib/media/media-size";
import { NearViewport } from "@/components/media/near-viewport";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function ResultFrame({
  kind,
  ratio,
  fitImage = false,
  children,
}: {
  kind: string;
  ratio: unknown;
  fitImage?: boolean;
  children: ReactNode;
}) {
  const parsed = typeof ratio === "string" && parseAspectRatio(ratio);
  const value = parsed && parsed.width / parsed.height;
  const [intrinsic, setIntrinsic] = useState<number>();
  const automatic = fitImage && kind === "image" && !value;
  const aspect =
    value && Number.isFinite(value)
      ? value
      : kind === "video"
        ? 16 / 9
        : automatic
          ? (intrinsic ?? 1)
          : 1;
  return (
    <div
      onLoadCapture={
        automatic
          ? ({ target }) => {
              if (
                target instanceof HTMLImageElement &&
                target.naturalWidth &&
                target.naturalHeight
              )
                setIntrinsic(target.naturalWidth / target.naturalHeight);
            }
          : undefined
      }
      className="relative flex w-full items-center justify-center overflow-hidden rounded-xl bg-muted"
      style={{
        aspectRatio: aspect,
        maxWidth: `min(var(--conversation-media-width, 36rem), ${52 * aspect}dvh)`,
      }}
    >
      {children}
    </div>
  );
}

export function ConversationPlayer({
  kind,
  projectID,
  assetID,
  revision,
  ratio,
}: {
  kind: "video" | "audio";
  projectID: string;
  assetID: string;
  revision?: number;
  ratio?: string;
}) {
  const parsed = ratio && parseAspectRatio(ratio);
  const aspect = parsed ? parsed.width / parsed.height : 16 / 9;
  return (
    <div
      className="min-w-0"
      style={
        kind === "video"
          ? ({
              maxWidth: `min(var(--conversation-media-width, 36rem), ${52 * aspect}dvh)`,
              "--preview-aspect": aspect,
            } as React.CSSProperties)
          : undefined
      }
    >
      <NearViewport
        releaseOnExit
        placeholder={
          kind === "video" ? (
            <Skeleton
              aria-hidden
              className="w-full"
              style={{ aspectRatio: aspect }}
            />
          ) : (
            <Skeleton aria-hidden className="h-16 w-full" />
          )
        }
        className={
          kind === "video"
            ? "min-h-32 [&_[data-slot=skeleton]]:aspect-(--preview-aspect) [&_[data-slot=skeleton]]:h-auto"
            : "min-h-16 [&_[data-slot=skeleton]]:h-16"
        }
      >
        <ProjectMediaPreview
          projectID={projectID}
          id={assetID}
          revision={revision}
          kind={kind}
          large
          conversationPlayer
          aspectRatio={ratio}
        />
      </NearViewport>
    </div>
  );
}

export function ResultMediaPreview({
  kind,
  projectID,
  assetID,
  revision,
}: {
  kind: "image" | "video";
  projectID: string;
  assetID: string;
  revision?: number;
}) {
  const [play, setPlay] = useState(false);
  if (kind === "video" && !play) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="icon-lg"
        className="min-h-11 min-w-11"
        aria-label="播放生成视频"
        onClick={() => setPlay(true)}
      >
        <Play />
      </Button>
    );
  }
  const preview = (
    <ProjectMediaPreview
      projectID={projectID}
      id={assetID}
      revision={revision}
      kind={kind}
      large
      playOnOpen={play}
    />
  );
  if (play) return preview;
  return <NearViewport className="relative size-full">{preview}</NearViewport>;
}
