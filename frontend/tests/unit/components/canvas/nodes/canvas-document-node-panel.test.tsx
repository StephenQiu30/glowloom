import { cleanup, render, screen } from "@testing-library/react";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

jest.doMock("@/components/canvas/runtime/hooks/use-copy-text", () => ({
  useCopyText: () => mockFn(),
}));

jest.doMock(
  "@/components/canvas-editor/parameters/canvas-model-select.tsx",
  () => ({
    CanvasModelSelect: () => null,
  }),
);

jest.doMock(
  "@/components/canvas-editor/parameters/canvas-generation-parameters.tsx",
  () => ({
    CanvasGenerationParameters: () => null,
  }),
);

jest.doMock(
  "@/components/canvas-editor/hooks/use-canvas-reference-previews.ts",
  () => ({
    useCanvasReferencePreviews: () => ({ references: [] }),
  }),
);

jest.doMock(
  "@/components/canvas-editor/nodes/canvas-node-reference-bar.tsx",
  () => ({
    CanvasNodeReferenceBar: () => null,
  }),
);

jest.doMock(
  "@/components/canvas-editor/runtime/components/editor/rich-text/rich-text-input.tsx",
  () => ({ RichTextInput: () => <div>提示词编辑器</div> }),
);

const { CanvasDocumentNodePanel } =
  require("@/components/canvas-editor/nodes/canvas-document-node-panel.tsx") as typeof import("@/components/canvas-editor/nodes/canvas-document-node-panel.tsx");

afterEach(cleanup);
const node: CanvasNodeData = {
  id: "node",
  type: "image",
  title: "图片 1",
  position: { x: 0, y: 0 },
  width: 320,
  height: 320,
  metadata: { prompt: "一片森林" },
  documentData: {
    id: "node",
    type: "image",
    nodeTypeVersion: 1,
    title: "图片 1",
    position: { x: 0, y: 0 },
    width: 320,
    height: 320,
    zIndex: 1,
    parameters: {
      modelSelection: { connectionId: "connection", modelId: "model" },
    },
  },
};
it("allows editing the document without exposing retired generation controls", () => {
  render(
    <CanvasDocumentNodePanel
      node={node}
      onChange={() => {}}
      onClose={() => {}}
    />,
  );
  expect(screen.queryByRole("button", { name: "生成" })).toBeNull();
});
