"use client";
import { Typeset } from "@/components/ui/typeset";
import Image from "next/image";
import { useCallback, useMemo, useState } from "react";
import { FileText, ImageIcon, RotateCw, Video } from "lucide-react";
import { downloadDocumentAsset } from "@/api/media";
import { DownloadButton } from "./download-button";
import { useSpace } from "@/components/spaces/space-context";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { hasDevelopmentTransport } from "@/lib/development-transport";
import {
  getRequestContext,
  getScopeGeneration,
  getSessionGeneration,
  type RequestContext,
} from "@/lib/request";
import { useProjectPreview } from "./use-project-preview";
import { NearViewport } from "./near-viewport";
import { Button } from "@/components/ui/button";
import {
  AudioPlayer,
  VideoPlayer,
} from "@/components/ui/assistant-ui/elements/media-player";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import dynamic from "next/dynamic";
type PreviewProps = {
  projectID: string;
  id: string;
  kind?: string;
  revision?: number;
  large?: boolean;
  fit?: "contain" | "cover";
  interactive?: boolean;
  playOnOpen?: boolean;
  conversationPlayer?: boolean;
  aspectRatio?: string;
  compact?: boolean;
  thumbnailKind?: "image" | "video";
};
export function ProjectMediaThumbnail({
  kind,
  ...props
}: Pick<PreviewProps, "projectID" | "id" | "fit" | "revision"> & {
  kind: "image" | "video";
}) {
  return (
    <NearViewport inline className="relative block size-full">
      <ProjectMediaPreview
        {...props}
        kind={kind}
        thumbnailKind={kind}
        compact
      />
    </NearViewport>
  );
}

export function ProjectMediaPreview({
  owner,
  ...props
}: PreviewProps & {
  owner?: { context: RequestContext; signal: AbortSignal };
}) {
  const key = JSON.stringify([
    props.projectID,
    props.id,
    props.kind,
    props.revision,
    props.thumbnailKind,
  ]);
  return owner ? (
    <AuthorizedProjectMedia key={key} {...props} {...owner} />
  ) : (
    <MediaPreview key={key} {...props} />
  );
}
function MediaPreview(props: PreviewProps) {
  const { selected } = useSpace();
  const [initial] = useState(() => ({
    scopeID: selected?.id ?? getRequestContext().scopeID,
    unbound: getRequestContext().scopeID === null,
    nextScopeGeneration: getScopeGeneration() + 1,
    sessionGeneration: getSessionGeneration(),
  }));
  const [scopeID, setScopeID] = useState(initial.scopeID);
  // A view waiting for the first space may bind only on that initial transition.
  const firstScope =
    initial.unbound &&
    getScopeGeneration() === initial.nextScopeGeneration &&
    getSessionGeneration() === initial.sessionGeneration;
  if (
    !scopeID &&
    firstScope &&
    selected?.id &&
    selected.id === getRequestContext().scopeID
  )
    setScopeID(selected.id);
  const { context, current } = useRequestContextOwner(
    undefined,
    firstScope ? (scopeID ?? undefined) : undefined,
  );
  if (!current || (scopeID && context.scopeID !== scopeID)) return null;
  return <AuthorizedProjectMedia context={context} {...props} />;
}
function AuthorizedProjectMedia({
  context,
  signal,
  ...props
}: PreviewProps & { context: RequestContext; signal?: AbortSignal }) {
  const readOnly = useSpace().selected?.writable === false;
  const lifetime = useMemo(
    () => (signal ? AbortSignal.any([context.signal, signal]) : undefined),
    [context, signal],
  );
  if (!context.isCurrent() || signal?.aborted) return null;
  const canRead = context.scopeID !== null || hasDevelopmentTransport();
  if (props.kind === "document")
    return (
      <div className="flex size-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <FileText className="size-5" />
        <Typeset as="span">小说文档</Typeset>
        {props.large && readOnly && <Typeset as="span">预览暂不可用</Typeset>}
        {props.large && canRead && !readOnly && (
          <DownloadButton
            key={context.key}
            load={() =>
              downloadDocumentAsset(
                { pid: props.projectID, asset_id: props.id },
                { signal: lifetime ?? context.signal, responseType: "blob" },
              )
            }
            signal={lifetime ?? context.signal}
            filename="参考文档"
          >
            下载原件
          </DownloadButton>
        )}
      </div>
    );
  return canRead ? (
    <PlayableProjectPreview
      key={JSON.stringify([context.key, readOnly])}
      context={context}
      signal={lifetime}
      readOnly={readOnly}
      {...props}
    />
  ) : (
    <PreviewSkeleton inline={!!props.thumbnailKind} />
  );
}

function PreviewSkeleton({ inline = false }: { inline?: boolean }) {
  if (inline)
    return (
      <Skeleton asChild className="block size-full" aria-hidden>
        <span />
      </Skeleton>
    );
  return (
    <div className="size-full" role="status">
      <Skeleton className="size-full" aria-hidden="true" />
      <span className="sr-only">正在读取预览…</span>
    </div>
  );
}

function PlayableProjectPreview({
  context,
  signal,
  projectID,
  id,
  kind = "image",
  revision,
  large = false,
  fit = large ? "contain" : "cover",
  interactive = large,
  compact = false,
  thumbnailKind,
  playOnOpen = false,
  conversationPlayer = false,
  aspectRatio,
  readOnly,
}: PreviewProps & {
  context: RequestContext;
  signal?: AbortSignal;
  readOnly: boolean;
}) {
  const { url, error, bindSource, playback, fail, retry } = useProjectPreview(
    context,
    true,
    projectID,
    id,
    {
      allowDevelopmentURL: true,
      previewOnly: readOnly,
      thumbnailKind,
      expected: revision === undefined ? undefined : { kind, revision },
      signal,
    },
  );
  // The standalone player forwards its ref to the root. Attach the same
  // short-lived lease used by native previews to its single media element.
  const bindPlayer = useCallback(
    (root: HTMLDivElement | null) => {
      const media = root?.querySelector<HTMLMediaElement>("video, audio");
      if (readOnly) media?.setAttribute("controlsList", "nodownload");
      else media?.removeAttribute("controlsList");
      return bindSource(media ?? null);
    },
    [bindSource, readOnly],
  );
  const [decoded, setDecoded] = useState(false);
  if (error && conversationPlayer)
    return (
      <ErrorState
        retrying={false}
        title="预览暂不可用"
        detail={
          error === "expired"
            ? "预览已过期，重试后续播。"
            : "重试以重新读取素材。"
        }
        onRetry={retry}
      />
    );
  const PlaceholderIcon = kind === "video" ? Video : ImageIcon;
  if (error)
    return (
      <span
        className="media-unavailable flex h-full items-center justify-center gap-2 text-xs text-muted-foreground"
        title="预览暂不可用"
      >
        <PlaceholderIcon
          className={thumbnailKind ? "size-8 shrink-0" : "size-4 shrink-0"}
          aria-hidden
        />
        <span className={compact ? "sr-only" : undefined}>预览暂不可用</span>
        {large && (
          <Button
            variant="ghost"
            onClick={() => {
              setDecoded(false);
              retry();
            }}
          >
            <RotateCw />
            重试
          </Button>
        )}
      </span>
    );
  if (!url) return <PreviewSkeleton inline={!!thumbnailKind} />;
  if (conversationPlayer && !thumbnailKind) {
    const player = {
      ...playback,
      ref: bindPlayer,
      src: url,
      // A validated project preview grant, never a URL from the message.
      mediaOrigins: [url],
      onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
      onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
    };
    if (kind === "audio") return <AudioPlayer {...player} title="音频素材" />;
    if (kind === "video") {
      const ratio =
        aspectRatio === "9:16" ||
        aspectRatio === "1:1" ||
        aspectRatio === "4:3" ||
        aspectRatio === "16:9"
          ? aspectRatio
          : "auto";
      return (
        <VideoPlayer
          {...player}
          title="视频素材"
          ratio={ratio}
          className={
            ratio === "auto"
              ? "[&_video]:max-h-[52dvh] [&_video]:w-full"
              : undefined
          }
        />
      );
    }
  }
  if (kind === "video" && !thumbnailKind)
    return (
      <video
        {...playback}
        aria-label="视频素材"
        controls={interactive}
        controlsList={readOnly ? "nodownload" : undefined}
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
      />
    );
  if (kind === "audio")
    return (
      <audio
        {...playback}
        aria-label="音频素材"
        controls
        controlsList={readOnly ? "nodownload" : undefined}
        preload="metadata"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      />
    );
  return (
    <>
      {!decoded && (
        <Skeleton asChild className="absolute inset-0" aria-hidden>
          <span />
        </Skeleton>
      )}
      <Image
        ref={bindSource}
        src={url}
        onLoad={() => setDecoded(true)}
        alt={thumbnailKind ? "" : "素材预览"}
        fill
        loading={thumbnailKind ? "lazy" : undefined}
        sizes={large ? "80vw" : "280px"}
        unoptimized
        className={fit === "contain" ? "object-contain" : "object-cover"}
        onError={fail}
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
  onCloseAutoFocus,
  kind = "image",
  restrictKind = false,
  allowedKinds,
  allowDocuments = false,
}: {
  projectID: string;
  kind?: string;
  restrictKind?: boolean;
  allowedKinds?: readonly string[];
  allowDocuments?: boolean;
  onSelect: (asset: API.AssetSummary) => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <AssetDialog
      projectID={projectID}
      initialKind={kind}
      allowedKinds={restrictKind ? [kind] : allowedKinds}
      reference
      allowDocumentSelection={allowDocuments}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      onAdd={(assets) => {
        for (const asset of assets) onSelect(asset);
      }}
    />
  );
}
