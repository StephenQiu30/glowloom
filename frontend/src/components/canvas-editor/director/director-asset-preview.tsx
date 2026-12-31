"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { subscribeContextChange, type RequestContext } from "@/lib/request";
import { hasDevelopmentTransport } from "@/lib/development-transport";
import { useProjectPreview } from "@/components/media/use-project-preview";
import { Button } from "@/components/ui/button";

export function DirectorAssetPreview({
  thumbnail,
  name,
}: {
  thumbnail: string;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="director-library-preview">
      {failed ? (
        <Typeset as="span">预览暂不可用</Typeset>
      ) : (
        <Image
          src={thumbnail}
          alt={name}
          fill
          sizes="140px"
          unoptimized
          className="object-contain"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

async function renderModelSource(url: string, signal: AbortSignal) {
  const { renderDirectorAssetThumbnail } =
    await import("./director-asset-preview-renderer.ts");
  signal.throwIfAborted();
  return renderDirectorAssetThumbnail(url, signal);
}

type ProjectAssetPreviewProps = {
  projectID: string;
  context: RequestContext;
  asset: API.AssetSummary;
};

export function DirectorProjectAssetPreview(props: ProjectAssetPreviewProps) {
  const element = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!element.current) return;
    if (!globalThis.IntersectionObserver) {
      const frame = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisible(entry.isIntersecting);
      },
      { rootMargin: "100px" },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={element} className="director-library-preview">
      {visible ? (
        <ProjectAssetThumbnail {...props} />
      ) : (
        <Typeset as="span" role="status">
          素材预览
        </Typeset>
      )}
    </div>
  );
}

function ProjectAssetThumbnail({
  projectID,
  context,
  asset,
}: ProjectAssetPreviewProps) {
  const current = useSyncExternalStore(
    subscribeContextChange,
    context.isCurrent,
    () => true,
  );
  const { id, kind, revision } = asset;
  const available =
    current &&
    !!id &&
    (kind === "model" || kind === "image") &&
    revision !== undefined &&
    (context.scopeID !== null || hasDevelopmentTransport());
  const { url, error, retry, bindSource, fail } = useProjectPreview(
    context,
    available,
    projectID,
    id ?? "",
    {
      expected: kind && revision !== undefined ? { kind, revision } : undefined,
      allowDevelopmentURL: true,
      renderSource: kind === "model" ? renderModelSource : undefined,
    },
  );
  if (!current) return null;
  if (error)
    return (
      <Button
        size="sm"
        variant="ghost"
        onClick={(event) => {
          event.stopPropagation();
          retry();
        }}
      >
        重试预览
      </Button>
    );
  if (!url)
    return (
      <Typeset as="span" role="status">
        正在加载预览…
      </Typeset>
    );
  return (
    <Image
      ref={bindSource}
      src={url}
      alt={asset.file_name || "素材预览"}
      fill
      sizes="140px"
      unoptimized
      className="object-contain"
      onError={fail}
    />
  );
}
