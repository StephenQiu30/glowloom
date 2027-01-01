import { Editor } from "@tiptap/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  ComposerSession,
  composerEditorOptions,
} from "@/components/generation/composer-session";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { ReferenceControls } from "@/components/generation/reference-controls";

import { afterEach, expect, it, jest } from "@jest/globals";

const editors: Editor[] = [];
afterEach(() => {
  cleanup();
  editors.splice(0).forEach((editor) => editor.destroy());
  jest.restoreAllMocks();
});

it.each([
  ["novel.txt", "text/plain"],
  ["novel.md", "text/markdown"],
  ["NOVEL.MD", ""],
])("对话补充%s保留真实文档类型、角色和待上传身份", (fileName, mimeType) => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "conversation/document",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  const session = new ComposerSession(editor);
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
      home
      allowDocuments
    />,
  );
  const input = screen.getByLabelText("上传参考文件");
  expect(input.getAttribute("accept")).toContain(".txt,.docx");
  fireEvent.change(input, {
    target: {
      files: [new File(["# 完整小说正文"], fileName, { type: mimeType })],
    },
  });
  expect(session.snapshot().draft.references).toEqual([
    expect.objectContaining({
      mediaKind: "document",
      role: "reference_document",
      source: expect.objectContaining({ kind: "pending_upload" }),
    }),
  ]);
});

it("普通生成入口继续拒绝文档，不因对话能力扩展而放宽", () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "generation/no-document",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  const session = new ComposerSession(editor);
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
    />,
  );
  const input = screen.getByLabelText("上传参考文件");
  expect(input.getAttribute("accept")).not.toContain(".txt");
  fireEvent.change(input, {
    target: {
      files: [new File(["正文"], "novel.txt", { type: "text/plain" })],
    },
  });
  expect(session.snapshot().draft.references).toHaveLength(0);
});

it("Agent紧凑参考菜单提供小说文档而不显示未接入的音频", async () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "assistant/doc-menu",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  const session = new ComposerSession(editor);
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
      assistant
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "从本地、画布或资产库添加" }),
  );
  fireEvent.click(
    await screen.findByRole("option", { name: "从参考素材添加" }),
  );
  expect(await screen.findByRole("option", { name: "小说文档" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "音频" })).toBeNull();
});

it("窄屏鼠标经过分类不重排，点击仅展开候选并保留@正文", async () => {
  const media = window.matchMedia("(max-width: 639px)");
  jest.spyOn(window, "matchMedia").mockReturnValue({ ...media, matches: true });
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "mention/narrow",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  const session = new ComposerSession(editor);
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
    />,
  );
  act(() => {
    editor.commands.insertContent("@");
  });
  const image = await screen.findByRole("option", { name: "图片" });
  fireEvent.pointerMove(image, { pointerType: "mouse" });
  expect(image.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(image);
  expect(await screen.findByText("暂无相关节点")).toBeTruthy();
  expect(screen.getByRole("option", { name: "主体" })).toBeTruthy();
  expect(editor.getText()).toBe("@");
});

it("悬停分类展开独立空态子菜单，一级菜单保持可见", async () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "mention/empty",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  const session = new ComposerSession(editor);
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
    />,
  );
  act(() => {
    editor.commands.insertContent("@");
  });
  fireEvent.pointerMove(await screen.findByRole("option", { name: "主体" }), {
    pointerType: "mouse",
  });
  expect(await screen.findByText("暂无相关节点")).toBeTruthy();
  expect(
    screen.getByRole("option", { name: "主体" }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.getByRole("option", { name: "图片" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
  fireEvent.keyDown(editor.view.dom, { key: "ArrowLeft" });
  expect(await screen.findByRole("option", { name: "图片" })).toBeTruthy();
  expect(editor.getText()).toBe("@");
});

it("输入@后方向键先选分类再选参考，Enter替换触发文本且只插入一次", async () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "mention/keyboard",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  document.body.appendChild(editor.view.dom);
  const session = new ComposerSession(editor);
  session.insertReference(
    {
      id: "reference-image",
      bindingGeneration: 1,
      order: 0,
      mediaKind: "image",
      role: "reference_image",
      source: { kind: "media", sourceId: "asset", sourceVersion: "1" },
    },
    false,
  );
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
    />,
  );
  act(() => {
    editor.commands.insertContent("保留正文 @");
  });
  await screen.findByRole("option", { name: "图片" });
  fireEvent.keyDown(editor.view.dom, { key: "ArrowDown" });
  fireEvent.keyDown(editor.view.dom, { key: "Enter" });
  await screen.findByRole("option", { name: "图片1" });
  fireEvent.keyDown(editor.view.dom, { key: "Enter", keyCode: 229 });
  expect(editor.getText()).toBe("保留正文 @");
  expect(screen.getByRole("option", { name: "图片1" })).toBeTruthy();
  fireEvent.keyDown(editor.view.dom, { key: "ArrowDown" });
  fireEvent.keyDown(editor.view.dom, { key: "Enter" });
  await waitFor(() => expect(editor.getText()).toBe("保留正文 图片1"));
  expect(
    editor.view.dom.querySelectorAll("[data-prompt-reference]"),
  ).toHaveLength(1);
  expect(session.snapshot().draft.references).toHaveLength(1);
  expect(screen.queryByRole("dialog", { name: "引用候选" })).toBeNull();
  editor.view.dom.remove();
});

it("对话快捷入口不写入占位符，已绑定的图片可见且说明受限，切换后复用同一份参考", async () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "conversation/bound",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  document.body.appendChild(editor.view.dom);
  const session = new ComposerSession(editor);
  editor.commands.insertContent("保留主角");
  session.insertReference(
    {
      id: "bound",
      bindingGeneration: 1,
      order: 0,
      mediaKind: "image",
      role: "reference_image",
      source: { kind: "media", sourceId: "image", sourceVersion: "1" },
    },
    false,
  );
  const draft = session.snapshot().draft;
  const removalRef: { current: ((id: string) => void) | null } = {
    current: null,
  };
  const controls = (capacity: number) => (
    <ReferenceControls
      removalRef={removalRef}
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      compact
      home
      planning
      allowDocuments
      authorized
      model={
        {
          input_roles: ["prompt", "reference_image"],
          current_version: {
            limits: {
              roles: {
                reference_image: { types: ["image"], max_count: capacity },
              },
            },
          },
        } as API.ModelResponse
      }
    />
  );
  const view = render(controls(0));
  expect(
    screen.getByLabelText("上传参考文件").getAttribute("accept"),
  ).not.toContain("audio");
  act(() => session.openReferenceMenu());
  expect(await screen.findByText("本次参考")).toBeTruthy();
  expect(screen.getByText(/无法读取图片/)).toBeTruthy();
  expect(screen.getByRole("option", { name: /图片1/ })).toBeTruthy();
  fireEvent.keyDown(editor.view.dom, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "引用候选" })).toBeNull(),
  );
  expect(session.snapshot().draft).toEqual(draft);
  view.rerender(controls(3));
  act(() => {
    editor.commands.insertContent("@");
  });
  fireEvent.click(await screen.findByRole("option", { name: "图片1" }));
  await waitFor(() => expect(editor.getText()).toBe("保留主角图片1"));
  expect(session.snapshot().draft.references).toEqual(draft.references);
  view.rerender(controls(0));
  act(() => removalRef.current!("bound"));
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  expect(editor.getText()).toBe("保留主角图片1");
  act(() => removalRef.current!("bound"));
  fireEvent.click(
    await screen.findByRole("button", { name: "移除参考及标签" }),
  );
  expect(editor.getText()).toBe("保留主角");
  expect(session.snapshot().draft.references).toEqual([]);
  editor.view.dom.remove();
});

it("纯文本模型的 @ 菜单隐藏主体和媒体分类", async () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "mention/text-only",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  const session = new ComposerSession(editor);
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      model={{ input_roles: ["prompt"] }}
      compact
    />,
  );
  act(() => {
    editor.commands.insertContent("@");
  });
  expect(await screen.findByText("暂无可用参考")).toBeTruthy();
  for (const name of ["主体", "图片", "视频", "音频", "添加主体"]) {
    expect(screen.queryByRole("option", { name })).toBeNull();
  }
  expect(editor.getText()).toBe("@");
});

it("首页加号直接选择文件并插入正文，不重复堆叠，上传仍需确认", async () => {
  jest.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-preview");
  jest.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "home/direct",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  document.body.appendChild(editor.view.dom);
  const session = new ComposerSession(editor);
  const tree = () => (
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      authorized
      compact
      home
    />
  );
  const { rerender } = render(tree());
  const input = screen.getByLabelText("上传参考文件");
  const picker = jest.spyOn(input, "click");
  fireEvent.click(screen.getByRole("button", { name: "添加参考" }));
  expect(picker).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: "添加参考素材" })).toBeNull();
  fireEvent.change(input, {
    target: {
      files: [new File(["photo"], "海边.jpg", { type: "image/jpeg" })],
    },
  });
  rerender(tree());
  expect(
    editor.view.dom.querySelector("[data-reference-slot]")?.textContent,
  ).toBe("海边.jpg");
  expect(screen.queryByRole("button", { name: /展开参考/ })).toBeNull();
  expect(screen.getByRole("button", { name: "添加参考" })).toBeTruthy();
  expect(
    await screen.findByRole("button", { name: "上传文件" }),
  ).toHaveProperty("disabled", true);
  const file = document.querySelector('[data-slot="composer-attachment"]');
  expect(file?.getAttribute("data-state")).toBe("pending");
  expect(file?.textContent).toContain("海边.jpg");
  fireEvent.click(
    screen.getByRole("checkbox", { name: "我已确认这些素材可以用于本次创作" }),
  );
  expect(screen.getByRole("button", { name: "上传文件" })).toHaveProperty(
    "disabled",
    false,
  );
  editor.view.dom.remove();
});

it("从工具栏展开全部分集，选集只插入光标位置，不改素材绑定", async () => {
  const editor = new Editor(
    composerEditorOptions({
      contextKey: "drama/dialog",
      replicaId: "test",
      draft: emptyPromptDraft(),
    }),
  );
  editors.push(editor);
  document.body.appendChild(editor.view.dom);
  const session = new ComposerSession(editor);
  editor.commands.insertContent("核对");
  const episodes = [
    { id: "a", text: "第 1 集" },
    { id: "b", text: "第 2 集" },
  ];
  render(
    <ReferenceControls
      session={session}
      draft={session.snapshot().draft}
      projectID="project"
      planning
      compact
      home
      inline
      authorized
      allowDocuments
      textMentions={() => ({
        heading: "剧本正文",
        items: [episodes[0]!],
        more: { label: "全部 2 集", items: () => episodes },
      })}
    />,
  );
  expect(screen.getAllByRole("button", { name: "添加参考" })).toHaveLength(1);
  act(() => session.openReferenceMenu());
  expect(await screen.findByRole("option", { name: "第 1 集" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "第 2 集" })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "全部 2 集" }));
  expect(editor.getText()).toBe("核对");
  fireEvent.click(await screen.findByRole("option", { name: "第 2 集" }));
  await waitFor(() => expect(editor.getText().trim()).toBe("核对第 2 集"));
  expect(session.snapshot().draft.references).toEqual([]);
});
