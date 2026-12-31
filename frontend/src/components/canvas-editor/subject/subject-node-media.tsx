"use client";
import { Typeset } from "@/components/ui/typeset";
import Image from "next/image";
import { useLayoutEffect, type RefObject } from "react";
import {
  SubjectAudio,
  SubjectVideo,
  UnifiedSubjectMedia,
} from "@/components/subjects/unified-media";
import { Button } from "@/components/ui/button";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { useProjectPreview } from "@/components/media/use-project-preview";
import type {
  CanvasSubjectConfig,
  CanvasSubjectMedia,
} from "./subject-node-state.ts";

export function SubjectNodeMedia({
  media,
  config,
  projectID,
  scopeID,
  label,
  interactive = false,
  voicePreview = false,
  assetRef,
  mainPreview = false,
}: {
  media: CanvasSubjectMedia;
  config: CanvasSubjectConfig;
  projectID: string;
  scopeID: string;
  label: string;
  interactive?: boolean;
  voicePreview?: boolean;
  assetRef?: RefObject<API.AssetSummary | undefined>;
  mainPreview?: boolean;
}) {
  if (media.binding_id && config.subject_id && config.version_id)
    return (
      <UnifiedSubjectMedia
        scopeID={scopeID}
        media={{
          ...media,
          bound: {
            subjectID: config.subject_id,
            versionID: config.version_id,
            bindingID: media.binding_id,
          },
        }}
        label={label}
        interactive={interactive}
        voicePreview={voicePreview}
        mainPreview={mainPreview}
      />
    );
  return (
    <ProjectSubjectMedia
      key={JSON.stringify([
        projectID,
        scopeID,
        media.asset_id,
        media.asset_revision,
        media.kind,
      ])}
      media={media}
      assetRef={assetRef}
      mainPreview={mainPreview}
      projectID={projectID}
      scopeID={scopeID}
      label={label}
      interactive={interactive}
      voicePreview={voicePreview}
    />
  );
}
function ProjectSubjectMedia({
  media,
  assetRef,
  mainPreview = false,
  projectID,
  scopeID,
  label,
  interactive,
  voicePreview,
}: {
  media: CanvasSubjectMedia;
  projectID: string;
  scopeID: string;
  label: string;
  interactive: boolean;
  voicePreview: boolean;
  assetRef?: RefObject<API.AssetSummary | undefined>;
  mainPreview?: boolean;
}) {
  const { context, current } = useRequestContextOwner(scopeID, scopeID);
  const available = current && context.scopeID === scopeID;
  const { asset_id, asset_revision, kind } = media;
  const { url, error, bindSource, playback, fail, retry, asset } =
    useProjectPreview(context, available, projectID, asset_id, {
      expected: { revision: asset_revision, kind },
    });
  useLayoutEffect(() => {
    if (!assetRef) return;
    assetRef.current = asset;
    return () => {
      assetRef.current = undefined;
    };
  }, [assetRef, asset]);
  if (!available) return null;
  if (error) {
    const mediaName = kind === "image" ? "预览" : "播放";
    const message = {
      read: "素材已失效或无权读取",
      expired: `${mediaName}地址已过期，请重试`,
      unavailable: `素材暂时无法${mediaName}`,
    }[error];
    return (
      <div role="status">
        {message}
        {interactive && (
          <Button variant="ghost" onClick={retry}>
            重试
          </Button>
        )}
      </div>
    );
  }
  if (!url) return <Typeset role="status">正在读取素材…</Typeset>;
  if (kind === "audio" && voicePreview)
    return (
      <SubjectAudio
        key={url}
        url={url}
        label={label}
        voicePreview
        playback={playback}
        onError={fail}
      />
    );
  if (kind === "audio")
    return (
      <audio
        {...playback}
        controls
        preload="metadata"
        aria-label={label}
        className="w-full"
      />
    );
  if (kind === "video" && mainPreview)
    return (
      <SubjectVideo
        key={url}
        label={label}
        url={url}
        playback={playback}
        onError={fail}
      />
    );
  if (kind === "video")
    return (
      <video
        {...playback}
        controls={interactive}
        playsInline
        preload="metadata"
        aria-label={label}
        className="size-full object-contain"
      />
    );
  return (
    <Image
      ref={bindSource}
      src={url}
      alt={label}
      width={640}
      height={640}
      unoptimized
      onError={fail}
      className="size-full object-contain"
    />
  );
}
