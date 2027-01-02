import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ConversationController } from "@/components/conversations/use-conversation";
import { useCanvasDraftReferences } from "@/components/conversations/use-canvas-draft-references";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

jest.doMock("@/components/generation/prompt-editor", () => ({
  PromptEditor: ({ onRequestSubmit }: { onRequestSubmit: () => void }) => (
    <button onClick={onRequestSubmit}>模拟键盘提交</button>
  ),
}));

jest.doMock("@/lib/project-model-catalog", () => ({
  readProjectModelCatalog: async () => [],
}));

const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { ConversationComposer } =
  require("@/components/conversations/conversation-composer") as typeof import("@/components/conversations/conversation-composer");

afterEach(cleanup);
function controller(active = false) {
  return {
    draft: emptyPromptDraft(),
    phase: "idle",
    active,
    stopping: false,
    canSend: !active,
    models: [],
    skills: [],
    refreshSkillCatalog: mockFn(),
    settings: { skills: [] },
    quote: null,
    changeDraft: mockFn(),
    changeSettings: mockFn(),
    clearQuote: mockFn(),
    send: mockFn(),
    stop: mockFn(),
  } as unknown as ConversationController;
}
it("普通会话直接展示不兼容原因，只在确认切换后改变模型，不清空草稿或请求估价", () => {
  const value = controller();
  value.draft.references = [
    {
      id: "ref",
      bindingGeneration: 1,
      order: 0,
      mediaKind: "image",
      role: "reference_image",
      source: { kind: "media", sourceId: "image", sourceVersion: "1" },
    },
  ];
  value.model = {
    key: "text",
    capability: "text.generate",
    available: true,
    mode_availability: [{ mode: "text_to_text", available: true }],
    current_price: { id: "price" },
    current_version: { id: "text" },
  } as API.ModelResponse;
  value.models = [
    value.model,
    {
      ...value.model,
      key: "vision",
      input_roles: ["reference_image"],
      current_version: {
        id: "vision",
        limits: {
          roles: { reference_image: { types: ["image"], max_count: 2 } },
        },
      },
    } as API.ModelResponse,
  ];
  value.canSend = false;
  value.sendReason = "当前对话模型无法读取图片，请更换模型或移除图片。";
  value.referenceProblem = {
    reason: value.sendReason,
    referenceID: "ref",
    alternative: value.models[1],
  };
  render(
    <ConversationComposer
      conversation={value}
      contextKey="thread"
      standalone
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  expect(screen.getByText(value.sendReason).classList.contains("sr-only")).toBe(
    false,
  );
  expect(screen.queryByLabelText("正在估算积分")).toBeNull();
  expect(value.changeSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /切换到 vision/ }));
  expect(value.changeSettings).toHaveBeenCalledWith({
    ...value.settings,
    modelKey: "vision",
  });
  expect(value.changeDraft).not.toHaveBeenCalled();
  expect(value.send).not.toHaveBeenCalled();
});
it("仅选中分镜不估算空对话，输入文字后才估算，清空后停止", () => {
  const value = controller();
  value.model = { current_version: { id: "version" } } as NonNullable<
    ConversationController["model"]
  >;
  value.canvasMentions = {
    canvasID: "canvas",
    revision: "4",
    commitSeq: "3",
    synced: true,
    nodes: [{ id: "shot", title: "第二镜" }],
  };
  value.canvasDraft = renderHook(() =>
    useCanvasDraftReferences("owner", ["shot"], value.canvasMentions, {}),
  ).result.current;
  const composer = () => (
    <ConversationComposer
      conversation={value}
      contextKey="canvas"
      panel="canvas"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />
  );
  const view = render(composer());
  expect(value.canvasDraft?.nodes).toHaveLength(1);
  expect(screen.queryByLabelText("正在估算积分")).toBeNull();
  value.draft = emptyPromptDraft();
  value.draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "调整对白" }] },
  ];
  view.rerender(composer());
  expect(screen.getByLabelText("正在估算积分")).toBeTruthy();
  value.draft = emptyPromptDraft();
  view.rerender(composer());
  expect(screen.queryByLabelText("正在估算积分")).toBeNull();
  expect(value.canvasDraft?.nodes).toHaveLength(1);
  expect(value.send).not.toHaveBeenCalled();
});
it("费用预估只用已核对的引用标签，编辑器保留画布节点，失效引用不报价", () => {
  const value = controller();
  value.model = { current_version: { id: "version" } } as NonNullable<
    ConversationController["model"]
  >;
  value.canvasMentions = {
    canvasID: "canvas",
    revision: "1",
    commitSeq: "1",
    synced: true,
    nodes: [{ id: "shot", title: "守塔人" }],
  };
  const atom = {
    type: "canvasNode" as const,
    attrs: { canvasID: "canvas", nodeID: "shot", title: "守塔人" },
  };
  value.draft.document.content = [{ type: "paragraph", content: [atom] }];
  const composer = () => (
    <ConversationComposer
      conversation={value}
      contextKey="canvas"
      panel="canvas"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />
  );
  const view = render(composer());
  expect(screen.getByLabelText("正在估算积分")).toBeTruthy();
  expect(value.draft.document.content[0].content?.[0]).toBe(atom);
  value.phase = "submitting";
  view.rerender(composer());
  expect(screen.queryByLabelText("正在估算积分")).toBeNull();
  value.phase = "idle";
  view.rerender(composer());
  expect(screen.getByLabelText("正在估算积分")).toBeTruthy();
  value.canvasMentions = { ...value.canvasMentions, nodes: [] };
  view.rerender(composer());
  expect(screen.queryByLabelText("正在估算积分")).toBeNull();
});
it("工作室已在提示栏提供恢复操作时不在输入框重复显示", () => {
  const value = controller();
  value.phase = "unknown";
  value.canSend = false;
  value.canRetrySubmission = false;
  value.refresh = mockFn();
  const composer = (recoveryInNotice: boolean) => (
    <ConversationComposer
      conversation={value}
      contextKey="studio"
      panel
      drama
      recoveryInNotice={recoveryInNotice}
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />
  );
  const view = render(composer(true));
  expect(screen.queryByRole("button", { name: "查看状态" })).toBeNull();
  expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
  value.canRetrySubmission = true;
  view.rerender(composer(true));
  expect(screen.queryByRole("button", { name: "重试发送" })).toBeNull();
  view.rerender(composer(false));
  fireEvent.click(screen.getByRole("button", { name: "重试发送" }));
  expect(value.send).toHaveBeenCalledTimes(1);
});
it("创作空间加载时不误报权限不足，确认拒绝后保留原因", () => {
  const value = controller();
  value.canSend = false;
  value.sendReason = "需要当前创作空间的发送权限";
  const choose = mockFn();
  const composer = (preparing: boolean, projectID = "") => (
    <ConversationComposer
      conversation={value}
      contextKey="new"
      projectID={projectID}
      authorized={false}
      preparingScope={preparing}
      onChooseProject={choose}
    />
  );
  const view = render(composer(true));
  expect(screen.queryByText(value.sendReason)).toBeNull();
  expect(screen.getByText("正在读取创作空间")).toBeTruthy();
  fireEvent.click(screen.getByText("模拟键盘提交"));
  expect(choose).not.toHaveBeenCalled();
  expect(value.send).not.toHaveBeenCalled();
  view.rerender(composer(false));
  expect(screen.queryByText(value.sendReason)).toBeNull();
  view.rerender(composer(false, "project"));
  expect(screen.getByText(value.sendReason)).toBeTruthy();
});

it("shows a blocking reason in a canvas draft without adding instructions to the empty composer", () => {
  const value = controller();
  value.canSend = false;
  value.sendReason = "请选择可用的规划模型";
  const composer = () => (
    <ConversationComposer
      conversation={value}
      contextKey="canvas"
      panel="canvas"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />
  );
  const view = render(composer());
  expect(screen.getByText(value.sendReason).classList.contains("sr-only")).toBe(
    true,
  );
  value.draft.document.content = [
    {
      type: "paragraph",
      content: [{ type: "text", text: "请讨论下一个镜头" }],
    },
  ];
  view.rerender(composer());
  const reason = screen.getByText(value.sendReason);
  expect(reason.classList.contains("sr-only")).toBe(false);
  expect(reason.getAttribute("role")).toBe("status");
  expect(
    screen
      .getByRole("button", { name: "发送" })
      .getAttribute("aria-describedby"),
  ).toBe(reason.id);
  fireEvent.click(screen.getByRole("button", { name: "模拟键盘提交" }));
  expect(value.send).not.toHaveBeenCalled();
});

it.each([
  ["", "归途 · 内 · 车站 · 雨夜"],
  ["\n## EP001-SC002 外 · 渡口 · 夜\n渡船靠岸。", "归途 · 2 场"],
])("剧本引用只在预览中收起格式和正文 %s", (more, label) => {
  const value = controller();
  const text =
    "# EP001 归途\n## EP001-SC001 内 · 车站 · 雨夜\n合起红伞。" + more;
  value.quote = {
    identity: "test",
    ref: { run_id: "run", message_id: "message" },
    text,
  };
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.queryByText(/EP001|合起红伞/u)).toBeNull();
  expect(value.quote.text).toBe(text);
  expect(value.send).not.toHaveBeenCalled();
});

it("引用预览使用分镜正文，不显示 Markdown 标记或空行，也不修改原始引用", () => {
  const value = controller();
  const text =
    "**雨夜末班车**\n\n1. **全景**：车停在站台。\n2. **中景**：乘客上车。";
  value.quote = {
    identity: "test",
    ref: { run_id: "run", message_id: "message" },
    text,
  };
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  expect(screen.getByText(/雨夜末班车/).textContent).toBe(
    "雨夜末班车 全景：车停在站台。 中景：乘客上车。",
  );
  expect(value.quote.text).toBe(text);
  fireEvent.click(screen.getByRole("button", { name: "移除引用" }));
  expect(value.clearQuote).toHaveBeenCalledTimes(1);
  expect(value.send).not.toHaveBeenCalled();
});

it("submits from the keyboard only when sending is eligible", () => {
  const value = controller();
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  expect(
    screen
      .getByRole("group", { name: "创作输入" })
      .contains(screen.getByRole("button", { name: "模拟键盘提交" })),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "模拟键盘提交" }));
  expect(value.send).toHaveBeenCalledTimes(1);
});
it("shows an immediate busy indicator while waiting for the run receipt", () => {
  const value = controller();
  value.phase = "submitting";
  value.canSend = false;
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  const pending = screen.getByRole("button", { name: "正在发送" });
  expect(pending.hasAttribute("disabled")).toBe(true);
  expect(pending.querySelector('[data-slot="spinner"]')).toBeTruthy();
  expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
});
it("never interprets an editing shortcut as stopping the current run", () => {
  const value = controller(true);
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "模拟键盘提交" }));
  expect(value.stop).not.toHaveBeenCalled();
  expect(value.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(value.stop).toHaveBeenCalledTimes(1);
});

it("技能工具栏搜索资产拆解只打开范围卡，不覆盖已选技能或发送提问", () => {
  const value = controller();
  const open = mockFn();
  const skill = {
    skill_id: "assets",
    builtin_name: "drama-scene-assets",
    version: "1.0.3",
    resource_hash: "assets-hash",
    enabled: true,
    name: "解析剧本资产",
    description: "资产拆解 · 先选择分集",
  };
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
      drama
      taskMethod={{ skill, open }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "使用技能" }));
  const search = screen.getByRole("searchbox", { name: "搜索技能" });
  fireEvent.change(search, { target: { value: "资产拆解" } });
  fireEvent.click(screen.getByRole("option", { name: "解析剧本资产" }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(value.changeSettings).not.toHaveBeenCalled();
  expect(value.send).not.toHaveBeenCalled();
  expect(screen.queryByRole("searchbox", { name: "搜索技能" })).toBeNull();
});

it("searches available skill descriptions and keeps a selected version while filtering", () => {
  const value = controller();
  value.skills = [
    {
      skill_id: "script",
      version: "1",
      resource_hash: "script-hash",
      enabled: true,
      name: "创作分镜",
      description: "安排镜头和节奏",
    },
    {
      skill_id: "poster",
      version: "2",
      resource_hash: "poster-hash",
      enabled: true,
      name: "海报设计",
      description: "组织商品主图",
    },
  ];
  value.settings.skills = [
    { skill_id: "script", version: "1", resource_hash: "script-hash" },
  ];
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "使用技能" }));
  const search = screen.getByRole("searchbox", { name: "搜索技能" });
  fireEvent.change(search, { target: { value: "  商品  " } });
  expect(screen.getByRole("option", { name: "海报设计" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "创作分镜" })).toBeNull();
  fireEvent.change(search, { target: { value: "无匹配" } });
  expect(screen.getByText("没有匹配的技能")).toBeTruthy();
  fireEvent.change(search, { target: { value: "" } });
  expect(
    screen
      .getByRole("option", { name: "创作分镜" })
      .getAttribute("data-checked"),
  ).toBe("true");
  expect(value.changeSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("option", { name: "海报设计" }));
  expect(value.changeSettings).toHaveBeenCalledWith({
    ...value.settings,
    skills: [
      ...value.settings.skills,
      { skill_id: "poster", version: "2", resource_hash: "poster-hash" },
    ],
  });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(value.send).not.toHaveBeenCalled();
});

it("键盘跳过停用技能，并选取光标指向的目录版本", () => {
  const value = controller();
  const first = {
    skill_id: "project-storyboard",
    name: "分镜一版",
    version: "1",
    resource_hash: "a",
    enabled: true,
  };
  const second = {
    ...first,
    name: "分镜二版",
    version: "2",
    resource_hash: "b",
  };
  value.skills = [
    first,
    { ...first, skill_id: "disabled", name: "暂停服务", enabled: false },
    second,
  ];
  render(
    <ConversationComposer
      conversation={value}
      contextKey="test"
      projectID="project"
      authorized
      onChooseProject={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "使用技能" }));
  const search = screen.getByRole("searchbox", { name: "搜索技能" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(value.changeSettings).toHaveBeenCalledWith({
    ...value.settings,
    skills: [
      {
        skill_id: second.skill_id,
        version: second.version,
        resource_hash: "b",
      },
    ],
  });
  expect(value.send).not.toHaveBeenCalled();
});

it("distinguishes a failed skill catalog from empty results and retries in place", () => {
  const value = controller();
  value.skillCatalogError = true;
  render(
    <ConversationComposer
      conversation={value}
      contextKey="catalog"
      projectID="project"
      authorized
      onChooseProject={() => {}}
      initialSkillsOpen
    />,
  );
  expect(screen.getByText("无法读取技能目录")).toBeTruthy();
  expect(screen.queryByText("暂无可用技能")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(value.refreshSkillCatalog).toHaveBeenCalled();
  expect(value.send).not.toHaveBeenCalled();
});

it.each(["provider_pre_send_failed", "execution_failed", "no failure"])(
  "短剧模型面板仅标明上一轮确定未发出的模型，切换保留偏好且不发送（%s）",
  (code) => {
    const value = controller();
    value.models = ["Alpha", "Beta"].map(
      (name) =>
        ({
          key: name,
          display_name: name,
          available: true,
          current_version: { id: name + "-version" },
        }) as API.ModelResponse,
    );
    value.model = value.models[0];
    if (code !== "no failure") {
      value.activeRunID = "prev";
      value.runMap = {
        prev: {
          snapshot: {
            state: { status: "failed", failure: { code } },
            manifest: { model_key: "Alpha" },
            events: [],
          },
        },
      } as unknown as typeof value.runMap;
    }
    value.settings.mediaPreferences = { image: { params: { ratio: "3:4" } } };
    render(
      <ConversationComposer
        conversation={value}
        contextKey="studio"
        panel
        drama
        projectID="project"
        authorized
        onChooseProject={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "模型与偏好" }));
    expect(
      screen.getByRole("tab", { name: "对话" }).getAttribute("aria-selected"),
    ).toBe("true");
    const search = screen.getByRole("combobox", { name: "搜索对话模型" });
    expect(
      screen
        .getByRole("option", { name: /Alpha/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("option", { name: /Alpha/ })
        .textContent?.includes("上次请求未发出"),
    ).toBe(code === "provider_pre_send_failed");
    expect(
      screen.getByRole("option", { name: /Beta/ }).textContent,
    ).not.toContain("上次请求未发出");
    fireEvent.change(search, { target: { value: "Beta" } });
    expect(screen.queryByRole("option", { name: /Alpha/ })).toBeNull();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(value.changeSettings).toHaveBeenCalledWith({
      ...value.settings,
      modelKey: "Beta",
    });
    expect(value.send).not.toHaveBeenCalled();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  },
);
