import { scriptResult } from "@/app/short-drama/script-result";
import {
  createStudioDraft,
  editStudioDraft,
  productReference,
} from "@/app/short-drama/studio-draft";
import {
  emptyPromptDraft,
  validatePromptDraft,
} from "@/components/generation/prompt-document";
import {
  studioReferenceItems,
  validateStudioInputReferences,
} from "@/app/short-drama/studio-input";
import type { StyleDetail } from "@/components/styles/style-api";

import { expect, it } from "@jest/globals";

const style: StyleDetail = {
  id: "style",
  name: "水墨",
  category: "2d",
  revision: 1,
  prompt_fragment: "保留纸张肌理与墨色层次",
  negative_prompt: "霓虹",
  cover_asset_id: null,
  reference_asset_ids: [],
  reference_items: [],
  owned: true,
  can_edit: true,
  references_available: true,
};
it("将已复制的真实项目媒体和冻结风格描述带入可审阅Agent草稿", () => {
  const draft = createStudioDraft(
    {
      kind: "create",
      prompt: "雨夜重逢",
      stylePreset: style,
    },
    [
      {
        id: "project-video",
        project_id: "project",
        kind: "video",
        revision: 2,
      },
      { id: "novel", project_id: "project", kind: "document", revision: 1 },
    ],
  );
  expect(() => validatePromptDraft(draft)).not.toThrow();
  expect(JSON.stringify(draft.document)).toContain("保留纸张肌理与墨色层次");
  expect(JSON.stringify(draft.document)).toContain("避免：霓虹");
  expect(draft.references.map((r) => r.source)).toEqual([
    { kind: "media", sourceId: "project-video", sourceVersion: "2" },
    { kind: "media", sourceId: "novel", sourceVersion: "1" },
  ]);
  expect(draft.labelState.highWater.document).toBe(1);
});
it("风格参考图与创作参考合并后超过30张时先拒绝，重复素材只计一次", () => {
  const reference_items = Array.from({ length: 31 }, (_, i) => ({
    id: `image-${i}`,
    revision: 1,
    asset_id: `image-${i}`,
    asset_revision: 1,
    title: "图",
  }));
  const input = {
    kind: "create" as const,
    prompt: "",
    stylePreset: { ...style, reference_items },
  };
  expect(validateStudioInputReferences(input)).toContain("30");
  expect(
    studioReferenceItems({
      ...input,
      stylePreset: {
        ...style,
        reference_items: [reference_items[0]!, reference_items[0]!],
      },
    }),
  ).toHaveLength(1);
});
it("同一素材冲突版本显示可恢复错误，不把不一致快照交给项目复制", () => {
  const ref = {
    id: "image",
    revision: 1,
    asset_id: "image",
    asset_revision: 1,
    title: "图",
  };
  expect(
    validateStudioInputReferences({
      kind: "create",
      prompt: "",
      stylePreset: {
        ...style,
        reference_items: [ref, { ...ref, revision: 2 }],
      },
    }),
  ).toContain("版本");
});

it("只为真实回复中有正文的独立标题提供结果入口", () => {
  expect(scriptResult("讨论故事设定和剧本正文。")).toEqual({});
  expect(
    scriptResult(
      "## 故事设定\r\n一座渡口。\n**分集大纲**：\n\n### 剧本正文\n第1集\n守渡人把怀表递给她。",
    ),
  ).toEqual({
    故事设定: "一座渡口。",
    剧本正文: "第1集\n守渡人把怀表递给她。",
  });
  expect(createStudioDraft().document.content).toEqual(
    emptyPromptDraft().document.content,
  );
});

it("用复制回执区分复刻片、包装和人物，换项目不能预选旧包装", () => {
  const input = {
    kind: "create" as const,
    prompt: "写两个开头",
    settings: {
      commerce: true,
      slots: { a: "复刻视频", b: "角色", c: "商品" },
    },
    pins: ["a", "b", "c"].map((id) => ({
      id,
      asset_id: "personal" + id,
      revision: 1,
      asset_revision: 2,
    })),
  };
  const assets = ["video", "image", "image"].map((kind, i) => ({
    id: "project" + i,
    project_id: "p",
    kind,
    revision: i + 1,
  }));
  const draft = createStudioDraft(input, assets);
  expect(() => validatePromptDraft(draft)).not.toThrow();
  const body = JSON.stringify(draft);
  expect(body).toContain(
    "复刻视频参考为视频1，角色参考为图片1，商品参考为图片2",
  );
  expect(body).not.toContain("personal");
  expect(productReference(input, assets, "p")).toEqual({
    image_id: "project2",
    image_revision: 3,
  });
  expect(productReference(input, assets, "other")).toBeUndefined();
  expect(productReference(input, assets.slice(0, 2), "p")).toBeUndefined();
});

it("输入中滚动阅读不会改变目标集，取消关联后不自动重绑，下一条新草稿重新选取", () => {
  const prompt = emptyPromptDraft();
  prompt.document.content[0]!.content = [
    { type: "text", text: "她为何带走这个东西？" },
  ];
  const started = editStudioDraft({ draft: emptyPromptDraft() }, prompt, "e9");
  expect(started.reading).toBe("e9");
  const next = editStudioDraft(started, prompt, "e37");
  expect(next.reading).toBe("e9");
  const unpin = editStudioDraft({ draft: prompt }, prompt, "e37");
  expect(unpin.reading).toBeUndefined();
  const cleared = editStudioDraft(next, emptyPromptDraft(), "e37");
  expect(cleared.reading).toBeUndefined();
  expect(editStudioDraft(cleared, prompt, "e37").reading).toBe("e37");
  expect(prompt.document.content[0]!.content).toEqual([
    { type: "text", text: "她为何带走这个东西？" },
  ]);
});
