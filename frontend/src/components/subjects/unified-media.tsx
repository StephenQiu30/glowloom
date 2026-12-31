"use client";
import { Typeset } from "@/components/ui/typeset";
import { Toolbar } from "@/components/ui/toolbar";
import { useCallback, useEffect, useRef, useState } from "react";
import type { useProjectPreview } from "@/components/media/use-project-preview";
import Image from "next/image";
import {
  AudioLines,
  ImageIcon,
  Maximize,
  Minimize,
  Volume2,
  VolumeX,
  Pause,
  Play,
  RotateCw,
  Video,
} from "lucide-react";
import { previewLibraryMediaAsset } from "@/api/media";
import { getSubjectMedia, previewSubjectSource } from "@/api/subjects";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { toast } from "@/components/feedback/notification";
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

function mediaTime(seconds: number) {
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
        mediaTime(element.currentTime) + " / " + mediaTime(element.duration),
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
        <Typeset as="span" className="truncate">
          {voicePreview ? time : label}
        </Typeset>
      </Button>
    </>
  );
}

/** A card preview is quiet on hover. Explicit playback can continue off the card. */
export function SubjectVideo({
  url,
  label,
  playback,
  onError,
}: {
  url: string;
  label: string;
  playback?: ReturnType<typeof useProjectPreview>["playback"];
  onError: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const bind = playback?.ref;
  const attach = useCallback(
    (element: HTMLVideoElement | null) => {
      video.current = element;
      const release = bind?.(element);
      return () => {
        video.current = null;
        release?.();
      };
    },
    [bind],
  );
  useEffect(() => {
    const sync = () =>
      setFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  async function play(hover = false) {
    const player = video.current;
    if (!player || (hover && (!player.muted || !player.paused))) return;
    hovering.current = hover;
    try {
      await player.play();
    } catch {
      if (!hover && video.current === player)
        toast.error("视频暂时无法播放，请重试");
    }
  }
  function toggle() {
    hovering.current = false;
    if (video.current?.paused) void play();
    else video.current?.pause();
  }
  async function toggleScreen() {
    hovering.current = false;
    try {
      if (fullscreen) await document.exitFullscreen();
      else await container.current?.requestFullscreen();
    } catch {
      toast.error("当前浏览器无法切换全屏");
    }
  }
  return (
    <div
      ref={container}
      className="canvas-subject-video @container/video"
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse" && !fullscreen) void play(true);
      }}
      onPointerLeave={() => {
        if (hovering.current && !fullscreen) video.current?.pause();
        hovering.current = false;
      }}
    >
      <video
        ref={attach}
        src={bind ? undefined : url}
        muted={muted}
        controlsList="nodownload"
        playsInline
        preload="metadata"
        aria-label={label}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onClick={toggle}
        onDoubleClick={(e) => e.stopPropagation()}
        onSeeking={playback?.onSeeking}
        onTimeUpdate={(e) => {
          playback?.onTimeUpdate(e);
          setTime(e.currentTarget.currentTime);
        }}
        onLoadedMetadata={(e) => {
          playback?.onLoadedMetadata(e);
          const seconds = e.currentTarget.duration;
          setDuration(Number.isFinite(seconds) ? seconds : 0);
          setTime(e.currentTarget.currentTime);
        }}
        onError={playback?.onError ?? onError}
      />
      <Toolbar
        role="group"
        aria-label="视频控制"
        className="canvas-subject-video-controls absolute inset-x-3 bottom-3 @max-[249px]/video:gap-1"
      >
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="mr-auto text-xs tabular-nums"
          aria-label={playing ? "暂停主视频" : "播放主视频"}
          onClick={toggle}
        >
          {playing ? <Pause /> : <Play />}{" "}
          <span className="@max-[249px]/video:hidden">
            {mediaTime(time)} / {mediaTime(duration)}
          </span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={muted ? "打开主视频声音" : "静音主视频"}
          onClick={() => {
            hovering.current = false;
            setMuted(!muted);
          }}
        >
          {muted ? <VolumeX /> : <Volume2 />}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={fullscreen ? "退出主视频全屏" : "全屏播放主视频"}
          onClick={() => void toggleScreen()}
        >
          {fullscreen ? <Minimize /> : <Maximize />}
        </Button>
        <Slider
          aria-label="主视频进度"
          min={0}
          max={duration || 1}
          step={0.01}
          value={[time]}
          disabled={!duration}
          onValueChange={([value]) => {
            if (video.current && Number.isFinite(value)) {
              video.current.currentTime = value;
              setTime(value);
            }
          }}
        />
      </Toolbar>
    </div>
  );
}

export function UnifiedSubjectMedia({
  scopeID,
  media,
  label,
  interactive = false,
  mainPreview = false,
  voicePreview = false,
}: {
  scopeID: string | undefined;
  media: SubjectPreviewMedia;
  label: string;
  interactive?: boolean;
  mainPreview?: boolean;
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
  if (media.kind === "video" && mainPreview)
    return (
      <SubjectVideo
        key={current.url}
        label={label}
        url={current.url}
        onError={failed}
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
