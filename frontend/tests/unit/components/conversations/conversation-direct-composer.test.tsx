import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";

import { ConversationDirectComposer } from "@/components/conversations/conversation-direct-composer";
import { emptyPromptDraft } from "@/components/generation/prompt-document";

afterEach(cleanup);

function prepare(type: "avatar" | "motion" | "audio", mode?: string) {
  const choose = jest.fn();
  const change = jest.fn();
  render(
    <ConversationDirectComposer
      type={type}
      contextKey={type}
      project={null}
      draft={mode ? { ...emptyPromptDraft(), mode } : undefined}
      onDraftReady={() => {}}
      onChange={change}
      onCloseGuard={() => {}}
      onLock={() => {}}
      onChooseProject={choose}
      typeControl={null}
    />,
  );
  return { choose, change };
}

it("动作模仿仅显示角色图片和动作视频输入", () => {
  const { choose } = prepare("motion");
  fireEvent.click(screen.getByRole("button", { name: "角色图片" }));
  fireEvent.click(screen.getByRole("button", { name: "动作视频" }));
  expect(choose).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("数字人分别输入角色图片、讲话音频和可选动作", () => {
  prepare("avatar");
  expect(screen.getByRole("button", { name: "角色图片" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "讲话音频" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "文本驱动" })).toBeTruthy();
  expect(screen.getByLabelText("提示词").getAttribute("aria-placeholder")).toBe(
    "描述表情、姿态与动作（可选）。",
  );
});

it("文本朗读进入配音设置可选择全能配音，保留正文并且不发送", async () => {
  const { choose, change } = prepare("audio", "text2audio");
  expect(screen.queryByRole("button", { name: "上传参考" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "配音设置" }));
  fireEvent.click(await screen.findByRole("radio", { name: "全能配音" }));
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "omni_audio",
      document: emptyPromptDraft().document,
    }),
  );
  expect(choose).not.toHaveBeenCalled();
});

it("直接模式欢迎示例只在原有草稿后追加一次，保留参数且不提交", async () => {
  const register =
    jest.fn<(apply: ((prompt: string) => void) | null) => void>();
  const choose = jest.fn();
  const change = jest.fn();
  const draft = emptyPromptDraft();
  draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "我的描述" }] },
  ];
  draft.params = { output_count: 3 };
  render(
    <ConversationDirectComposer
      type="image"
      project={null}
      contextKey="image"
      draft={draft}
      onChange={change}
      onDraftReady={() => {}}
      onCloseGuard={() => {}}
      onLock={() => {}}
      onApplyExampleReady={register}
      onChooseProject={choose}
      typeControl={null}
    />,
  );
  await waitFor(() =>
    expect(register).toHaveBeenCalledWith(expect.any(Function)),
  );
  const apply = register.mock.calls.at(-1)![0]!;
  act(() => {
    apply("山川倒映在海面上");
    apply("山川倒映在海面上");
  });
  const editor = screen.getByLabelText("提示词");
  expect([...editor.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
    "我的描述",
    "山川倒映在海面上",
  ]);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({ params: { output_count: 3 } }),
  );
  expect(choose).not.toHaveBeenCalled();
});
