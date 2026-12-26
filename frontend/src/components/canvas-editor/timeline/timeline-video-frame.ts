import { openTimelineDecoder } from "./timeline-decoder";
import { getThumbnailDimensions } from "@/components/canvas/runtime/lib/media/image-thumbnail";

type FrameEntry = {
  consumers: number;
  abort: AbortController;
  promise: Promise<string>;
  objectURL?: string;
  frames: number;
};
// Authorized frames live only while mounted, with bounded decoders and storage.
const frames = new Map<string, FrameEntry>();
const queue: Array<() => void> = [];
let decoding = 0;
function drain() {
  while (decoding < 2 && queue.length) {
    decoding++;
    queue.shift()!();
  }
}

function captureFrame(url: string, startMS: number, signal: AbortSignal) {
  return new Promise<Blob>((resolve, reject) => {
    const video = document.createElement("video");
    let seeking = false;
    let capturing = false;
    let finished = false;
    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      video.removeEventListener("loadedmetadata", metadata);
      video.removeEventListener("loadeddata", capture);
      video.removeEventListener("seeked", settled);
      video.removeEventListener("error", failed);
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    const finish = (blob?: Blob) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (blob && blob.size <= 512 * 1024) resolve(blob);
      else reject(new Error("Video thumbnail unavailable"));
    };
    const cancel = () => finish();
    const failed = () => finish();
    const capture = () => {
      if (finished || capturing || seeking || video.readyState < 2) return;
      if (!video.videoWidth || !video.videoHeight) return;
      capturing = true;
      try {
        const canvas = document.createElement("canvas");
        const size = getThumbnailDimensions(
          video.videoWidth,
          video.videoHeight,
          256,
        );
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d");
        if (!context) return finish();
        context.drawImage(video, 0, 0, size.width, size.height);
        canvas.toBlob((blob) => finish(blob ?? undefined), "image/webp", 0.86);
      } catch {
        // A cross-origin source can play while disallowing canvas extraction.
        finish();
      }
    };
    const metadata = () => {
      const target = Math.min(
        Math.max(0, startMS / 1000),
        Number.isFinite(video.duration)
          ? Math.max(0, video.duration - 0.001)
          : Infinity,
      );
      if (Math.abs(video.currentTime - target) > 0.0001) {
        seeking = true;
        video.currentTime = target;
      } else capture();
    };
    const settled = () => {
      seeking = false;
      capture();
    };
    const timeout = setTimeout(failed, 15000);
    signal.addEventListener("abort", cancel, { once: true });
    video.addEventListener("loadedmetadata", metadata);
    video.addEventListener("loadeddata", capture);
    video.addEventListener("seeked", settled);
    video.addEventListener("error", failed);
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    if (signal.aborted) return cancel();
    video.src = url;
    video.load();
  });
}

type Range = { durationMS: number; samples: number };

// Request the clip in-point and subsequent intervals in one forward pass. The
// scratch canvas is reused by Mediabunny, so copy it before requesting the next.
async function captureStrip(
  url: string,
  startMS: number,
  { durationMS, samples }: Range,
  signal: AbortSignal,
) {
  const {
    input,
    library: { CanvasSink },
    read,
    close,
  } = await openTimelineDecoder(url, signal);
  try {
    const track = await read(input.getPrimaryVideoTrack());
    if (!track || !(await read(track.canDecode())))
      throw new Error("Unsupported video codec");
    const first = await read(track.getFirstTimestamp());
    const times = Array.from({ length: samples }, (_, i) =>
      Math.max(first, (startMS + (i * durationMS) / samples) / 1000),
    );
    const width = 144,
      height = 81;
    const canvas = document.createElement("canvas");
    canvas.width = width * samples;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing canvas context");
    const sink = new CanvasSink(track, {
      width,
      height,
      fit: "cover",
      poolSize: 1,
    });
    const iterator = sink.canvasesAtTimestamps(times);
    try {
      for (let index = 0; index < samples; index++) {
        const frame = await read(iterator.next());
        signal.throwIfAborted();
        if (frame.done || !frame.value) throw new Error("Missing video frame");
        context.drawImage(frame.value.canvas, index * width, 0, width, height);
      }
    } finally {
      void iterator.return().catch(() => {});
    }
    return await read(
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) =>
            blob && blob.size <= 512 * 1024
              ? resolve(blob)
              : reject(new Error("Invalid video strip")),
          "image/webp",
          0.84,
        );
      }),
    );
  } finally {
    close();
  }
}

export function acquireTimelineVideoFrame(
  url: string,
  startMS: number,
  range?: Range,
) {
  const start = Math.max(0, Math.round(startMS));
  const strip =
    range &&
    Number.isFinite(range.durationMS) &&
    range.durationMS > 0 &&
    Number.isSafeInteger(range.samples) &&
    range.samples > 1 &&
    typeof VideoDecoder !== "undefined"
      ? { durationMS: range.durationMS, samples: Math.min(12, range.samples) }
      : undefined;
  const key = JSON.stringify([url, start, strip]);
  let entry = frames.get(key);
  if (!entry) {
    if (frames.size >= 64)
      return {
        promise: Promise.reject<string>(new Error("Thumbnail capacity")),
        frameCount: () => 0,
        release() {},
      };
    const owned: FrameEntry = {
      consumers: 0,
      frames: 1,
      abort: new AbortController(),
      promise: Promise.resolve(""),
    };
    owned.promise = (async () => {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
        drain();
      });
      try {
        if (owned.abort.signal.aborted) throw new Error("cancelled");
        let blob: Blob | undefined;
        if (strip) {
          try {
            blob = await captureStrip(url, start, strip, owned.abort.signal);
            owned.frames = strip.samples;
          } catch {
            // A browser may support HTMLVideoElement playback but not WebCodecs.
            owned.abort.signal.throwIfAborted();
          }
        }
        blob ??= await captureFrame(url, start, owned.abort.signal);
        if (owned.abort.signal.aborted) throw new Error("cancelled");
        owned.objectURL = URL.createObjectURL(blob);
        return owned.objectURL;
      } finally {
        decoding--;
        drain();
      }
    })().catch((error: unknown) => {
      if (frames.get(key) === owned) frames.delete(key);
      throw error;
    });
    entry = owned;
    frames.set(key, owned);
  }
  entry.consumers++;
  const owned = entry;
  let released = false;
  return {
    promise: owned.promise,
    frameCount: () => owned.frames,
    release() {
      if (released) return;
      released = true;
      if (--owned.consumers) return;
      owned.abort.abort();
      if (owned.objectURL) URL.revokeObjectURL(owned.objectURL);
      if (frames.get(key) === owned) frames.delete(key);
    },
  };
}
