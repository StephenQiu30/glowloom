"use client";
/* Authorized expiring URLs must not pass through the image optimization cache. */
/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useRef, useState } from "react";
import { AudioLines, ImageIcon, VideoIcon } from "lucide-react";
import { useMediaSource } from "@/components/media/use-media-source";
import type { TimelineMedia } from "./timeline-preview.tsx";
import { acquireTimelineVideoFrame } from "./timeline-video-frame.ts";
import { acquireTimelineWaveform } from "./timeline-waveform.ts";

function seekThumbnail(video: HTMLVideoElement | null, startMS: number) {
  if (!video || video.readyState < 1) return;
  const target = Math.max(0, startMS / 1000);
  video.currentTime = Number.isFinite(video.duration)
    ? Math.min(target, video.duration)
    : target;
}

function displayDecodedPreview<T>(
  lease: { promise: Promise<T>; release: () => void },
  signal: AbortSignal | undefined,
  ready: (value: T) => void,
  failed?: () => void,
) {
  let active = true;
  function release() {
    if (!active) return;
    active = false;
    lease.release();
  }
  signal?.addEventListener("abort", release, { once: true });
  void lease.promise.then(
    (value) => {
      if (active) ready(value);
    },
    () => {
      if (active) failed?.();
    },
  );
  return () => {
    signal?.removeEventListener("abort", release);
    release();
  };
}

export function TimelineThumbnail({
  media,
  kind,
  startMS = 0,
  durationMS,
  strip = false,
}: {
  media?: TimelineMedia;
  kind: string;
  startMS?: number;
  durationMS?: number;
  strip?: boolean;
}) {
  const [wave, setWave] = useState<{ url: string; values: number[] } | null>(
    null,
  );
  const url = media?.url;
  const signal = media?.signal;
  const sourceDuration = media?.asset.duration_ms;
  const retryGeneration = media?.retryGeneration;
  const video = useRef<HTMLVideoElement>(null);
  const assignVideo = useCallback((value: HTMLVideoElement | null) => {
    video.current = value;
  }, []);
  const bindVideo = useMediaSource(url, signal, assignVideo);
  const bindImage = useMediaSource<HTMLImageElement>(url, signal);
  useEffect(() => {
    if (kind === "video") seekThumbnail(video.current, startMS);
  }, [kind, url, startMS]);
  useEffect(() => {
    if (kind !== "audio" || !url || signal?.aborted) return;
    return displayDecodedPreview(
      acquireTimelineWaveform(url, sourceDuration),
      signal,
      (values) => setWave({ url, values }),
    );
  }, [kind, url, signal, sourceDuration, retryGeneration]);
  if (!url)
    return (
      <span className="timeline-thumbnail-placeholder">
        {kind === "audio" ? (
          <AudioLines />
        ) : kind === "video" ? (
          <VideoIcon />
        ) : (
          <ImageIcon />
        )}
      </span>
    );
  if (kind === "image" && strip)
    return <RepeatedFrame url={url} signal={signal} />;
  if (kind === "image")
    return (
      <img
        className="timeline-thumbnail"
        ref={bindImage}
        alt=""
        draggable={false}
      />
    );
  if (kind === "video" && strip)
    return (
      <TimelineVideoStrip
        key={`${url}:${startMS}:${retryGeneration ?? 0}`}
        media={media!}
        startMS={startMS}
      />
    );
  if (kind === "video")
    return (
      <video
        ref={bindVideo}
        className="timeline-thumbnail"
        muted
        preload="metadata"
        playsInline
        onLoadedMetadata={(event) =>
          seekThumbnail(event.currentTarget, startMS)
        }
        onLoadedData={(event) => seekThumbnail(event.currentTarget, startMS)}
      />
    );
  const values = wave?.url === url ? wave.values : null;
  if (!values)
    return (
      <span className="timeline-thumbnail-placeholder">
        <AudioLines />
      </span>
    );
  const total = media?.asset.duration_ms || 1;
  const from = Math.floor((startMS / total) * values.length),
    to = Math.max(
      from + 1,
      Math.ceil(((startMS + (durationMS ?? total)) / total) * values.length),
    );
  const visible = values.slice(from, to);
  return (
    <svg
      className="timeline-waveform"
      role="img"
      viewBox={`0 0 ${visible.length * 2} 50`}
      preserveAspectRatio="none"
      aria-label="音频波形"
    >
      {visible.map((v, i) => (
        <path
          key={i}
          d={`M${i * 2 + 1} ${25 - v * 23}V${25 + v * 23}`}
          stroke="currentColor"
          strokeWidth="1"
        />
      ))}
    </svg>
  );
}

function TimelineVideoStrip({
  media,
  startMS,
}: {
  media: TimelineMedia;
  startMS: number;
}) {
  const [frame, setFrame] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (media.signal?.aborted) return;
    return displayDecodedPreview(
      acquireTimelineVideoFrame(media.url, startMS),
      media.signal,
      setFrame,
      () => setFailed(true),
    );
  }, [media.url, media.signal, startMS]);
  if (failed)
    return <TimelineThumbnail media={media} kind="video" startMS={startMS} />;
  if (!frame)
    return (
      <span className="timeline-thumbnail-placeholder">
        <VideoIcon />
      </span>
    );
  return <RepeatedFrame url={frame} signal={media.signal} />;
}
function RepeatedFrame({ url, signal }: { url: string; signal?: AbortSignal }) {
  const bindFrame = useCallback(
    (element: HTMLSpanElement | null) => {
      if (!element || signal?.aborted) return;
      element.style.backgroundImage = `url(${JSON.stringify(url)})`;
      const release = () => element.style.removeProperty("background-image");
      signal?.addEventListener("abort", release, { once: true });
      return () => {
        signal?.removeEventListener("abort", release);
        release();
      };
    },
    [url, signal],
  );
  return (
    <span
      ref={bindFrame}
      className="timeline-thumbnail"
      data-thumbnail-strip="repeated-frame"
      style={{
        display: "block",
        backgroundRepeat: "repeat-x",
        backgroundSize: "auto 100%",
        backgroundPosition: "left center",
      }}
    />
  );
}
