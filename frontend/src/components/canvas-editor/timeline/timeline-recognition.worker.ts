import { env, pipeline } from "@huggingface/transformers";
import { studioModelOrigin } from "../studio-local-models";
import type {
  RecognitionRequest,
  RecognitionResponse,
} from "./timeline-recognition";

const post = (event: RecognitionResponse) => self.postMessage(event);
async function loadRecognizer() {
  env.allowLocalModels = false;
  env.remoteHost = studioModelOrigin() + "/";
  const runtime = env.backends.onnx.wasm;
  if (!runtime) throw new Error("WASM unavailable");
  runtime.numThreads = 1;
  runtime.wasmPaths = {
    wasm: new URL(
      "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm",
      import.meta.url,
    ).href,
    mjs: new URL(
      "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs",
      import.meta.url,
    ).href,
  };
  post({ type: "progress", message: "准备 Whisper 语音模型…" });
  return pipeline(
    "automatic-speech-recognition",
    "onnx-community/whisper-base",
    {
      revision: "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c",
      device: "wasm",
      dtype: "q8",
      progress_callback: (state) => {
        if (state.status === "progress_total")
          post({
            type: "progress",
            message: "加载语音模型",
            percent: Math.round(state.progress),
          });
      },
    },
  );
}
let recognizer: Awaited<ReturnType<typeof loadRecognizer>> | undefined;
self.onmessage = async ({
  data: { samples, language },
}: MessageEvent<RecognitionRequest>) => {
  try {
    recognizer ??= await loadRecognizer();
    post({ type: "progress", message: "正在本机识别语音…" });
    const output = await recognizer(samples, {
      language,
      task: "transcribe",
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    post({
      type: "result",
      result: Array.isArray(output) ? output[0] : output,
    });
  } catch {
    post({
      type: "error",
      message: recognizer
        ? "识别未完成，请检查语种或尝试较短片段"
        : "语音模型加载失败，请检查网络和浏览器的可用内存后重试",
    });
  }
};
