"use client";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import Image from "next/image";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import { Button } from "@/components/ui/button";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import {
  retainSubjectProjectPreview,
  type SubjectPreviewGrant,
} from "./subject-project-preview";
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
}: {
  media: CanvasSubjectMedia;
  config: CanvasSubjectConfig;
  projectID: string;
  scopeID: string;
  label: string;
  interactive?: boolean;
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
      projectID={projectID}
      scopeID={scopeID}
      label={label}
      interactive={interactive}
    />
  );
}
function ProjectSubjectMedia({
  media,
  projectID,
  scopeID,
  label,
  interactive,
}: {
  media: CanvasSubjectMedia;
  projectID: string;
  scopeID: string;
  label: string;
  interactive: boolean;
}) {
  const { context, current } = useRequestContextOwner(scopeID, scopeID);
  const available = current && context.scopeID === scopeID;
  const { asset_id, asset_revision, kind } = media;
  const [state, setState] = useState<{
    grant?: SubjectPreviewGrant;
    error?: string;
  }>({});
  const retry = useRef<(failed?: SubjectPreviewGrant) => void>(null);
  const position = useRef(0);
  const previewURL = state.error ? undefined : state.grant?.url;
  const bindPreview = useCallback(
    (element: HTMLImageElement | HTMLMediaElement | null) => {
      if (!element || !previewURL || !context.isCurrent()) return;
      if (element.getAttribute("src") !== previewURL) element.src = previewURL;
      return () => {
        element.removeAttribute("src");
        if (element instanceof HTMLMediaElement) element.load();
      };
    },
    [context, previewURL],
  );
  useLayoutEffect(() => {
    if (!available || !context.isCurrent()) return;
    const preview = retainSubjectProjectPreview(context, projectID, {
      asset_id,
      asset_revision,
      kind,
    });
    let mounted = true;
    function load(failed?: SubjectPreviewGrant) {
      if (!mounted || !context.isCurrent()) return;
      setState((value) => (value.grant || value.error ? {} : value));
      void preview.read(failed).then(
        (grant) => {
          if (mounted && context.isCurrent()) setState({ grant });
        },
        () => {
          if (mounted && context.isCurrent())
            setState({ error: "素材已失效或无权读取" });
        },
      );
    }
    retry.current = load;
    queueMicrotask(() => load());
    return () => {
      mounted = false;
      retry.current = null;
      preview.release();
    };
  }, [available, context, projectID, asset_id, asset_revision, kind]);
  if (!available) return null;
  if (state.error)
    return (
      <div role="status">
        {state.error}
        {interactive && (
          <Button variant="ghost" onClick={() => retry.current?.(state.grant)}>
            重试
          </Button>
        )}
      </div>
    );
  const grant = state.grant;
  if (!grant) return <p role="status">正在读取素材…</p>;
  const failPreview = (error: string, expired: string) => {
    if (!context.isCurrent()) return;
    const message = grant.expiresAt <= Date.now() ? expired : error;
    setState((value) =>
      value.grant === grant ? { grant, error: message } : value,
    );
  };
  const playback = {
    ref: bindPreview,
    onSeeking: (event: SyntheticEvent<HTMLMediaElement>) => {
      position.current = event.currentTarget.currentTime;
    },
    onTimeUpdate: (event: SyntheticEvent<HTMLMediaElement>) => {
      const player = event.currentTarget;
      if (player.readyState >= 2) position.current = player.currentTime;
    },
    onError: (event: SyntheticEvent<HTMLMediaElement>) => {
      if (event.currentTarget.currentTime > 0)
        position.current = event.currentTarget.currentTime;
      failPreview("素材暂时无法播放", "播放地址已过期，请重试");
    },
    onLoadedMetadata: (event: SyntheticEvent<HTMLMediaElement>) => {
      const element = event.currentTarget;
      const time = position.current;
      position.current = 0;
      if (time > 0 && Number.isFinite(element.duration))
        element.currentTime = Math.min(time, element.duration);
    },
  };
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
      ref={bindPreview}
      src={grant.url}
      alt={label}
      width={640}
      height={640}
      unoptimized
      onError={() => failPreview("素材暂时无法预览", "预览地址已过期，请重试")}
      className="size-full object-contain"
    />
  );
}
