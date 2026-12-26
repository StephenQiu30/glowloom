import { openTimelineDecoder } from "./timeline-decoder";
import type { TimelineClip } from "./timeline-model";
import type { TimelineMedia } from "./timeline-preview";
import type { CaptionCue } from "./timeline-captions";
import {
  hasSignal,
  recognitionCues,
  type RecognitionResponse,
  type RecognitionResult,
} from "./timeline-recognition";

class RecognitionError extends Error {}

type Progress = (message: string, percent?: number) => void;
const sampleRate = 16000;
const windowMS = 60000;

function recognize(
  worker: Worker,
  samples: Float32Array<ArrayBuffer>,
  language: string,
  signal: AbortSignal,
  progress: Progress,
) {
  return new Promise<RecognitionResult>((resolve, reject) => {
    const abort = () => finish(new RecognitionError("已取消识别"));
    function finish(error?: Error, result?: RecognitionResult) {
      clearTimeout(timeout);
      worker.onmessage = null;
      worker.onerror = null;
      signal.removeEventListener("abort", abort);
      if (result) resolve(result);
      else reject(error);
    }
    const timeout = setTimeout(
      () => finish(new RecognitionError("识别超时，请检查网络后重试")),
      600000,
    );
    worker.onmessage = ({ data }: MessageEvent<RecognitionResponse>) => {
      if (data.type === "result") finish(undefined, data.result);
      else if (data.type === "error")
        finish(new RecognitionError(data.message));
      else progress(data.message, data.percent);
    };
    worker.onerror = () =>
      finish(new RecognitionError("无法启动语音识别，请更新浏览器后重试"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else worker.postMessage({ samples, language }, [samples.buffer]);
  });
}

// Decode only the edited interval. Web Audio performs channel mixing and sample-rate
// conversion, including source gaps. Only one bounded PCM window is retained at a time.
async function* audioWindows(
  url: string,
  clip: TimelineClip,
  signal: AbortSignal,
) {
  const {
    input,
    library: { AudioBufferSink },
    read,
    close,
  } = await openTimelineDecoder(url, signal);
  try {
    const track = await read(input.getPrimaryAudioTrack());
    if (!track) return;
    if (!(await read(track.canDecode())))
      throw new RecognitionError("无法解码该音轨，请使用 AAC 或 WAV 素材");
    const sink = new AudioBufferSink(track);
    for (let offset = 0; offset < clip.duration_ms; offset += windowMS) {
      signal.throwIfAborted();
      const length = Math.min(windowMS, clip.duration_ms - offset);
      const start = (clip.source_start_ms + offset) / 1000;
      const end = start + length / 1000;
      const context = new OfflineAudioContext(
        1,
        Math.round((length * sampleRate) / 1000),
        sampleRate,
      );
      // Include the packet containing the source in-point, even between timestamps.
      const first = await read(sink.getBuffer(start));
      const buffers = sink.buffers(first?.timestamp ?? start, end);
      try {
        while (true) {
          const next = await read(buffers.next());
          if (next.done) break;
          const { buffer, timestamp } = next.value;
          const trim = Math.max(0, start - timestamp);
          if (trim >= buffer.duration || timestamp >= end) continue;
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.start(Math.max(0, timestamp - start), trim);
        }
      } finally {
        void buffers.return().catch(() => {});
      }
      const rendered = await read(context.startRendering());
      signal.throwIfAborted();
      yield { offset, length, samples: rendered.getChannelData(0).slice() };
    }
  } finally {
    close();
  }
}

export async function transcribeTimeline(
  clips: TimelineClip[],
  media: Record<string, TimelineMedia>,
  language: string,
  abort: AbortSignal,
  progress: Progress,
) {
  const entries: CaptionCue[] = [];
  let worker: Worker | undefined;
  const skipped: string[] = [];
  try {
    for (const [index, clip] of clips.entries()) {
      abort.throwIfAborted();
      const source = media[clip.asset_id ?? clip.node_id ?? ""];
      if (!source?.url)
        throw new RecognitionError("素材尚未就绪，请加载后重试");
      const signal = source.signal
        ? AbortSignal.any([abort, source.signal])
        : abort;
      const update: Progress = (message, percent) =>
        progress(`${index + 1}/${clips.length} · ${message}`, percent);
      update("提取音轨…");
      let produced = false;
      try {
        for await (const { offset, length, samples } of audioWindows(
          source.url,
          clip,
          signal,
        )) {
          signal.throwIfAborted();
          if (!hasSignal(samples)) continue;
          worker ??= new Worker(
            new URL("./timeline-recognition.worker.ts", import.meta.url),
            { type: "module" },
          );
          const result = await recognize(
            worker,
            samples,
            language,
            signal,
            update,
          );
          const cues = recognitionCues(result, clip, offset, length);
          if (cues.length) produced = true;
          entries.push(...cues);
          if (entries.length > 1000)
            throw new RecognitionError("字幕数量超过上限，请按片段识别");
        }
      } catch (cause) {
        if (signal.aborted)
          throw new RecognitionError("取音已中断，请检查素材后重试");
        if (cause instanceof RecognitionError) throw cause;
        throw new RecognitionError("无法读取音轨，请检查素材后重试");
      }
      if (!produced) skipped.push(clip.title);
    }
    if (!entries.length)
      throw new RecognitionError(
        "没有识别到语音，请检查素材是否有声或切换语言",
      );
    return { entries, skipped };
  } finally {
    worker?.terminate();
  }
}
