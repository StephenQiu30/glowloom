import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasDocumentIntegration } from "@/components/canvas-editor/types/canvas-document-integration.ts";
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
const generation: CanvasDocumentIntegration["generation"] = {
  ready: true,
  runs: [],
  submitting: [],
  generate: mockFn(),
  refresh: mockFn(),
};
it("未注入正式生成服务时即使选了模型也禁用，明确说明原因", () => {
  const submit = mockFn();
  render(
    <CanvasDocumentNodePanel
      node={node}
      onChange={mockFn()}
      onClose={mockFn()}
      onGenerate={submit}
    />,
  );
  const button = screen.getByRole("button", { name: "生成" });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("status").textContent).toContain("生成服务尚未接入");
  fireEvent.click(button);
  expect(submit).not.toHaveBeenCalled();
});
it("就绪服务只允许有效提示词提交，空格不能触发任务", () => {
  const submit = mockFn();
  const view = render(
    <CanvasDocumentNodePanel
      node={{ ...node, metadata: { prompt: "   " } }}
      generation={generation}
      onChange={mockFn()}
      onClose={mockFn()}
      onGenerate={submit}
    />,
  );
  expect(
    screen.getByRole("button", { name: "生成" }).hasAttribute("disabled"),
  ).toBe(true);
  view.rerender(
    <CanvasDocumentNodePanel
      node={node}
      generation={generation}
      onChange={mockFn()}
      onClose={mockFn()}
      onGenerate={submit}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "生成" }));
  expect(submit).toHaveBeenCalledTimes(1);
});
