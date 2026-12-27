import { cleanup, render, waitFor } from "@testing-library/react";
import { PromptEditor } from "@/components/generation/prompt-editor";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { ComposerSession } from "@/components/generation/composer-session";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

afterEach(cleanup);
it.each([false, true])(
  "回填选择后追加换行不会在正文上重新显示占位提示（自定义提示 %s）",
  async (custom) => {
    const onReady = jest.fn<(s: ComposerSession) => void>();
    render(
      <PromptEditor
        contextKey="u/p/choices"
        replicaId="choice-reply"
        draft={emptyPromptDraft()}
        onReady={onReady}
        placeholder="输入想法"
        placeholderContent={custom ? <button>选择技能</button> : undefined}
      />,
    );
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    const { editor } = onReady.mock.calls[0]![0];
    const empty = () => editor.view.dom.getAttribute("data-editor-empty");
    expect(empty()).toBe("true");
    editor.commands.insertContent("随身物件：开盘磁带");
    expect(empty()).toBe("false");
    editor.commands.setHardBreak();
    editor.commands.insertContent("请写一份定妆稿");
    expect(editor.view.dom.querySelectorAll("p > br")).toHaveLength(1);
    expect(empty()).toBe("false");
    editor.commands.clearContent();
    expect(empty()).toBe("true");
  },
);
it("呈现属性更新保留同一编辑会话、正文与可访问名称", async () => {
  const onReady = jest.fn<(s: ComposerSession) => void>();
  const props = {
    contextKey: "u/p/presentation",
    replicaId: "presentation",
    draft: emptyPromptDraft(),
    onReady,
  };
  const { rerender } = render(
    <PromptEditor
      {...props}
      placeholder="输入图片需求"
      className="min-h-16 outline-none"
    />,
  );
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const session = onReady.mock.calls[0][0];
  expect(session.editor.view.dom.getAttribute("data-placeholder")).toBe(
    "输入图片需求",
  );
  expect(session.editor.view.dom.hasAttribute("data-slot")).toBe(false);
  expect(session.editor.view.dom.classList.contains("prompt-editor")).toBe(
    true,
  );
  expect(session.editor.view.dom.getAttribute("aria-label")).toBe("创作提示词");
  session.editor.commands.insertContent("已输入正文");
  rerender(
    <PromptEditor
      {...props}
      placeholder="输入视频需求"
      className="min-h-24 outline-none"
    />,
  );
  await waitFor(() =>
    expect(session.editor.view.dom.getAttribute("data-placeholder")).toBe(
      "输入视频需求",
    ),
  );
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(session.editor.getText()).toBe("已输入正文");
});
it("同对象重渲染不以 seed 重置正文、模式或历史；换对象销毁旧会话", async () => {
  const onReady = jest.fn<(s: ComposerSession) => void>();
  const onDispose = mockFn();
  const props = {
    contextKey: "u/p/d1",
    replicaId: "instance-a",
    draft: emptyPromptDraft(),
    onReady,
    onDispose,
  };
  const { rerender, unmount } = render(<PromptEditor {...props} />);
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const session = onReady.mock.calls[0][0];
  session.editor.commands.insertContent("保留正文");
  session.resolveModeSelection(
    session.beginModeSelection({ mode: "omni", modelVersion: "m1" }),
  );
  rerender(
    <PromptEditor {...props} draft={{ ...emptyPromptDraft(), mode: "text" }} />,
  );
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(session.snapshot().draft.mode).toBe("omni");
  expect(session.editor.getText()).toBe("保留正文");
  const request = session.beginModeSelection({
    mode: "old-target",
    modelVersion: "m1",
  });
  rerender(
    <PromptEditor {...props} contextKey="u/p/d2" replicaId="instance-b" />,
  );
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
  expect(session.editor.isDestroyed).toBe(true);
  expect(session.resolveModeSelection(request)).toBe(false);
  expect(onReady.mock.calls[1][0].snapshot().draft).toEqual(emptyPromptDraft());
  unmount();
  await waitFor(() => expect(onDispose).toHaveBeenCalledTimes(2));
});

it("同实例更新保存回调时使用新回调，不重建正文", async () => {
  const onReady = jest.fn<(s: ComposerSession) => void>();
  const oldSave = mockFn(),
    newSave = mockFn();
  const props = {
    contextKey: "u/p/d",
    replicaId: "callback-test",
    draft: emptyPromptDraft(),
    onReady,
  };
  const { rerender } = render(
    <PromptEditor {...props} onRequestSave={oldSave} />,
  );
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const s = onReady.mock.calls[0][0];
  s.editor.commands.insertContent("保存最新正文");
  rerender(<PromptEditor {...props} onRequestSave={newSave} />);
  s.editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(oldSave).not.toHaveBeenCalled();
  expect(newSave).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(newSave.mock.calls[0][0])).toContain("保存最新正文");
  expect(onReady).toHaveBeenCalledTimes(1);
});

it("在中文或空格后的光标处打开技能，保留已有文本和路径中的斜杠", async () => {
  const onReady = jest.fn<(s: ComposerSession) => void>();
  const onSkillShortcut = mockFn();
  render(
    <PromptEditor
      contextKey="project/agent"
      replicaId="slash"
      draft={emptyPromptDraft()}
      onReady={onReady}
      onSkillShortcut={onSkillShortcut}
    />,
  );
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const { editor } = onReady.mock.calls[0][0];
  const press = (init: KeyboardEventInit = {}) => {
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "/",
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  };
  editor.commands.insertContent("请写分镜");
  press({ isComposing: true });
  expect(onSkillShortcut).not.toHaveBeenCalled();
  press();
  expect(onSkillShortcut).toHaveBeenCalledTimes(1);
  expect(editor.getText()).toBe("请写分镜");
  editor.commands.insertContent(" https://example.com");
  press();
  expect(onSkillShortcut).toHaveBeenCalledTimes(1);
  editor.commands.insertContent(" ");
  press();
  expect(onSkillShortcut).toHaveBeenCalledTimes(2);
});
