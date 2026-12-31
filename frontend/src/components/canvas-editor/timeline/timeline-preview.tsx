"use client";
/* Timeline sources are short-lived authorized media URLs; Next image optimization must not cache them. */
/* eslint-disable @next/next/no-img-element */
import { Typeset } from "@/components/ui/typeset";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  firstTimelineVisual,
  timelineDuration,
  type Timeline,
  type TimelineClip,
} from "./timeline-model.ts";
import { useMediaSource } from "@/components/media/use-media-source";
import {
  defaultTimelineResolution,
  timelinePreviewDimensions,
} from "./timeline-aspect-ratio.ts";
export type TimelineMedia = {
  asset: API.AssetSummary;
  url: string;
  retryGeneration?: number;
  signal?: AbortSignal;
};
function PreviewMedia({
  clip,
  media,
  playhead,
  playing,
  muted,
  volume,
  onError,
}: {
  clip: TimelineClip;
  media: TimelineMedia;
  playhead: number;
  playing: boolean;
  muted: boolean;
  volume: number;
  onError: (message: string, source?: TimelineMedia) => void;
}) {
  const element = useRef<HTMLMediaElement>(null);
  const assignPlayer = useCallback((value: HTMLMediaElement | null) => {
    element.current = value;
  }, []);
  const bindPlayer = useMediaSource(media.url, media.signal, assignPlayer);
  const bindImage = useMediaSource<HTMLImageElement>(media.url, media.signal);
  const [failedURL, setFailedURL] = useState<string | null>(null);
  const reportedURL = useRef<string | null>(null);
  const failed = failedURL === media.url;
  const report = useCallback(() => {
    if (media.signal?.aborted || reportedURL.current === media.url) return;
    reportedURL.current = media.url;
    element.current?.pause();
    setFailedURL(media.url);
    onError(`无法播放：${clip.title}`, media);
  }, [clip.title, media, onError]);
  useEffect(() => {
    const value = element.current;
    if (!value || media.signal?.aborted) return;
    const time = (clip.source_start_ms + playhead - clip.start_ms) / 1000;
    if (!playing || Math.abs(value.currentTime - time) > 0.15)
      value.currentTime = time;
    const elapsed = playhead - clip.start_ms,
      remaining = clip.duration_ms - elapsed;
    const gain = Math.min(
      clip.fade_in_ms ? elapsed / clip.fade_in_ms : 1,
      clip.fade_out_ms ? remaining / clip.fade_out_ms : 1,
      1,
    );
    value.volume = Math.max(0, Math.min(1, volume * clip.volume * gain));
    value.muted = muted;
  }, [clip, playhead, playing, muted, volume, media.url, media.signal]);
  useEffect(() => {
    const value = element.current;
    if (!value || media.signal?.aborted) return;
    let active = true;
    if (playing && !failed) {
      void value.play().catch(() => {
        if (active) report();
      });
    } else value.pause();
    return () => {
      active = false;
      value.pause();
    };
  }, [playing, media.url, media.signal, failed, report]);
  const crop = clip.crop;
  const style =
    crop && media.asset.width && media.asset.height
      ? {
          position: "absolute" as const,
          width: `${(media.asset.width / crop.width!) * 100}%`,
          height: `${(media.asset.height / crop.height!) * 100}%`,
          maxWidth: "none",
          left: `${(-crop.x! / crop.width!) * 100}%`,
          top: `${(-crop.y! / crop.height!) * 100}%`,
        }
      : { width: "100%", height: "100%", objectFit: "contain" as const };
  if (clip.kind === "audio")
    return <audio ref={bindPlayer} preload="auto" onError={report} />;
  const mediaRatio = crop
    ? crop.width! / crop.height!
    : media.asset.width && media.asset.height
      ? media.asset.width / media.asset.height
      : 1;
  return (
    <div
      className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden"
      style={{
        aspectRatio: mediaRatio,
        width: `min(100cqw, calc(100cqh * ${mediaRatio}))`,
        height: `min(100cqh, calc(100cqw / ${mediaRatio}))`,
      }}
    >
      {clip.kind === "image" ? (
        <img ref={bindImage} alt={clip.title} style={style} onError={report} />
      ) : (
        <video
          ref={bindPlayer}
          playsInline
          preload="auto"
          style={style}
          onError={report}
        />
      )}
    </div>
  );
}
export function TimelinePreview({
  resolution = defaultTimelineResolution,
  timeline,
  media,
  playhead,
  playing,
  muted,
  volume,
  onError,
}: {
  resolution?: number;
  timeline: Timeline;
  media: Record<string, TimelineMedia>;
  playhead: number;
  playing: boolean;
  muted: boolean;
  volume: number;
  onError: (message: string, source?: TimelineMedia) => void;
}) {
  // Clips are half-open at every cut. At the very end only, keep the
  // last frame on screen without moving the playhead or extending the edit.
  const atEnd = playhead > 0 && playhead === timelineDuration(timeline);
  const sampleTime = atEnd ? playhead - 1 : playhead;
  const active = timeline.tracks.flatMap((track) =>
    !track.visible
      ? []
      : timeline.clips
          .filter(
            (clip) =>
              clip.track_id === track.id &&
              clip.start_ms <= sampleTime &&
              sampleTime < clip.start_ms + clip.duration_ms,
          )
          .map((clip) => ({ clip, track })),
  );
  const visible = active.some(({ clip }) => clip.kind !== "audio");
  const caption = active
    .filter(({ clip }) => clip.kind === "text" || clip.kind === "subtitle")
    .map(({ clip }) => clip.text)
    .filter((text) => text.trim())
    .join("\n");
  // Match the renderer's short-edge units, 48px safe area, and ordered text stack.
  const shortEdgeSize = (pixels: number) =>
    `${(pixels / resolution) * 100}cqmin`;
  const safeArea = shortEdgeSize(48);
  const firstVisual = firstTimelineVisual(timeline, true);
  const firstSource =
    firstVisual &&
    media[firstVisual.asset_id ?? firstVisual.node_id ?? ""]?.asset;
  const dimensions = timelinePreviewDimensions(
    timeline.aspect_ratio,
    firstSource?.width && firstSource.height
      ? { width: firstSource.width, height: firstSource.height }
      : undefined,
  );
  const ratio = dimensions ? dimensions.width / dimensions.height : 16 / 9;
  return (
    <div
      aria-label="时间线预览画面"
      data-timeline-preview=""
      className={`relative flex items-center justify-center overflow-hidden ${timeline.clips.length ? "bg-black" : ""}`}
      style={{
        containerType: "size",
        aspectRatio: ratio ?? undefined,
        width: ratio ? `min(100cqw, calc(100cqh * ${ratio}))` : "100%",
        height: ratio ? `min(100cqh, calc(100cqw / ${ratio}))` : "100%",
      }}
    >
      {!visible && !timeline.clips.length && (
        <Typeset className="text-sm text-foreground/30">
          没有媒体可供预览
        </Typeset>
      )}
      {caption && (
        <div
          className="pointer-events-none absolute z-10 text-center leading-snug break-all whitespace-pre-wrap drop-shadow-md"
          style={{
            insetInline: safeArea,
            color: timeline.subtitle_style.color,
            fontSize: shortEdgeSize(timeline.subtitle_style.font_size),
            ...(timeline.subtitle_style.position === "top"
              ? { top: safeArea }
              : timeline.subtitle_style.position === "center"
                ? { top: "50%", transform: "translateY(-50%)" }
                : { bottom: safeArea }),
          }}
        >
          {caption}
        </div>
      )}
      {active.map(({ clip, track }) => {
        if (clip.kind === "text" || clip.kind === "subtitle") return null;
        const source = media[clip.asset_id ?? clip.node_id ?? ""];
        return source ? (
          <div
            key={`${clip.id}:${source.retryGeneration ?? 0}`}
            className={
              clip.kind === "audio"
                ? "hidden"
                : "absolute inset-0 flex items-center justify-center"
            }
          >
            <PreviewMedia
              clip={clip}
              media={source}
              playhead={sampleTime}
              playing={playing && !atEnd}
              muted={muted || track.muted}
              volume={volume}
              onError={onError}
            />
          </div>
        ) : (
          <Typeset
            key={clip.id}
            className="absolute text-xs text-foreground/40"
          >
            正在读取 {clip.title}
          </Typeset>
        );
      })}
    </div>
  );
}
