import { isCanvasMediaCandidate } from "@/components/canvas-editor/lib/canvas-media-selection.ts";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { expect, it } from "@jest/globals";

const node = {
  id: "image-node",
  type: "image",
  serviceData: {
    media_ref: { asset_id: "11111111-1111-4111-8111-111111111111" },
  },
} as CanvasNodeData;
it("direct selection only admits a different node with a formal media identity and allowed role", () => {
  expect(isCanvasMediaCandidate(node, "subject-node", ["image", "video"])).toBe(
    true,
  );
  expect(isCanvasMediaCandidate(node, node.id, ["image"])).toBe(false);
  expect(isCanvasMediaCandidate(node, "subject-node", ["audio"])).toBe(false);
  expect(
    isCanvasMediaCandidate(
      { ...node, serviceData: undefined },
      "subject-node",
      ["image"],
    ),
  ).toBe(false);
  expect(
    isCanvasMediaCandidate(
      { ...node, serviceData: { media_ref: { asset_id: "blob:preview" } } },
      "subject-node",
      ["image"],
    ),
  ).toBe(false);
});

it("允许选取已固定版本的画布图片，拒绝失效、加载中或多结果", () => {
  const file = {
    purpose: "CONTENT",
    fileId: "22222222-2222-4222-8222-222222222222",
    version: "3",
  };
  const selected = {
    ...node,
    serviceData: undefined,
    documentData: { fileReferences: [file] },
  } as unknown as CanvasNodeData;
  expect(isCanvasMediaCandidate(selected, "subject-node", ["image"])).toBe(
    true,
  );
  expect(
    isCanvasMediaCandidate(
      { ...selected, metadata: { status: "loading" } },
      "subject-node",
      ["image"],
    ),
  ).toBe(false);
  expect(
    isCanvasMediaCandidate(
      {
        ...selected,
        documentData: {
          ...selected.documentData!,
          fileReferences: [file, file],
        },
      } as CanvasNodeData,
      "subject-node",
      ["image"],
    ),
  ).toBe(false);
});
