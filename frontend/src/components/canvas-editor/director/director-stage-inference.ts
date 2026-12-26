import { Wllama } from "@wllama/wllama";
import { z } from "zod";
import { studioModelOrigin } from "../studio-local-models";
import {
  readDirectorStage,
  stageProps,
  stageSchema,
  StagePlanError,
} from "./director-stage";

const repository =
  "ggml-org/Qwen3.5-0.8B-GGUF/resolve/1c0b5292de5ccd62235595d1557c0d70d46c3d9d";
export type StageProgress = {
  phase: "download" | "inference";
  percent?: number;
};
export async function planDirectorStage(
  prompt: string,
  reference: Blob | null,
  signal: AbortSignal,
  report: (state: StageProgress) => void,
) {
  signal.throwIfAborted();
  const root = `${studioModelOrigin()}/${repository}`;
  const model = new Wllama(
    {
      default: new URL("@wllama/wllama/esm/wasm/wllama.wasm", import.meta.url)
        .href,
    },
    { suppressNativeLog: true, allowOffline: true },
  );
  try {
    await model.loadModelFromUrl(
      {
        url: `${root}/Qwen3.5-0.8B-Q4_0.gguf`,
        mmprojUrl: reference
          ? `${root}/mmproj-Qwen3.5-0.8B-Q8_0.gguf`
          : undefined,
      },
      {
        n_ctx: 4096,
        n_threads: 1,
        retries: 1,
        signal,
        progressCallback: ({ loaded, total }) => {
          if (!signal.aborted)
            report({
              phase: "download",
              percent:
                total > 0
                  ? Math.min(100, Math.floor((loaded / total) * 100))
                  : undefined,
            });
        },
      },
    );
    signal.throwIfAborted();
    report({ phase: "inference" });
    const instruction = reference
      ? "你负责识图。先观察画面中的主要人物和实物，再将画面简化为三维场景JSON，人物和道具分开列出。没有人则人物数组留空。道具包括自然景观，选择最像图中主体的物件："
      : "严格提取用户文本中已经出现的人物与场景。灯光:影棚/日光(白天)/夜景(晚上)。先人物后道具，没有则为空数组[]，对话时相互面对。按出现顺序列出所有人和物体，数量按原文给出。位置是观众眼中的起始点，背景为后。道具只能选：";
    const system = instruction + stageProps.join("、") + "。";
    const text = reference
      ? [prompt.trim(), "描述照片中的主要事物。只用紧凑JSON。"]
          .filter(Boolean)
          .join("\n")
      : prompt.trim() + "\n按原文，没说的不要输出。只用一行紧凑JSON。";
    const image = await reference?.arrayBuffer();
    signal.throwIfAborted();
    const answer = await model.createChatCompletion({
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: image
            ? [
                { type: "image", data: image },
                { type: "text", text },
              ]
            : text,
        },
      ],
      stream: false,
      temperature: 0,
      max_tokens: 540,
      chat_template_kwargs: { enable_thinking: false },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "stage",
          schema: z.toJSONSchema(stageSchema(prompt)),
          strict: true,
        },
      },
      abortSignal: signal,
    });
    signal.throwIfAborted();
    try {
      return readDirectorStage(
        answer.choices[0]?.message.content ?? "",
        prompt,
      );
    } catch (cause) {
      if (reference)
        throw new StagePlanError(
          "未能从参考图识别出可搭景的物件，请换图或补充主体描述",
        );
      throw cause;
    }
  } finally {
    await model.exit().catch(() => undefined);
  }
}
