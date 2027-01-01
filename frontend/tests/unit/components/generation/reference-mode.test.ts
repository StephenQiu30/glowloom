import { Editor } from "@tiptap/core";
import { editorIssues } from "@/components/generation/editor-capabilities";
import {
  referenceMode,
  acceptsReferenceImages,
  referenceGeneration,
  defaultGenerationDraft,
} from "@/components/generation/reference-mode";
import {
  emptyPromptDraft,
  type ReferenceBinding,
} from "@/components/generation/prompt-document";
import {
  ComposerSession,
  composerEditorOptions,
} from "@/components/generation/composer-session";

import { expect, it } from "@jest/globals";

const model: API.ModelResponse = {
  available: true,
  mode_availability: ["words", "reference", "omni_reference"].map((mode) => ({
    mode,
    available: true,
  })),
  current_version: {
    id: "v1",
    modes: ["words", "reference"],
    limits: {
      roles: {
        reference_image: {
          types: ["image"],
          min_count: 1,
          for_modes: ["reference"],
        },
      },
    },
  },
  input_roles: ["reference_image"],
};
it("上传前按可用模式和实际图片数检查单图和双图造型", () => {
  const imageModel: API.ModelResponse = {
    ...model,
    mode_availability: [{ mode: "image2image", available: true }],
    current_version: {
      id: "v2",
      modes: ["image2image"],
      limits: {
        roles: {
          reference_image: {
            types: ["image"],
            min_count: 1,
            max_count: 1,
            for_modes: ["image2image"],
          },
        },
      },
    },
  };
  expect(acceptsReferenceImages(imageModel, 1)).toBe(true);
  expect(acceptsReferenceImages(imageModel, 2)).toBe(false);
  expect(acceptsReferenceImages({ ...imageModel, available: false }, 1)).toBe(
    false,
  );
  expect(
    acceptsReferenceImages({ ...imageModel, mode_availability: [] }, 1),
  ).toBe(false);
  expect(acceptsReferenceImages({ ...imageModel, input_roles: [] }, 1)).toBe(
    false,
  );
  expect(
    acceptsReferenceImages(
      {
        ...imageModel,
        current_version: {
          ...imageModel.current_version,
          limits: {
            roles: {
              reference_image: { types: ["image"], min_count: 1, max_count: 2 },
              _total_images: 1,
            },
          },
        },
      },
      2,
    ),
  ).toBe(false);
});
const binding: ReferenceBinding = {
  id: "image",
  role: "reference_image",
  mediaKind: "image",
  order: 0,
  bindingGeneration: 1,
  source: { kind: "media", sourceId: "asset", sourceVersion: "1" },
};

it.each(["subject", "canvas_subject"] as const)(
  "固定角色 %s 按后端编译后的图片、音色及绑定计算，保留原始引用",
  (kind) => {
    const photo = {
      sourceId: "photo",
      sourceVersion: "2",
      mediaKind: "image" as const,
      ...(kind === "subject" ? { bindingId: "image-proof" } : {}),
    };
    const main: ReferenceBinding = {
      ...binding,
      role: "subject",
      source: {
        kind,
        sourceId: "role",
        sourceVersion: "7",
        description: "守塔人",
        media: [photo],
      },
    };
    const draft = {
      ...emptyPromptDraft(),
      modelVersion: "v1",
      mode: "reference",
      references: [main],
    };
    const target: API.ModelResponse = {
      ...model,
      current_version: {
        ...model.current_version,
        param_schema: [],
        limits: {
          roles: {
            reference_image: {
              types: ["image"],
              for_modes: ["reference"],
              min_count: 1,
              max_count: 1,
            },
          },
        },
      },
    };
    const before = JSON.stringify(draft);
    expect(referenceMode(draft, target)).toBe("reference");
    expect(editorIssues(draft, target, { allowEmptyPrompt: true })).toEqual([]);
    expect(JSON.stringify(draft)).toBe(before);
    if (main.source.kind !== "subject" && main.source.kind !== "canvas_subject")
      throw new Error();
    main.source.media.push({ ...photo });
    expect(editorIssues(draft, target, { allowEmptyPrompt: true })).toEqual([]);
    main.source.media.push({ ...photo, bindingId: "other-proof" });
    expect(editorIssues(draft, target, { allowEmptyPrompt: true })).toContain(
      "参考图片超出参考数量上限。",
    );
    main.source.media.splice(1, 2, {
      sourceId: "voice",
      sourceVersion: "3",
      mediaKind: "audio",
      bindingId: "audio-proof",
    });
    expect(referenceMode(draft, target)).toBeNull();
    expect(
      editorIssues(draft, target, { allowEmptyPrompt: true }).some((issue) =>
        issue.includes("参考音频"),
      ),
    ).toBe(true);
    const multi: API.ModelResponse = {
      ...target,
      input_roles: ["reference_image", "reference_audio"],
      current_version: {
        ...target.current_version,
        limits: {
          roles: {
            ...target.current_version?.limits?.roles,
            reference_audio: {
              types: ["audio"],
              for_modes: ["reference"],
              max_count: 1,
            },
          },
        },
      },
    };
    expect(referenceMode(draft, multi)).toBe("reference");
    expect(editorIssues(draft, multi, { allowEmptyPrompt: true })).toEqual([]);
  },
);
it("无绑定的旧库引用不冒充已授权图片，显式指定的首帧角色不变", () => {
  const ref: ReferenceBinding = {
    ...binding,
    role: "subject",
    source: {
      kind: "subject",
      sourceId: "r",
      sourceVersion: "1",
      description: "",
      media: [{ sourceId: "a", sourceVersion: "1", mediaKind: "image" }],
    },
  };
  const draft = {
    ...emptyPromptDraft(),
    modelVersion: "v1",
    references: [ref],
  };
  expect(referenceMode(draft, model)).toBeNull();
  ref.role = "first_frame";
  expect(referenceMode(draft, model)).toBeNull();
});
it("全能参考优先使用目录声明的统一模式，不推断模式别名", () => {
  const draft = { ...emptyPromptDraft(), modelVersion: "v1" };
  expect(referenceMode(draft, model)).toBe("words");
  expect(referenceMode({ ...draft, references: [binding] }, model)).toBe(
    "reference",
  );
  expect(
    referenceMode(draft, {
      ...model,
      current_version: {
        ...model.current_version,
        modes: ["words", "omni_reference"],
      },
    }),
  ).toBe("omni_reference");
  expect(
    referenceMode(
      { ...draft, references: [{ ...binding, mediaKind: "video" }] },
      model,
    ),
  ).toBeNull();
});

it("添加参考与内部模式变化是同一次编辑，撤销重做不会留下错误模式", () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "user/project/draft",
      replicaId: "one",
      draft: { ...emptyPromptDraft(), modelVersion: "v1" },
      resolveGeneration: (draft, previous) =>
        referenceGeneration(draft, model, previous),
    }),
  );
  try {
    const session = new ComposerSession(editor);
    expect(session.snapshot().draft.mode).toBe("words");
    session.insertReference(binding);
    expect(session.snapshot().draft.mode).toBe("reference");
    session.undo();
    expect(session.snapshot().draft.references).toHaveLength(0);
    expect(session.snapshot().draft.mode).toBe("words");
    expect(session.undo()).toBe(false);
    session.redo();
    expect(session.snapshot().draft.mode).toBe("reference");
    expect(session.snapshot().draft.references).toHaveLength(1);
  } finally {
    editor.destroy();
  }
});

it("模式所需参考数量按实际素材去重，同一素材重复引用不会满足双参考合同", () => {
  const pair = {
    ...model,
    current_version: {
      ...model.current_version,
      modes: ["reference"],
      limits: {
        roles: {
          reference_image: { types: ["image"], min_count: 2 },
        },
      },
    },
  };
  const draft = {
    ...emptyPromptDraft(),
    modelVersion: "v1",
    references: [binding, { ...binding, id: "duplicate" }],
  };
  expect(referenceMode(draft, pair)).toBeNull();
  draft.references[1] = {
    ...binding,
    id: "second",
    source: { kind: "media", sourceId: "second", sourceVersion: "1" },
  };
  expect(referenceMode(draft, pair)).toBe("reference");
});

it("模型参数随合同替换，移除不可编辑的旧字段，并与模型一起撤销重做", () => {
  const next: API.ModelResponse = {
    available: true,
    mode_availability: [{ mode: "omni_reference", available: true }],
    current_version: {
      id: "v2",
      modes: ["omni_reference"],
      limits: { max_outputs: 2 },
      param_schema: [
        {
          field: "aspect_ratio",
          label: "比例",
          type: "string",
          component: "segmented",
          enum: ["1:1", "16:9"],
          default: "1:1",
        },
        {
          field: "resolution",
          label: "分辨率",
          type: "string",
          component: "select",
          enum: ["720P"],
          default: "720P",
        },
      ],
    },
  };
  const before = {
    ...emptyPromptDraft(),
    modelVersion: "v1",
    mode: "words",
    params: {
      aspect_ratio: "16:9",
      resolution: "4K",
      old_parameter: true,
      output_count: 4,
    },
  };
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "user/project/schema",
      replicaId: "one",
      draft: before,
      resolveGeneration: (draft, previous) =>
        referenceGeneration(
          draft,
          draft.modelVersion === "v2" ? next : model,
          previous,
        ),
    }),
  );
  try {
    const session = new ComposerSession(editor);
    session.resolveModeSelection(
      session.beginModeSelection({
        modelVersion: "v2",
        mode: "omni_reference",
      }),
    );
    expect(session.snapshot().draft.params).toEqual({
      aspect_ratio: "16:9",
      resolution: "720P",
      output_count: 2,
    });
    session.undo();
    expect(session.snapshot().draft.params).toEqual(before.params);
    expect(session.snapshot().draft.modelVersion).toBe("v1");
    session.redo();
    expect(session.snapshot().draft.params).not.toHaveProperty("old_parameter");
    session.updateParams({ aspect_ratio: "9:16", output_count: 1 });
    expect(session.snapshot().draft.params.aspect_ratio).toBe("9:16"); // Editing does not silently rewrite input.
  } finally {
    editor.destroy();
  }
});
it("does not infer an unverified mode from declared capability modes", () => {
  const current = {
    ...model,
    available: true,
    mode_availability: [
      { mode: "words", available: true },
      { mode: "reference", available: false },
    ],
  };
  expect(
    referenceMode(
      { ...emptyPromptDraft(), modelVersion: "v1", references: [binding] },
      current,
    ),
  ).toBeNull();
});

it("默认模型跳过不可用及不兼容参考，按服务端目录顺序选择模式和参数", () => {
  const draft = { ...emptyPromptDraft(), references: [binding] };
  const valid = {
    ...model,
    current_version: {
      ...model.current_version,
      param_schema: [
        {
          field: "size",
          label: "尺寸",
          type: "string",
          component: "select",
          enum: ["1024"],
          default: "1024",
        },
      ],
      limits: { ...model.current_version?.limits, max_outputs: 2 },
    },
  };
  const next = defaultGenerationDraft(draft, [
    { ...valid, available: false },
    { ...valid, input_roles: [] },
    valid,
  ]);
  expect(next.modelVersion).toBe("v1");
  expect(next.mode).toBe("reference");
  expect(next.params).toEqual({ size: "1024", output_count: 1 });
  expect(next.document).toBe(draft.document);
  expect(next.references).toBe(draft.references);
  expect(draft.modelVersion).toBeNull();
});

it("已保存模型即使暂不可用也不自动替换，空目录不虚构默认值", () => {
  const selected = { ...emptyPromptDraft(), modelVersion: "saved-version" };
  expect(defaultGenerationDraft(selected, [model])).toBe(selected);
  const draft = emptyPromptDraft();
  expect(defaultGenerationDraft(draft, [])).toBe(draft);
  expect(
    defaultGenerationDraft(draft, [{ ...model, current_version: undefined }]),
  ).toBe(draft);
});

it("对话中可先选择首尾帧再添加图片，无参考的全能输入使用已发布的文生视频契约", () => {
  const modes = ["text2video", "image2video", "omni_reference"];
  const video = {
    available: true,
    mode_availability: modes.map((mode) => ({ mode, available: true })),
    input_roles: ["first_frame", "reference_image"],
    current_version: {
      id: "v",
      modes,
      limits: {
        roles: {
          first_frame: {
            types: ["image"],
            for_modes: ["image2video"],
            min_count: 1,
          },
          reference_image: {
            types: ["image"],
            for_modes: ["omni_reference"],
            min_count: 0,
          },
        },
      },
    },
  };
  const draft = { ...emptyPromptDraft(), modelVersion: "v" };
  expect(referenceMode({ ...draft, mode: "image2video" }, video, true)).toBe(
    "image2video",
  );
  expect(referenceMode({ ...draft, mode: "omni_reference" }, video, true)).toBe(
    "text2video",
  );
  expect(
    referenceMode(
      { ...draft, references: [{ ...binding, role: "reference_image" }] },
      video,
      true,
    ),
  ).toBe("omni_reference");
  expect(
    referenceMode(
      { ...draft, mode: "image2video" },
      {
        ...video,
        mode_availability: [{ mode: "text2video", available: true }],
      },
      true,
    ),
  ).toBe("text2video");
});

it("分集图片用模型实际支持的画幅，不改写已选模型和手动参数", () => {
  const draft = emptyPromptDraft();
  const wide: API.ModelResponse = {
    ...model,
    current_version: {
      ...model.current_version,
      id: "wide",
      param_schema: [
        {
          field: "aspect_ratio",
          label: "比例",
          type: "string",
          component: "select",
          enum: ["1:1", "16:9"],
          default: "1:1",
        },
      ],
    },
  };
  const catalog = [model, wide];
  expect(defaultGenerationDraft(draft, catalog, false, "16:9")).toMatchObject({
    modelVersion: "wide",
    params: { aspect_ratio: "16:9" },
  });
  expect(
    defaultGenerationDraft(draft, catalog, false, "9:16").modelVersion,
  ).toBe("v1");
  const chosen = {
    ...draft,
    modelVersion: "wide",
    params: { aspect_ratio: "1:1" },
  };
  expect(defaultGenerationDraft(chosen, catalog, false, "16:9")).toBe(chosen);
});

it("分集节点可同时选择分辨率档位和构图比例", () => {
  const tiered = {
    ...model,
    current_version: {
      ...model.current_version,
      param_schema: [
        {
          field: "size",
          label: "图像尺寸",
          type: "string",
          component: "select",
          enum: ["1K", "2K", "3840x2160"],
          default: "2K",
        },
      ],
    },
  } as API.ModelResponse;
  expect(
    defaultGenerationDraft(emptyPromptDraft(), [tiered], false, "16:9").params
      .size,
  ).toBe("1K");
});
