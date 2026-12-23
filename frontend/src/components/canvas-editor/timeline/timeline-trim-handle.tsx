"use client";
import { useEffect, useRef } from "react";
import type { TimelineClip } from "./timeline-model.ts";
import {
  timelineElementScale,
  timelinePointerDelta,
} from "./timeline-gesture.ts";

export function audioDropTarget(
  element: HTMLElement,
  y: number,
  scale: number,
): { trackID?: string; newAudioTrack?: { afterTrackID: string } } | undefined {
  const lanes = Array.from(
    element
      .closest(".canvas-timeline")
      ?.querySelectorAll<HTMLElement>(".timeline-lane") ?? [],
  );
  const lane = lanes.find((item) => {
    const rect = item.getBoundingClientRect();
    return item.dataset.kind === "audio" && y >= rect.top && y <= rect.bottom;
  });
  if (lane?.dataset.trackId) return { trackID: lane.dataset.trackId };
  const edge = lanes.find((item) => {
    const rect = item.getBoundingClientRect();
    return y > rect.bottom && y <= rect.bottom + 8 * scale;
  });
  if (edge?.dataset.trackId)
    return { newAudioTrack: { afterTrackID: edge.dataset.trackId } };
}

export function TimelineTrimHandle({
  clip,
  edge,
  zoom,
  onResize,
  onPreview,
  onGestureChange,
}: {
  clip: TimelineClip;
  edge: "left" | "right";
  zoom: number;
  onResize: (delta: number) => void;
  onPreview: (delta: number | null) => void;
  onGestureChange: (active: boolean) => void;
}) {
  const gesture = useRef<{
    x: number;
    scale: number;
    zoom: number;
    submit: (delta: number) => void;
    preview: (delta: number | null) => void;
    finish: () => void;
    scroll: HTMLElement | null;
    startScroll: number;
    clientX: number;
    frame: number | null;
    edgeDirection: number;
    edgeEntered: number | null;
    lastFrameTime: number | null;
  } | null>(null);
  function trimDelta(intent: NonNullable<typeof gesture.current>) {
    const logicalDelta =
      (intent.clientX - intent.x) / intent.scale +
      (intent.scroll?.scrollLeft ?? 0) -
      intent.startScroll;
    return timelinePointerDelta(logicalDelta, intent.zoom, 1);
  }
  useEffect(() => {
    const cancel = () => {
      gesture.current?.finish();
      gesture.current?.preview(null);
      gesture.current = null;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !gesture.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("visibilitychange", cancel);
      cancel();
    };
  }, []);
  return (
    <span
      role="slider"
      tabIndex={0}
      className="timeline-trim-handle"
      data-edge={edge}
      aria-label={`${edge === "left" ? "左" : "右"}边缘裁剪 ${clip.title}`}
      aria-valuemin={0}
      aria-valuemax={clip.source_duration_ms ?? 86400000}
      aria-valuenow={
        edge === "left"
          ? clip.source_start_ms
          : clip.source_start_ms + clip.duration_ms
      }
      onPointerDown={(e) => {
        e.stopPropagation();
        const scroll = e.currentTarget.closest<HTMLElement>(
          ".timeline-tracks-scroll",
        );
        const scale = timelineElementScale(e.currentTarget);
        const finish = () => {
          if (gesture.current?.frame != null)
            cancelAnimationFrame(gesture.current.frame);
          onGestureChange(false);
        };
        gesture.current = {
          x: e.clientX,
          clientX: e.clientX,
          scale,
          zoom,
          submit: onResize,
          preview: onPreview,
          finish,
          scroll,
          startScroll: scroll?.scrollLeft ?? 0,
          frame: null,
          edgeDirection: 0,
          edgeEntered: null,
          lastFrameTime: null,
        };
        onGestureChange(true);
        const tick = (now: number) => {
          const intent = gesture.current;
          if (!intent) return;
          if (
            intent.scroll &&
            Math.abs(intent.clientX - intent.x) > 2 * intent.scale
          ) {
            const rect = intent.scroll.getBoundingClientRect();
            const zone = Math.min(40, rect.width / 2);
            const depth =
              zone > 0 && intent.clientX < rect.left + zone
                ? -Math.min(1, (rect.left + zone - intent.clientX) / zone)
                : zone > 0 && intent.clientX > rect.right - zone
                  ? Math.min(1, (intent.clientX - rect.right + zone) / zone)
                  : 0;
            const direction = Math.sign(depth);
            if (!direction || direction !== intent.edgeDirection) {
              intent.edgeDirection = direction;
              intent.edgeEntered = direction ? now : null;
              intent.lastFrameTime = null;
            }
            if (
              intent.edgeEntered !== null &&
              now - intent.edgeEntered >= 100
            ) {
              const elapsed =
                Math.max(0, now - (intent.lastFrameTime ?? now)) / 1000;
              intent.lastFrameTime = now;
              const previous = intent.scroll.scrollLeft;
              intent.scroll.scrollLeft = Math.max(
                0,
                previous + (depth * 300 * elapsed) / intent.scale,
              );
              if (intent.scroll.scrollLeft !== previous)
                intent.preview(trimDelta(intent));
            }
          }
          intent.frame = requestAnimationFrame(tick);
        };
        gesture.current.frame = requestAnimationFrame(tick);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const intent = gesture.current;
        if (intent) {
          intent.clientX = e.clientX;
          intent.preview(trimDelta(intent));
        }
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        const intent = gesture.current;
        if (!intent) return;
        intent.clientX = e.clientX;
        const delta = trimDelta(intent);
        intent.finish();
        gesture.current = null;
        intent.preview(null);
        intent.submit(delta);
      }}
      onPointerCancel={() => {
        gesture.current?.finish();
        gesture.current?.preview(null);
        gesture.current = null;
      }}
      onLostPointerCapture={() => {
        gesture.current?.finish();
        gesture.current?.preview(null);
        gesture.current = null;
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          onResize(e.key === "ArrowLeft" ? -100 : 100);
        }
      }}
    />
  );
}
