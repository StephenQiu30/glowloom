import { modelsForCreation } from "@/components/generation/creation-contract";
import { referenceMode } from "@/components/generation/reference-mode";
import { editorIssues } from "@/components/generation/editor-capabilities";
import { emptyPromptDraft } from "@/components/generation/prompt-document";

import { expect, it } from "@jest/globals";

const catalog = [
  "text2audio",
  "omni_audio",
  "music_song",
  "avatar",
  "motion",
  "text2video",
].map((mode) => ({
  id: mode,
  available: true,
  mode_availability: [{ mode, available: true }],
  current_version: { id: mode, modes: [mode] },
}));
it("角色造型排除不处理描述的图层拆分，并保留原图片编辑器的完整模式", () => {
  const model = {
    available: true,
    mode_availability: ["image_layers", "image2image"].map((mode) => ({
      mode,
      available: true,
    })),
    current_version: { id: "art", modes: ["image_layers", "image2image"] },
  };
  const [selected] = modelsForCreation([model], "image", {
    allowImageLayers: false,
  });
  const draft = { ...emptyPromptDraft(), modelVersion: "art" };
  expect(referenceMode(draft, selected)).toBe("image2image");
  expect(referenceMode(draft, modelsForCreation([model], "image")[0])).toBe(
    "image_layers",
  );
  expect(
    modelsForCreation(
      [
        {
          ...model,
          mode_availability: [{ mode: "image_layers", available: true }],
        },
      ],
      "image",
      { allowImageLayers: false },
    ),
  ).toEqual([]);
});
it("相同媒体类型的语音和音乐、视频和数字人不会混入对方模型选择", () => {
  expect(modelsForCreation(catalog, "audio").map((m) => m.id)).toEqual([
    "text2audio",
    "omni_audio",
  ]);
  expect(modelsForCreation(catalog, "music").map((m) => m.id)).toEqual([
    "music_song",
  ]);
  expect(modelsForCreation(catalog, "video").map((m) => m.id)).toEqual([
    "text2video",
  ]);
  expect(modelsForCreation(catalog, "avatar").map((m) => m.id)).toEqual([
    "avatar",
  ]);
  expect(modelsForCreation(catalog, "motion").map((m) => m.id)).toEqual([
    "motion",
  ]);
});
it.each([
  ["motion", "driving_video", "video", "动作视频"],
  ["avatar", "driving_audio", "audio", "讲话音频"],
] as const)("%s 模式校验角色图片和 %s 素材", (mode, role, kind, label) => {
  const draft = {
    ...emptyPromptDraft(),
    modelVersion: mode,
    mode,
  };
  const model: API.ModelResponse = {
    available: true,
    mode_availability: [{ mode, available: true }],
    status: "active",
    provider_status: "active",
    credential_present: true,
    input_roles: ["prompt", "character_image", role],
    current_version: {
      id: mode,
      modes: [mode],
      param_schema: [],
      limits: {
        max_outputs: 1,
        roles: {
          character_image: { types: ["image"], min_count: 1, max_count: 1 },
          [role]: { types: [kind], min_count: 1, max_count: 1 },
        },
      },
    },
  };
  expect(referenceMode(draft, model)).toBe(mode);
  expect(editorIssues(draft, model)).toEqual([
    "请添加角色图片。",
    `请添加${label}。`,
  ]);
  const referenced = {
    ...draft,
    references: (
      [
        ["character_image", "image"],
        [role, kind],
      ] as const
    ).map(([role, mediaKind], order) => ({
      id: role,
      role,
      mediaKind,
      order,
      bindingGeneration: 1,
      source: { kind: "media" as const, sourceId: role, sourceVersion: "3" },
    })),
  };
  expect(referenceMode(referenced, model)).toBe(mode);
  expect(editorIssues(referenced, model)).toEqual([]);
  const textOnly: API.ModelResponse = {
    ...model,
    input_roles: ["prompt"],
    mode_availability: [{ mode: "text2video", available: true }],
    current_version: {
      ...model.current_version,
      modes: ["text2video"],
      limits: { max_outputs: 1 },
    },
  };
  expect(
    referenceMode({ ...referenced, mode: "text2video" }, textOnly),
  ).toBeNull();
});
it("纯音乐模式不会被无素材模式推断重置为歌曲", () => {
  const draft = {
    ...emptyPromptDraft(),
    modelVersion: "music",
    mode: "music_instrumental",
  };
  expect(
    referenceMode(draft, {
      available: true,
      mode_availability: ["music_song", "music_instrumental"].map((mode) => ({
        mode,
        available: true,
      })),
      current_version: {
        id: "music",
        modes: ["music_song", "music_instrumental"],
      },
    }),
  ).toBe("music_instrumental");
});

it("保留已选音频模式，多模式模型的目录顺序不会将朗读切回全能配音", () => {
  const modes = ["omni_audio", "text2audio"];
  const model = {
    available: true,
    mode_availability: modes.map((mode) => ({ mode, available: true })),
    current_version: { id: "speech", modes },
  };
  expect(
    referenceMode(
      { ...emptyPromptDraft(), mode: "text2audio", modelVersion: "speech" },
      model,
    ),
  ).toBe("text2audio");
});
