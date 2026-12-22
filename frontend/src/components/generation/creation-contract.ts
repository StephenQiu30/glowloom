import {
  modelAvailableForMode,
  availableModelModes,
} from "./model-availability";
import type { GenerationSeed } from "./generation-input";

const modes: Record<string, string[]> = {
  image: ["text2image", "image2image", "image_layers", "text_to_image"],
  video: [
    "text2video",
    "image2video",
    "omni_reference",
    "video_edit",
    "video_extend",
  ],
  audio: [
    "text2audio",
    "omni_audio",
    "video_dubbing",
    "video_translation",
    "audio_separation",
  ],
  music: ["music_song", "music_instrumental"],
  avatar: ["avatar"],
  motion: ["motion"],
};

/** Media output alone cannot distinguish speech/music or video/avatar/motion. */
export function modelsForCreation(
  models: API.ModelResponse[],
  type?: GenerationSeed["creationType"],
  { allowImageLayers = true } = {},
) {
  if (!type) return models.filter((model) => modelAvailableForMode(model));
  // Draft.Compile clears the prompt in layer extraction. A role design needs
  // its description and should never default to that operation.
  const choices =
    type === "image" && !allowImageLayers
      ? models.map((model) => ({
          ...model,
          mode_availability: model.mode_availability?.filter(
            ({ mode }) =>
              mode && modes.image.includes(mode) && mode !== "image_layers",
          ),
        }))
      : models;
  return choices.filter((model) =>
    availableModelModes(model).some((mode) => modes[type].includes(mode)),
  );
}

export function creationModeLabel(mode: string) {
  return (
    (
      {
        text2audio: "文本朗读",
        omni_audio: "全能配音",
        video_dubbing: "视频配音",
        video_translation: "视频翻配",
        audio_separation: "音频分轨",
        image_layers: "图层拆分",
        text2image: "文生图",
        image2image: "图生图",
        text2video: "文生视频",
        image2video: "首尾帧",
        omni_reference: "全能参考",
        video_edit: "视频编辑",
        video_extend: "视频延长",
        music_song: "歌曲",
        music_instrumental: "纯音乐",
        avatar: "数字人",
        motion: "动作模仿",
      } as Record<string, string>
    )[mode] ?? mode
  );
}
