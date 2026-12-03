import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import type { ReactNode } from "react";

jest.doMock("@/components/conversations/conversation-context", () => ({
  ConversationProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.doMock("@/components/conversations/conversation-workspace", () => ({
  ConversationWorkspace: ({
    onUseReply,
    useReplyLabel,
  }: {
    onUseReply: (text: string) => void;
    useReplyLabel: string;
  }) => (
    <button onClick={() => onUseReply("渡口全景\n缓慢推镜")}>
      {useReplyLabel}
    </button>
  ),
}));
const { CanvasPromptSkillDialog } =
  require("@/components/canvas-editor/nodes/canvas-prompt-skill-dialog") as typeof import("@/components/canvas-editor/nodes/canvas-prompt-skill-dialog");
afterEach(cleanup);

it("采用回复只替换文字，并保留素材绑定、模型和节点参数", () => {
  const source = emptyPromptDraft();
  source.modelVersion = "video-v1";
  source.mode = "image2video";
  source.params = { duration: 5 };
  const mention = {
    type: "reference" as const,
    attrs: { referenceId: "first-frame" },
  };
  source.references = [
    {
      id: "first-frame",
      source: { kind: "media", sourceId: "asset", sourceVersion: "1" },
      bindingGeneration: 1,
      mediaKind: "image",
      role: "reference_image",
      order: 0,
    },
  ];
  source.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "原需求" }, mention] },
  ];
  const onApply = jest.fn();
  render(
    <CanvasPromptSkillDialog
      ownerKey="actor/scope"
      projectID="project"
      canvasID="canvas"
      kind="video"
      source={source}
      writable
      onApply={onApply}
      onClose={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "采用为视频提示词" }));
  expect(onApply).toHaveBeenCalledWith({
    ...source,
    document: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "渡口全景" }] },
        { type: "paragraph", content: [{ type: "text", text: "缓慢推镜" }] },
        { type: "paragraph", content: [mention] },
      ],
    },
  });
  expect(source.document.content[0]?.content?.[0]).toEqual({
    type: "text",
    text: "原需求",
  });
});
