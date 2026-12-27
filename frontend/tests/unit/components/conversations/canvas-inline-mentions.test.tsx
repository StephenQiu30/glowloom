import { Editor } from "@tiptap/core";
import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { ConversationComposer } from "@/components/conversations/conversation-composer";
import { continueSceneDraft } from "@/components/conversations/scene-controls";
import type { ConversationController } from "@/components/conversations/use-conversation";
import {
  ComposerSession,
  composerEditorOptions,
} from "@/components/generation/composer-session";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { ReferenceControls } from "@/components/generation/reference-controls";
import { CanvasReferenceChips } from "@/components/conversations/canvas-reference-chips";
import { useCanvasDraftReferences } from "@/components/conversations/use-canvas-draft-references";
import { prepareCanvasMentions } from "@/components/conversations/canvas-mentions";
import type { CanvasMentionContext } from "@/components/generation/reference-source";

const canvas = {
  canvasID: "room",
  revision: "1",
  commitSeq: "2",
  synced: true,
  nodes: [
    { id: "v", title: "视频 1", kind: "视频", version: "1" },
    { id: "t", title: "文本 1", kind: "文本", version: "2" },
    { id: "i", title: "图片 1", kind: "图片", version: "3" },
  ],
};
let editor: Editor;
afterEach(() => {
  cleanup();
  editor?.destroy();
});
it.each([true, false])(
  "历史会话先于画布连接时，续写复用原编辑器并保留行内引用（短剧 %s）",
  async (drama) => {
    const send = jest.fn();
    const controller = {
      draft: emptyPromptDraft(),
      phase: "idle",
      canSend: false,
      models: [],
      skills: [],
      settings: { skills: [] },
      refreshSkillCatalog: jest.fn(),
      changeDraft: jest.fn(),
      changeSettings: jest.fn(),
      clearQuote: jest.fn(),
      send,
    } as unknown as ConversationController;
    const composer = () => (
      <ConversationComposer
        conversation={{ ...controller }}
        contextKey="restored"
        panel={drama ? true : "canvas"}
        drama={drama}
        projectID="project"
        authorized
        onChooseProject={() => {}}
      />
    );
    const view = render(composer());
    const input = await screen.findByRole("textbox", { name: "对话创作输入" });
    expect(input.querySelector("[data-prompt-reference]")).toBeNull();
    controller.canvasMentions = canvas;
    view.rerender(composer());
    controller.draft = continueSceneDraft(
      controller.draft,
      canvas.canvasID,
      canvas.nodes[1]!,
    );
    view.rerender(composer());
    await waitFor(() =>
      expect(input.querySelector(".canvas-inline-mention")?.textContent).toBe(
        "文本 1",
      ),
    );
    expect(input.textContent).toContain("在这份稿件的末尾续写");
    controller.canvasMentions = undefined;
    view.rerender(composer());
    expect(screen.getByRole("textbox", { name: "对话创作输入" })).toBe(input);
    expect(input.querySelector(".canvas-inline-mention")).toBeTruthy();
    expect(prepareCanvasMentions(controller.draft).error).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  },
);

function setup(
  ids: string[],
  selectedSkill = "",
  source: CanvasMentionContext = canvas,
) {
  editor = new Editor(
    composerEditorOptions({
      contextKey: "conversation/canvas",
      replicaId: "test",
      draft: emptyPromptDraft(),
      canvasNodeMentions: true,
    }),
  );
  document.body.appendChild(editor.view.dom);
  const session = new ComposerSession(editor);
  function Draft({ selection }: { selection: string[] }) {
    const [skill, setSkill] = useState(selectedSkill);
    const draft = session.snapshot().draft;
    const references = useCanvasDraftReferences(
      "owner",
      selection,
      source,
      {},
    )!;
    return (
      <>
        {(references.nodes.length > 0 || skill) && (
          <CanvasReferenceChips
            editor={editor}
            references={references}
            disabled={false}
            onRemoveSkill={skill ? () => setSkill("") : undefined}
          >
            {skill}
          </CanvasReferenceChips>
        )}
        <ReferenceControls
          session={session}
          draft={draft}
          authorized
          extraCanvasNodes={references.nodes}
          canvasMentions={source}
          projectID="project"
          compact
          home
          model={{ input_roles: [] }}
        />
      </>
    );
  }
  const view = render(<Draft selection={ids} />);
  return {
    session,
    select: (selection: string[]) =>
      view.rerender(<Draft selection={selection} />),
  };
}

it("一键退格只移除最后的行内技能，输入法和节点引用不受影响", () => {
  const { session } = setup(["i"], "角色四视图");
  const line = editor.view.dom.querySelector("p")!;
  expect(line.textContent).toBe("图片 1角色四视图");
  fireEvent.keyDown(editor.view.dom, { key: "Backspace", isComposing: true });
  expect(line.textContent).toBe("图片 1角色四视图");
  fireEvent.keyDown(editor.view.dom, { key: "Backspace" });
  expect(line.textContent).toBe("图片 1");
  expect(
    session.snapshot().draft.document.content[0]?.content ?? [],
  ).toHaveLength(0);
  fireEvent.keyDown(editor.view.dom, { key: "Backspace" });
  expect(line.textContent).toBe("");
});

it("在编辑器首行展示当前节点，切换选区不改正文和撤销历史，退格只移除本条引用", async () => {
  const { session, select } = setup(["v"]);
  const line = editor.view.dom.querySelector("p")!;
  expect(
    within(line)
      .getByRole("button", { name: "画布引用：视频 1" })
      .querySelector("svg"),
  ).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText("审阅画布选区")).toBeNull();
  expect(screen.queryByRole("button", { name: /移除画布引用/ })).toBeNull();
  expect(
    session.snapshot().draft.document.content[0]?.content ?? [],
  ).toHaveLength(0);
  select(["t", "i"]);
  expect(line.textContent).toBe("文本 1图片 1");
  fireEvent.keyDown(editor.view.dom, { key: "Backspace", isComposing: true });
  expect(line.textContent).toBe("文本 1图片 1");
  fireEvent.keyDown(editor.view.dom, { key: "Backspace" });
  expect(line.textContent).toBe("文本 1");
  expect(editor.getText()).toBe("");
  act(() => {
    editor.commands.insertContent("保留正文");
  });
  expect(line.textContent).toBe("文本 1保留正文");
  select([]);
  expect(line.textContent).toBe("保留正文");
  expect(editor.getText()).toBe("保留正文");
});
it("分镜分类依据节点元数据，引用只固定选中的节点与版本", async () => {
  const shot = {
    id: "b",
    title: "守塔人",
    kind: "文本",
    version: "2",
    textNode: true,
    shotNumber: 2,
  };
  const context = {
    ...canvas,
    nodes: [
      ...canvas.nodes,
      { id: "other", title: "分镜 · 同名普通文本", kind: "文本", version: "1" },
      shot,
    ],
  };
  const { session } = setup([], "", context);
  act(() => {
    editor.commands.insertContent("@");
  });
  const menu = await screen.findByLabelText("引用候选");
  fireEvent.click(within(menu).getByRole("option", { name: "分镜" }));
  const group = await screen.findByRole("dialog", { name: "分镜引用候选" });
  expect(within(group).getAllByRole("option")).toHaveLength(1);
  fireEvent.click(within(group).getByRole("option", { name: /守塔人/ }));
  await waitFor(() => expect(screen.queryByLabelText("引用候选")).toBeNull());
  const draft = session.snapshot().draft;
  expect(prepareCanvasMentions(draft, context).pin?.node_ids).toEqual(["b"]);
  expect(
    prepareCanvasMentions(draft, {
      ...context,
      nodes: [{ ...shot, version: "3" }],
    }).error,
  ).toContain("已变化");
});
it("正文可再次 @ 同一节点，区分类型和节点，提交时只固定一次身份", async () => {
  const { session, select } = setup(["v"]);
  act(() => {
    editor.commands.insertContent("@");
  });
  const menu = await screen.findByLabelText("引用候选");
  expect(
    within(menu).getByText("输入“@”引用素材", {
      selector: "[cmdk-group-heading]",
    }),
  ).toBeTruthy();
  expect(within(menu).getByText("添加参考")).toBeTruthy();
  for (const label of ["视频", "图片", "音频", "文本", "主体"])
    expect(within(menu).getByRole("option", { name: label })).toBeTruthy();
  expect(
    within(menu).getByRole("option", { name: "视频 1" }).querySelector("svg"),
  ).toBeTruthy();
  fireEvent.keyDown(editor.view.dom, { key: "Enter" });
  await waitFor(() => expect(screen.queryByLabelText("引用候选")).toBeNull());
  select(["v"]);
  const line = editor.view.dom.querySelector("p")!;
  expect(line.textContent).toBe("视频 1视频 1");
  expect(line.querySelectorAll("svg")).toHaveLength(2);
  const draft = session.snapshot().draft;
  expect(
    prepareCanvasMentions(draft, canvas, [canvas.nodes[0]!]).pin?.node_ids,
  ).toEqual(["v"]);
  expect(draft.document.content[0]?.content?.[0]).toMatchObject({
    type: "canvasNode",
    attrs: { nodeID: "v", version: "1" },
  });
  select([]);
  expect(editor.getText()).toBe("@视频 1");
  expect(line.textContent).toBe("视频 1");
});
it("光标留在正文时，方向键也能进出引用分类并插入节点", async () => {
  setup(["i"]);
  act(() => {
    editor.commands.insertContent("@");
  });
  const menu = await screen.findByRole("dialog", { name: "引用候选" });
  expect(
    within(menu)
      .getByRole("option", { name: "图片 1" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  const move = (key: string) => fireEvent.keyDown(editor.view.dom, { key });
  for (let i = 0; i < 7; i++) move("ArrowDown");
  expect(
    within(menu)
      .getByRole("option", { name: "文本" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  move("ArrowRight");
  expect(
    await screen.findByRole("dialog", { name: "文本引用候选" }),
  ).toBeTruthy();
  move("ArrowLeft");
  expect(screen.queryByRole("dialog", { name: "文本引用候选" })).toBeNull();
  move("ArrowRight");
  await screen.findByRole("dialog", { name: "文本引用候选" });
  move("Enter");
  await waitFor(() => expect(editor.getText()).toBe("@文本 1"));
});

it("按类型选择画布节点，保留正文和当前版本，不放宽规划模型附件权限", async () => {
  const { session } = setup([]);
  act(() => {
    editor.commands.insertContent("对照 @");
  });
  fireEvent.click(await screen.findByRole("option", { name: "文本" }));
  const menu = await screen.findByLabelText("文本引用候选", {
    selector: '[data-slot="popover-content"]',
  });
  expect(within(menu).queryByText("图片 1")).toBeNull();
  fireEvent.click(within(menu).getByRole("option", { name: "文本 1" }));
  expect(editor.getText()).toBe("对照 @文本 1");
  expect(session.snapshot().draft.references).toHaveLength(0);
});

it("引用候选按首行选区顺序置顶，其余节点保留画布顺序", async () => {
  setup(["i", "t"]);
  act(() => {
    editor.commands.insertContent("@");
  });
  const menu = await screen.findByLabelText("引用候选");
  expect(
    within(menu)
      .getAllByRole("option")
      .slice(0, 3)
      .map((option) => option.textContent),
  ).toEqual(["图片 1", "文本 1", "视频 1"]);
});
