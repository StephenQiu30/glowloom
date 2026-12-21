"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { useProjectPreview } from "@/components/media/use-project-preview";
import Image from "next/image";
import {
  AudioLines,
  ImageIcon,
  Pause,
  Play,
  RotateCw,
  Video,
} from "lucide-react";
import { previewLibraryMediaAsset } from "@/api/media";
import { getSubjectMedia, previewSubjectSource } from "@/api/subjects";
import { Button } from "@/components/ui/button";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { requirePreview } from "@/components/media/library";
import type { SelectedSubjectMedia } from "./unified-contracts";

/** Preview access uses formal identities, never a guessed filename or MIME. */
export type SubjectPreviewMedia = Pick<
  SelectedSubjectMedia,
  | "asset_id"
  | "asset_revision"
  | "kind"
  | "bound"
  | "library_item_id"
  | "library_source"
> &
  Partial<Pick<SelectedSubjectMedia, "file_name" | "mime_type">>;

function voiceTime(seconds: number) {
  if (!Number.isFinite(seconds)) return "--:--";
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function SubjectAudio({
  url,
  label,
  onError,
  voicePreview = false,
  playback,
}: {
  url: string;
  label: string;
  onError: () => void;
  voicePreview?: boolean;
  playback?: ReturnType<typeof useProjectPreview>["playback"];
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [time, setTime] = useState("00:00 / --:--");
  const bindSource = playback?.ref;
  const attach = useCallback(
    (element: HTMLAudioElement | null) => {
      audio.current = element;
      const release = bindSource?.(element);
      return () => {
        audio.current = null;
        release?.();
      };
    },
    [bindSource],
  );
  const updateTime = (element: HTMLAudioElement) => {
    if (voicePreview)
      setTime(
        voiceTime(element.currentTime) + " / " + voiceTime(element.duration),
      );
  };
  const [playing, setPlaying] = useState(false);
  const [starting, setStarting] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    const element = audio.current;
    return () => element?.pause();
  }, [url]);
  async function toggle() {
    if (!audio.current || busy.current) return;
    if (playing) {
      audio.current.pause();
      return;
    }
    busy.current = true;
    setStarting(true);
    try {
      await audio.current.play();
    } catch {
      onError();
    } finally {
      busy.current = false;
      setStarting(false);
    }
  }
  return (
    <>
      <audio
        ref={attach}
        src={bindSource ? undefined : url}
        autoPlay={voicePreview}
        preload="metadata"
        onSeeking={playback?.onSeeking}
        onTimeUpdate={(event) => {
          playback?.onTimeUpdate(event);
          updateTime(event.currentTarget);
        }}
        onLoadedMetadata={(event) => {
          playback?.onLoadedMetadata(event);
          updateTime(event.currentTarget);
        }}
        hidden
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={playback?.onError ?? onError}
      />
      <Button
        type="button"
        variant="secondary"
        disabled={starting}
        aria-label={`${playing ? "暂停" : "播放"} ${label}`}
        aria-pressed={playing}
        className="max-w-full gap-2"
        onClick={() => void toggle()}
      >
        {playing ? <Pause /> : <Play />}
        <span className="truncate">{voicePreview ? time : label}</span>
      </Button>
    </>
  );
}

export function UnifiedSubjectMedia({
  scopeID,
  media,
  label,
  interactive = false,
  voicePreview = false,
}: {
  scopeID: string | undefined;
  media: SubjectPreviewMedia;
  label: string;
  interactive?: boolean;
  voicePreview?: boolean;
}) {
  const { context, current: active } = useRequestContextOwner(scopeID, scopeID);
  const available = active && context.scopeID === scopeID;
  const [state, setState] = useState<{
    identity: string;
    url: string;
    error: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const subjectID = media.bound?.subjectID;
  const versionID = media.bound?.versionID;
  const bindingID = media.bound?.bindingID;
  const mediaIdentity = subjectID
    ? JSON.stringify([subjectID, versionID, bindingID])
    : JSON.stringify([
        media.library_source,
        media.library_item_id,
        media.asset_id,
        media.asset_revision,
      ]);
  const identity = `${context.key}/${mediaIdentity}`;
  useEffect(() => {
    if (!available || !context.isCurrent()) return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    let objectURL = "";
    signal.addEventListener(
      "abort",
      () => {
        if (objectURL) URL.revokeObjectURL(objectURL);
      },
      { once: true },
    );
    const request =
      subjectID && versionID && bindingID
        ? getSubjectMedia(
            {
              id: subjectID,
              version: versionID,
              binding: bindingID,
            },
            { responseType: "blob", signal },
          ).then((blob) => {
            if (!isCurrent()) return "";
            if (!(blob instanceof Blob) || !blob.size)
              throw new Error("empty_media");
            objectURL = URL.createObjectURL(blob);
            return objectURL;
          })
        : media.library_source === "subject"
          ? previewSubjectSource(
              { item_id: media.library_item_id ?? media.asset_id },
              { signal },
            ).then((value) => requirePreview(value, media.asset_id))
          : previewLibraryMediaAsset(
              {
                item_id: media.library_item_id ?? media.asset_id,
                scope: "personal",
              },
              { signal },
            ).then((value) => requirePreview(value, media.asset_id));
    request
      .then((url) => {
        if (isCurrent()) setState({ identity, url, error: false });
      })
      .catch(() => {
        if (isCurrent()) setState({ identity, url: "", error: true });
      });
    return () => controller.abort();
  }, [
    available,
    context,
    identity,
    subjectID,
    versionID,
    bindingID,
    media.asset_id,
    media.library_item_id,
    media.library_source,
    retry,
  ]);
  const failed = () => {
    if (!context.isCurrent()) return;
    setState((previous) =>
      previous?.identity === identity
        ? { identity, url: "", error: true }
        : previous,
    );
  };
  const current = state?.identity === identity ? state : null;
  const Icon =
    media.kind === "audio"
      ? AudioLines
      : media.kind === "video"
        ? Video
        : ImageIcon;
  if (!available) return null;
  if (!current?.url || current.error)
    return (
      <div
        className="flex size-full min-h-16 flex-col items-center justify-center gap-2 text-xs text-muted-foreground"
        role="status"
      >
        <Icon className="size-6" />
        <span>{current?.error ? "预览暂不可用" : "正在读取预览…"}</span>
        {current?.error && interactive ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setRetry((n) => n + 1)}
          >
            <RotateCw />
            重试预览
          </Button>
        ) : null}
      </div>
    );
  if (media.kind === "audio")
    return (
      <SubjectAudio
        key={current.url}
        url={current.url}
        label={label}
        onError={failed}
        voicePreview={voicePreview}
      />
    );
  if (media.kind === "video")
    return (
      <video
        src={current.url}
        controls={interactive}
        controlsList="nodownload"
        playsInline
        preload="metadata"
        onError={failed}
        aria-label={label}
        className="size-full object-contain"
      />
    );
  return (
    <Image
      src={current.url}
      alt={label}
      fill
      unoptimized
      sizes={
        interactive
          ? "(max-width:600px) 80vw,512px"
          : "(max-width:600px) 45vw,275px"
      }
      className="object-contain"
      onError={failed}
    />
  );
}
