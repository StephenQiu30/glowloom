import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { ConversationController } from "@/components/conversations/use-conversation";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../test-mocks";

const { useConversation } = (() => ({ useConversation: mockFn() }))();

jest.doMock("@/components/conversations/use-conversation", () => ({
  useConversation,
}));

// Hold the event stream open for the lifetime of the panel. An immediate
// response would simulate a disconnect and start the reconnect timer.
jest.doMock("@/api/operations", () => ({
  listProjectOperations: (_: unknown, options?: { signal?: AbortSignal }) => {
    const signal = options?.signal;
    if (!signal) return Promise.resolve({ items: [] });
    return new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
  },
}));

jest.doMock("@/components/conversations/project-memory-dialog", () => ({
  ProjectMemoryDialog: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>关闭项目记忆</button>
  ),
}));

jest.doMock("@/components/conversations/conversation-composer", () => ({
  ConversationComposer: ({
    ref,
    headerActions,
    projectSetting,
  }: {
    ref: { current: unknown };
    headerActions?: ReactNode;
    projectSetting?: ReactNode;
  }) => {
    if (ref) ref.current = composerHandle;
    return (
      <div>
        创作输入
        <div role="group" aria-label="工具栏">
          {headerActions}
        </div>
        <div role="group" aria-label="创作设置">
          {projectSetting}
        </div>
      </div>
    );
  },
}));

jest.doMock("@/components/conversations/conversation-thread", () => ({
  ConversationThread: ({
    panelTask,
    onReference,
  }: {
    panelTask?: { content: ReactNode };
    onReference?: typeof takeReference;
  }) => {
    takeReference = onReference;
    return <div>历史消息{panelTask?.content}</div>;
  },
}));

const attached = mockFn(() => true);
const composerHandle = {
  attachReference: attached,
  focusPrompt: mockFn(),
  openSkills: mockFn(),
};
const preview = mockFn();
let takeReference:
  | ((
      asset: string,
      kind: "image" | "video",
      revision?: number,
    ) => Promise<void>)
  | undefined;
jest.doMock("@/components/media/project-preview", () => ({
  readProjectMediaPreview: preview,
}));

const { ConversationWorkspace } =
  require("@/components/conversations/conversation-workspace") as typeof import("@/components/conversations/conversation-workspace");
const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { draftText } =
  require("@/components/conversations/conversation-state") as typeof import("@/components/conversations/conversation-state");
const { render: renderFeedback, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

const featured = {
  skill_id: "image-series",
  version: "2",
  resource_hash: "image-series-hash",
  name: "系列套图生成",
  description: "完成系列图片方案。",
  enabled: true,
};
const existing = {
  skill_id: "other",
  version: "1",
  resource_hash: "other-hash",
};

function setup(overrides: Partial<ConversationController> = {}) {
  const conversation = {
    draft: emptyPromptDraft(),
    summaries: [],
    historyLoading: false,
    modelCatalogLoading: false,
    skillsLoading: false,
    refreshSkillCatalog: jest.fn(),
    denied: false,
    active: false,
    connection: "connected",
    unresolved: [],
    phase: "idle",
    skills: [featured],
    settings: { skills: [existing] },
    changeSettings: mockFn(),
    changeDraft: mockFn(),
    send: mockFn(),
    ...overrides,
  };
  useConversation.mockReturnValue(conversation);
  return conversation;
}

const props = {
  ownerKey: "actor/space",
  projectID: "project",
  enabled: true,
  onChooseProject: mockFn(),
};

it("只把所选结果的已核实版本加入下一轮，切换会话时丢弃未完成的读取", async () => {
  const c = setup({
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
  });
  const view = render(<ConversationWorkspace {...props} sessionID="one" />);
  preview.mockResolvedValueOnce({
    asset: { id: "selected", kind: "image", revision: 12 },
    url: "https://preview.invalid/private",
  });
  await act(async () => await takeReference?.("selected", "image", 12));
  expect(preview).toHaveBeenCalledWith(
    props.projectID,
    "selected",
    expect.any(AbortSignal),
    { expected: { kind: "image", revision: 12 } },
  );
  expect(attached).toHaveBeenCalledWith(
    expect.objectContaining({
      role: "reference_image",
      mediaKind: "image",
      source: { kind: "media", sourceId: "selected", sourceVersion: "12" },
    }),
  );
  expect(JSON.stringify(attached.mock.calls)).not.toContain("preview.invalid");
  let delayed!: () => void;
  preview.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        delayed = () =>
          resolve({ asset: { id: "late", kind: "video", revision: 3 } });
      }),
  );
  const reading = takeReference?.("late", "video");
  view.rerender(<ConversationWorkspace {...props} sessionID="two" />);
  await act(async () => {
    delayed();
    await reading;
  });
  expect(attached).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();
  view.rerender(
    <ConversationWorkspace {...props} sessionID="two" writable={false} />,
  );
  expect(takeReference).toBeUndefined();
});

it("opens the target canvas by its ID without treating the source project as the destination", () => {
  setup({
    session: {
      id: "session",
      project_id: props.projectID,
      canvas_id: "target",
      scope_id: "scope",
      execution_revision: 0,
    } as API.SessionView,
  });
  render(<ConversationWorkspace {...props} />);
  expect(
    screen.getByRole("link", { name: "打开画布" }).getAttribute("href"),
  ).toBe("/canvas?canvas_id=target&agent_session=session&agent_scope=scope");
});

it("工作室在消息未受理时拦截意外刷新，受理后解除保护", () => {
  const protectedFromUnload = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const editor = <ConversationWorkspace {...props} panel studioContext={{}} />;
  const refresh = mockFn();
  setup({ phase: "unknown", refresh, canRetrySubmission: false });
  const view = render(editor);
  expect(protectedFromUnload()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "查看状态" }));
  expect(refresh).toHaveBeenCalledTimes(1);
  const pending = setup({ phase: "unknown", canRetrySubmission: true });
  view.rerender(<ConversationWorkspace {...props} panel studioContext={{}} />);
  fireEvent.click(screen.getByRole("button", { name: "重试发送" }));
  expect(pending.send).toHaveBeenCalledTimes(1);
  setup({ phase: "submitting" });
  view.rerender(<ConversationWorkspace {...props} panel studioContext={{}} />);
  expect(protectedFromUnload()).toBe(true);
  setup();
  view.rerender(<ConversationWorkspace {...props} panel studioContext={{}} />);
  expect(protectedFromUnload()).toBe(false);
  const draft = emptyPromptDraft();
  draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "尚未发送" }] },
  ];
  setup({ draft });
  view.rerender(<ConversationWorkspace {...props} panel studioContext={{}} />);
  expect(protectedFromUnload()).toBe(true);
  view.unmount();
  expect(protectedFromUnload()).toBe(false);
});

it("发送结果待确认时，即使错误文本被刷新清空也保留查询入口", async () => {
  const refresh = mockFn();
  const c = setup({
    phase: "unknown",
    error: "",
    refresh,
    canRetrySubmission: false,
  });
  renderFeedback(<ConversationWorkspace {...props} />);
  expect((await findFeedback()).textContent).toBe("发送结果待确认");
  fireEvent.click(screen.getByRole("button", { name: "查看状态" }));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();
});

it("自动核对期间只隐藏本轮的瞬时提示，其他未决记录仍可查看", () => {
  const common = {
    sessionID: "existing",
    summaries: [{ root_run_id: "r" }] as ConversationController["summaries"],
    activeRunID: "r",
    runMap: {
      r: {
        snapshot: {
          root_run_id: "r",
          session_id: "existing",
          submission_id: "submission",
          state: { status: "completed", execution_revision: 2 },
          goal: "写一个故事",
          manifest: {},
          execution_available: true,
          snapshot_cursor: "1:1",
          events: [],
          messages_page: { through: "1:1", items: [] },
        },
        messages: [],
      },
    } satisfies ConversationController["runMap"],
    unresolved: ["r"],
    verifyingCompletion: true,
    refresh: mockFn(),
  };
  const workspace = () => (
    <ConversationWorkspace {...props} sessionID="existing" panel />
  );
  setup(common);
  const view = render(workspace());
  expect(screen.queryByText("任务结果待确认")).toBeNull();
  setup({ ...common, unresolved: ["r", "older"] });
  view.rerender(workspace());
  expect(screen.getByText("任务结果待确认")).toBeTruthy();
  setup({ ...common, verifyingCompletion: false });
  view.rerender(workspace());
  fireEvent.click(screen.getByRole("button", { name: "查看状态" }));
  expect(common.refresh).toHaveBeenCalledTimes(1);
});

it("首轮跳转已知任务但读取失败时，重试读取优先于持续等待", () => {
  const retryHistory = mockFn();
  const c = setup({
    active: true,
    activeRunID: "accepted",
    runMap: {},
    error: "服务暂时不可用，请稍后重试。",
    retryHistory,
    sessionID: "existing",
  });
  render(<ConversationWorkspace {...props} sessionID="existing" />);
  expect(screen.queryByText("正在读取对话")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(retryHistory).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();
});

it("画布已有会话读取失败时，展示原会话的重试入口，不显示新会话技能或重复发送", () => {
  const retryHistory = mockFn();
  const c = setup({
    error: "服务暂时不可用，请稍后重试。",
    retryHistory,
    sessionID: "existing",
  });
  const workspace = (
    <ConversationWorkspace {...props} panel="canvas" sessionID="existing" />
  );
  const view = render(workspace);
  expect(screen.queryByText("探索更多专业创作模式")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("无法读取对话");
  expect(screen.queryByRole("button", { name: "查看状态" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(retryHistory).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();

  setup({
    sessionID: "existing",
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
  });
  view.rerender(
    <ConversationWorkspace {...props} panel="canvas" sessionID="existing" />,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("历史消息")).toBeTruthy();
});

it("首页和画布助手的推荐技能加载失败时只重读目录", () => {
  const refreshSkillCatalog = mockFn();
  const c = setup({ skills: [], skillCatalogError: true, refreshSkillCatalog });
  const view = render(
    <ConversationWorkspace {...props} embedded independent createCanvas />,
  );
  const retry = () =>
    screen.getByRole("button", { name: "技能加载失败，点击重试" });
  fireEvent.click(retry());
  view.rerender(<ConversationWorkspace {...props} panel="canvas" />);
  fireEvent.click(retry());
  expect(refreshSkillCatalog).toHaveBeenCalledTimes(2);
  expect(c.send).not.toHaveBeenCalled();
  useConversation.mockReturnValue({
    ...c,
    skillCatalogError: false,
    skills: [featured],
  });
  view.rerender(<ConversationWorkspace {...props} panel="canvas" />);
  expect(screen.queryByText("技能加载失败，点击重试")).toBeNull();
  expect(screen.getByRole("button", { name: featured.name })).toBeTruthy();
});

it("模型目录读取失败时在输入区保留重试，且不会提交对话", () => {
  const retryModelCatalog = mockFn();
  const c = setup({ modelCatalogError: "服务暂时不可用", retryModelCatalog });
  const view = render(<ConversationWorkspace {...props} />);

  expect(screen.getByRole("alert").textContent).toContain("无法读取对话模型");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(retryModelCatalog).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();

  useConversation.mockReturnValue({ ...c, modelCatalogError: "" });
  view.rerender(<ConversationWorkspace {...props} />);
  expect(screen.queryByText("无法读取对话模型")).toBeNull();
});

it("uses the available director skill by its stable name and falls back to a nine-column draft", () => {
  const director = {
    ...featured,
    skill_id: "director",
    name: "分镜设计",
    builtin_name: "director-master",
  };
  const c = setup({ skills: [director] });
  const view = render(<ConversationWorkspace {...props} />);
  const click = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "试一试：叙事短片导演分镜" }),
    );
  click();
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      existing,
      {
        skill_id: director.skill_id,
        version: director.version,
        resource_hash: director.resource_hash,
        builtin_name: director.builtin_name,
      },
    ],
  });
  expect(c.changeDraft).not.toHaveBeenCalled();
  useConversation.mockReturnValue({
    ...c,
    skills: [{ ...director, enabled: false }],
  });
  view.rerender(<ConversationWorkspace {...props} />);
  click();
  expect(draftText(mockedFunction(c.changeDraft).mock.calls[0]![0])).toContain(
    "镜号、时长、摄影角度、景别、画面内容、场景、声音、备注和叙事目的",
  );
  expect(c.changeSettings).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();
});

it("selects the exact enabled skill version without changing the draft or sending", () => {
  const c = setup({
    skills: [
      featured,
      { ...featured, skill_id: "disabled", name: "停用技能", enabled: false },
      {
        ...featured,
        skill_id: "incomplete",
        name: "未绑定技能",
        resource_hash: undefined,
      },
    ],
  });
  render(<ConversationWorkspace {...props} />);
  expect(
    screen.getByRole("heading", { name: "你好，想创作什么？" }),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "试一试：系列套图生成" })
      .getAttribute("aria-description"),
  ).toBe("选用技能");
  expect(screen.queryByText("创作灵感")).toBeNull();
  expect(screen.queryByText(featured.description)).toBeNull();
  expect(screen.queryByRole("group", { name: "推荐技能" })).toBeNull();
  expect(screen.queryByText("停用技能")).toBeNull();
  expect(screen.queryByText("未绑定技能")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "试一试：系列套图生成" }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      existing,
      {
        skill_id: featured.skill_id,
        version: featured.version,
        resource_hash: featured.resource_hash,
      },
    ],
  });
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("新建画布的设置弹层关闭时保留工具，焦点移到创作区外后收起", () => {
  setup();
  render(
    <>
      <ConversationWorkspace {...props} embedded independent createCanvas />
      <div role="dialog" id="settings">
        <button>修改预算</button>
      </div>
      <button>返回首页</button>
    </>,
  );
  const toolbar = screen.getByRole("group", { name: "工具栏" });
  const entry = toolbar.closest("[data-canvas-start]");
  toolbar.setAttribute("aria-controls", "settings");
  expect(entry?.getAttribute("data-canvas-start")).toBe("idle");
  fireEvent.focusIn(toolbar);
  fireEvent.focusIn(screen.getByRole("button", { name: "修改预算" }));
  fireEvent.pointerDown(screen.getByRole("button", { name: "修改预算" }));
  expect(entry?.getAttribute("data-canvas-start")).toBe("editing");
  fireEvent.focusIn(screen.getByRole("button", { name: "返回首页" }));
  expect(entry?.getAttribute("data-canvas-start")).toBe("idle");
});

it("新建画布和画布助手推荐相同的五个可用技能，更多技能只展开目录", () => {
  const skills = Array.from({ length: 6 }, (_, index) => ({
    ...featured,
    skill_id: "skill-" + index,
    name: "技能" + index,
  }));
  const c = setup({
    skills: [{ ...featured, enabled: false }, ...skills],
    settings: { skills: [] },
  });
  const view = render(
    <ConversationWorkspace {...props} embedded independent createCanvas />,
  );
  const recommended = () =>
    within(screen.getByRole("group", { name: "推荐技能" }))
      .getAllByRole("button", { name: /^技能\d$/ })
      .map((button) => button.textContent);
  const shown = recommended();
  expect(shown).toHaveLength(5);
  expect(screen.queryByText("技能5")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "更多技能" }));
  expect(composerHandle.openSkills).toHaveBeenCalledTimes(1);
  expect(c.changeSettings).not.toHaveBeenCalled();
  view.rerender(<ConversationWorkspace {...props} panel="canvas" />);
  expect(recommended()).toEqual(shown);
  fireEvent.click(screen.getByRole("button", { name: "技能0" }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      {
        skill_id: "skill-0",
        version: featured.version,
        resource_hash: featured.resource_hash,
      },
    ],
  });
  expect(c.send).not.toHaveBeenCalled();
});

it("输入分镜指令后不再叠加推荐技能，清空输入后恢复", () => {
  const c = setup({ settings: { skills: [] } });
  const renderHome = () => (
    <ConversationWorkspace {...props} embedded independent createCanvas />
  );
  const view = render(renderHome());
  expect(screen.getByRole("group", { name: "推荐技能" })).toBeTruthy();
  c.draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "/分镜" }] },
  ];
  view.rerender(renderHome());
  expect(screen.queryByRole("group", { name: "推荐技能" })).toBeNull();
  c.draft = emptyPromptDraft();
  view.rerender(renderHome());
  expect(screen.getByRole("group", { name: "推荐技能" })).toBeTruthy();
});

it("首页 Agent 只显示当前项目可用的版本化技能，点击只选择技能", () => {
  const c = setup({
    skills: [
      featured,
      { ...featured, skill_id: "disabled", name: "停用技能", enabled: false },
      {
        ...featured,
        skill_id: "missing",
        name: "未绑定技能",
        resource_hash: undefined,
      },
    ],
  });
  const view = render(
    <ConversationWorkspace {...props} embedded homeGeneration />,
  );
  expect(screen.getByRole("group", { name: "推荐技能" })).toBeTruthy();
  expect(screen.queryByText("停用技能")).toBeNull();
  expect(screen.queryByText("未绑定技能")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: featured.name }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      existing,
      {
        skill_id: featured.skill_id,
        version: featured.version,
        resource_hash: featured.resource_hash,
      },
    ],
  });
  expect(c.send).not.toHaveBeenCalled();
  view.rerender(
    <ConversationWorkspace
      {...props}
      enabled={false}
      embedded
      homeGeneration
    />,
  );
  expect(screen.queryByRole("group", { name: "推荐技能" })).toBeNull();
});

it("shows the available starters without a project and fills a real prompt without selecting a skill or sending", () => {
  const c = setup();
  render(<ConversationWorkspace {...props} enabled={false} />);
  expect(screen.queryByText("创作灵感")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "试一试：系列套图生成" })
      .getAttribute("aria-description"),
  ).toBe("填入示例提示词");
  expect(screen.queryByText("热门技能")).toBeNull();
  expect(screen.getByText("创作输入")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /试一试/ })).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "试一试：系列套图生成" }));
  const draft = mockedFunction(c.changeDraft).mock.calls[0]![0];
  expect(draftText(draft)).toContain("图片方案");
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("keeps existing input intact when trying a starter", () => {
  const draft = emptyPromptDraft();
  draft.document.content = [
    { type: "paragraph", content: [{ type: "text", text: "原有创作草稿" }] },
  ];
  const c = setup({ draft, skills: [] });
  render(<ConversationWorkspace {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "试一试：系列套图生成" }));
  expect(draftText(mockedFunction(c.changeDraft).mock.calls[0]![0])).toMatch(
    /^原有创作草稿\n请根据/,
  );
  expect(c.send).not.toHaveBeenCalled();
});

it("keeps history pages separate from the new conversation landing", () => {
  setup();
  render(<ConversationWorkspace {...props} sessionID="session" />);
  expect(
    screen.queryByRole("heading", { name: "你好，想创作什么？" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: /试一试/ })).toBeNull();
});

it("项目对话将偏好、记忆和知识库集中在创作设置，独立对话不显示项目入口", () => {
  setup();
  const view = render(
    <ConversationWorkspace
      {...props}
      headerActions={<button>创作类型</button>}
    />,
  );
  const toolbar = within(screen.getByRole("group", { name: "工具栏" }));
  expect(
    toolbar.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["创作类型"]);
  const settings = within(screen.getByRole("group", { name: "创作设置" }));
  expect(
    settings.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["个人偏好", "项目记忆", "项目知识库"]);
  view.rerender(<ConversationWorkspace {...props} independent />);
  expect(
    screen.queryByRole("button", { name: /项目记忆|个人偏好|项目知识库/ }),
  ).toBeNull();
});

it.each(["image", "video"] as const)(
  "项目 %s 模式只把项目入口传给输入区，保持只读权限",
  (creationType) => {
    const c = setup();
    const direct = {
      ...props,
      creationType,
      alternateComposer: (actions: ReactNode) => (
        <div role="group" aria-label="直接创作">
          {actions}
        </div>
      ),
    };
    const view = render(<ConversationWorkspace {...direct} />);
    const tools = within(screen.getByRole("group", { name: "直接创作" }));
    expect(tools.getByRole("button", { name: "项目记忆" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "项目知识库" })).toHaveLength(
      1,
    );
    view.rerender(<ConversationWorkspace {...direct} writable={false} />);
    expect(screen.queryByRole("button", { name: "项目记忆" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "项目知识库" })).toHaveLength(
      1,
    );
    expect(c.send).not.toHaveBeenCalled();
  },
);

it("从创作设置进入项目记忆后，关闭弹窗将焦点还给设置按钮", () => {
  const c = setup();
  render(
    <ConversationWorkspace
      {...props}
      creationType="video"
      alternateComposer={(actions, triggerId) => (
        <>
          <button id={triggerId}>创作设置</button>
          {actions}
        </>
      )}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "项目记忆" }));
  const close = screen.getByRole("button", { name: "关闭项目记忆" });
  close.focus();
  fireEvent.click(close);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "创作设置" }),
  );
  expect(c.send).not.toHaveBeenCalled();
});

it("画布欢迎区按目录展示前五个可用技能，点击只固定版本并保留正文", () => {
  const available = Array.from({ length: 6 }, (_, i) => ({
    ...featured,
    skill_id: String(i),
    name: `模式 ${i}`,
    builtin_name: `canvas-method-${i}`,
  }));
  const c = setup({
    skills: [{ ...featured, enabled: false }, ...available],
    settings: { skills: [] },
  });
  render(<ConversationWorkspace {...props} panel="canvas" />);
  expect(
    screen.getByRole("heading", { name: "探索更多专业创作模式" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /模式 \d/ })).toHaveLength(5);
  expect(screen.queryByRole("button", { name: "模式 5" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "模式 4" }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      expect.objectContaining({
        builtin_name: "canvas-method-4",
        resource_hash: featured.resource_hash,
        version: featured.version,
      }),
    ],
  });
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("画布欢迎入口使用项目热加载的技能版本", () => {
  const c = setup({ skills: [{ ...featured, name: "刚发布的摄影方法" }] });
  render(<ConversationWorkspace {...props} panel="canvas" />);
  fireEvent.click(screen.getByRole("button", { name: "刚发布的摄影方法" }));
  expect(c.changeSettings).toHaveBeenCalledWith(
    expect.objectContaining({
      skills: expect.arrayContaining([
        expect.objectContaining({ resource_hash: featured.resource_hash }),
      ]),
    }),
  );
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("从推荐卡查看技能详情时保留草稿，试一试才会应用", async () => {
  const c = setup({ skills: [featured] });
  render(<ConversationWorkspace {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "查看系列套图生成详情" }));
  const detail = await screen.findByRole("dialog", { name: featured.name });
  expect(detail.textContent).toContain(featured.description);
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("图片示例可翻页，选择示例只写入当前模式，其他模式有各自的欢迎区", () => {
  const c = setup();
  const apply = jest.fn();
  const direct = {
    ...props,
    alternateComposer: () => <div>直接创作输入</div>,
    onApplyDirectExample: apply,
  };
  const view = render(
    <ConversationWorkspace {...direct} creationType="image" />,
  );
  expect(
    screen.getByRole("button", { name: "上一组示例" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "下一组示例" }));
  fireEvent.click(screen.getByRole("button", { name: "试一试：柑橘静物" }));
  expect(apply).toHaveBeenCalledWith(expect.stringContaining("夏日午后"));
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
  view.rerender(<ConversationWorkspace {...direct} creationType="video" />);
  expect(screen.queryByRole("group", { name: "创作示例翻页" })).toBeNull();
  expect(screen.queryByText("视频示例")).toBeNull();
  expect(
    screen.getByRole("button", { name: "试一试：海边青春短片" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /试一试/ })).toHaveLength(3);
  for (const mode of ["music", "audio", "avatar", "motion"] as const) {
    view.rerender(<ConversationWorkspace {...direct} creationType={mode} />);
    expect(
      screen.getByRole("heading", { name: "你好，想创作什么？" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "创作示例" })).toBeNull();
  }
});

it.each([
  ["正常完成", true, false, true, 1],
  ["历史回放", false, false, true, 0],
  ["用户切到其他控件", true, true, true, 0],
  ["助手已收起或在手机端", true, false, false, 0],
] as const)(
  "工作室自动取景后只恢复本轮输入焦点 · %s",
  (_, live, moved, restore, calls) => {
    const renderPanel = (active: boolean) => {
      setup({
        activeRunID: "run",
        active,
        summaries: [
          { root_run_id: "run" },
        ] as ConversationController["summaries"],
        runMap: {
          run: {
            snapshot: {
              root_run_id: "run",
              state: { status: active ? "running" : "completed" },
            },
          },
        } as unknown as ConversationController["runMap"],
      });
      return (
        <ConversationWorkspace
          {...props}
          panel
          studioContext={{}}
          sessionID="one"
          restorePromptAfterScene={restore}
          headerActions={<button>其他操作</button>}
        />
      );
    };
    const view = render(renderPanel(true));
    if (live) {
      const options = useConversation.mock.calls.at(
        -1,
      )![0] as import("@/components/conversations/use-conversation").ConversationOptions;
      options.onCanvasSceneApplied?.({
        canvasId: "canvas",
        focusNodeId: "text",
        createdNodeIds: ["text"],
        createdCount: 1,
      });
    }
    if (moved) screen.getByRole("button", { name: "其他操作" }).focus();
    view.rerender(renderPanel(false));
    view.rerender(renderPanel(false));
    expect(composerHandle.focusPrompt).toHaveBeenCalledTimes(calls);
  },
);

it("对话完成后保持原有技能，不自动推荐或切换", () => {
  const c = setup({
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
    runMap: {
      run: { snapshot: { state: { status: "completed" } } },
    } as unknown as ConversationController["runMap"],
    skills: [featured],
  });
  render(<ConversationWorkspace {...props} sessionID="one" />);
  expect(screen.queryByRole("group", { name: "推荐技能" })).toBeNull();
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

const { DramaWelcome } =
  require("@/app/short-drama/drama-welcome") as typeof import("@/app/short-drama/drama-welcome");

it("短剧资产拆解优先打开全剧面板，未提供入口时只填入草稿", () => {
  const c = setup({
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
    settings: { skills: [] },
  });
  const open = jest.fn();
  const panel = (onBookAssets?: () => void) => (
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      onBookAssets={onBookAssets}
    />
  );
  const button = () => screen.getByRole("button", { name: "资产拆解" });
  const view = render(panel(open));
  expect(button().hasAttribute("aria-haspopup")).toBe(false);
  fireEvent.click(button());
  expect(open).toHaveBeenCalledTimes(1);
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(composerHandle.focusPrompt).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
  view.rerender(panel());
  expect(button().hasAttribute("aria-haspopup")).toBe(false);
  fireEvent.click(button());
  expect(open).toHaveBeenCalledTimes(1);
  expect(c.changeDraft).toHaveBeenCalledTimes(1);
  expect(draftText(mockedFunction(c.changeDraft).mock.calls[0]![0])).toContain(
    "角色、场景和道具",
  );
  expect(composerHandle.focusPrompt).toHaveBeenCalledTimes(1);
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("短剧追问只在空闲的已有对话中填入需求，不指定技能、不发送", () => {
  const history = {
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
    settings: { skills: [] },
  };
  const panel = (studio = true) => (
    <ConversationWorkspace
      {...props}
      panel
      studioContext={studio ? {} : undefined}
    />
  );
  const prompts = () => screen.queryByRole("group", { name: "制作追问" });
  setup({ settings: { skills: [] } });
  const view = render(panel());
  expect(prompts()).toBeNull();
  const c = setup(history);
  view.rerender(panel());
  expect(
    within(prompts()!)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["资产拆解", "制作进度", "连戏审查", "诊断剧本"]);
  fireEvent.click(screen.getByRole("button", { name: "诊断剧本" }));
  const draft = mockedFunction(c.changeDraft).mock.calls[0]![0];
  expect(draftText(draft)).toContain("剧本");
  expect(draft.references).toEqual([]);
  expect(c.send).not.toHaveBeenCalled();
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(composerHandle.focusPrompt).toHaveBeenCalled();
  view.rerender(panel(false));
  expect(prompts()).toBeNull();
  for (const state of [
    { draft },
    { active: true },
    { settings: { skills: [existing] } },
  ]) {
    setup({ ...history, ...state });
    view.rerender(panel());
    expect(prompts()).toBeNull();
  }
});

it("已有分集优先展示项目任务，入口容纳两行，点击审稿仅提供可编辑的草稿", () => {
  const choose = jest.fn();
  const view = render(
    <DramaWelcome stage="assets" confirmedEpisodes={60} onChoose={choose} />,
  );
  expect(screen.queryByText("从一个点子写剧本")).toBeNull();
  expect(screen.getByText("60 集正文已导入")).toBeTruthy();
  expect(screen.getByText(/引用造型/)).toBeTruthy();
  const assets = screen.getByRole("button", { name: /解析剧本资产.*60 集/ });
  expect(assets.className.split(" ")).toEqual(
    expect.arrayContaining(["h-auto", "whitespace-normal"]),
  );
  expect(choose).not.toHaveBeenCalled();
  fireEvent.click(assets);
  expect(choose).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ builtinName: "drama-scene-assets" }),
  );
  view.rerender(
    <DramaWelcome stage="script" confirmedEpisodes={60} onChoose={choose} />,
  );
  expect(screen.getByText(/选中.*原文/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /跨集审稿/ }));
  expect(choose).toHaveBeenLastCalledWith(
    expect.stringContaining("原文"),
    expect.objectContaining({
      builtinName: "episode-continuity-review",
      includePrompt: true,
    }),
  );
  view.rerender(<DramaWelcome stage="assets" onChoose={choose} />);
  expect(screen.getByText("从一个点子写剧本")).toBeTruthy();
  expect(screen.queryByText("核对全剧资产")).toBeNull();
});

it("已有分集引用时展示实际进度，任务卡收起后不再重复推荐相同操作", () => {
  const choose = jest.fn();
  const view = render(
    <DramaWelcome
      stage="script"
      confirmedEpisodes={60}
      linkedEpisodes={9}
      onChoose={choose}
    />,
  );
  expect(screen.getByText("9 / 60 集已关联资产")).toBeTruthy();
  expect(screen.getByRole("button", { name: /继续拆解/ })).toBeTruthy();
  view.rerender(
    <DramaWelcome
      stage="script"
      confirmedEpisodes={60}
      linkedEpisodes={60}
      hasBookTask
      currentEpisode={21}
      onChoose={choose}
    />,
  );
  expect(screen.queryByText(/集已关联资产/)).toBeNull();
  expect(screen.getByText("正在阅读第 21 集")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /拆解|解析剧本资产/ }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: /跨集审稿/ })).toBeTruthy();
  expect(choose).not.toHaveBeenCalled();
});

it("直接输入创作需求时收起短剧快捷入口，保持技能和画布引用为空", () => {
  const c = setup({ settings: { skills: [] } });
  const panel = () => (
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      panelWelcome={(choose) => (
        <DramaWelcome stage="assets" onChoose={choose} />
      )}
    />
  );
  const view = render(panel());
  expect(
    screen
      .getByRole("button", { name: /从一个点子写剧本/ })
      .closest('[data-slot="empty-state"]'),
  ).toBeTruthy();
  expect(screen.queryByRole("group", { name: "制作追问" })).toBeNull();
  const draft = emptyPromptDraft();
  draft.document.content = [
    {
      type: "paragraph",
      content: [{ type: "text", text: "帮我写一份人物小传。" }],
    },
  ];
  const typed = setup({ draft, settings: { skills: [] } });
  view.rerender(panel());
  expect(screen.queryByRole("button", { name: /从一个点子写剧本/ })).toBeNull();
  expect(screen.getByText("创作输入")).toBeTruthy();
  for (const state of [c, typed]) {
    expect(state.changeSettings).not.toHaveBeenCalled();
    expect(state.changeDraft).not.toHaveBeenCalled();
    expect(state.send).not.toHaveBeenCalled();
  }
  expect(draft.references).toEqual([]);
});

it("短剧快捷入口用已发布的包标识固定版本，不误选同名技能或自动发送", () => {
  const builtin = {
    ...featured,
    name: "故事开发",
    builtin_name: "short-drama-develop",
  };
  const c = setup({
    skills: [
      { ...featured, skill_id: "other", name: "创意生成剧本" },
      { ...builtin, version: "1", enabled: false },
      builtin,
    ],
    settings: { skills: [] },
  });
  render(
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      panelWelcome={(choose) => (
        <DramaWelcome stage="assets" onChoose={choose} />
      )}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /从一个点子写剧本/ }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      expect.objectContaining({
        builtin_name: "short-drama-develop",
        skill_id: builtin.skill_id,
        version: "2",
        resource_hash: builtin.resource_hash,
      }),
    ],
  });
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(composerHandle.focusPrompt).toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
});

it("短剧创作技能不可用时只带入可编辑的要求，不静默启用同名技能", () => {
  const c = setup({
    skills: [{ ...featured, name: "剧本拆分镜" }],
    settings: { skills: [] },
  });
  render(
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      panelWelcome={(choose) => (
        <DramaWelcome stage="episodes" onChoose={choose} />
      )}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /剧本拆分镜/ }));
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(draftText(mockedFunction(c.changeDraft).mock.calls[0]![0])).toContain(
    "拆分镜头",
  );
  expect(c.send).not.toHaveBeenCalled();
});

it("剪辑快捷入口复用剪辑单编排并保留明确的燃剪意图", () => {
  const c = setup({
    skills: [
      { ...featured, name: "剪辑单编排", builtin_name: "short-drama-edit" },
    ],
    settings: { skills: [] },
  });
  render(
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      panelWelcome={(choose) => <DramaWelcome stage="edit" onChoose={choose} />}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /热血燃剪/ }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [expect.objectContaining({ builtin_name: "short-drama-edit" })],
  });
  expect(draftText(mockedFunction(c.changeDraft).mock.calls[0]![0])).toContain(
    "冲突与高潮",
  );
  expect(c.send).not.toHaveBeenCalled();
});

it("全剧任务占用助手的消息区，收起后保留任务状态和原会话", () => {
  setup({ settings: { skills: [] } });
  const task = <input aria-label="任务中的检索" />;
  const body = (open: boolean) => (
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      panelTask={{ open, content: <div hidden={!open}>{task}</div> }}
      panelWelcome={() => <div>项目欢迎页</div>}
    />
  );
  const view = render(body(true));
  expect(screen.queryByText("项目欢迎页")).toBeNull();
  const input = screen.getByRole("textbox", { name: "任务中的检索" });
  fireEvent.change(input, { target: { value: "E12" } });
  view.rerender(body(false));
  expect(screen.getByText("项目欢迎页")).toBeTruthy();
  view.rerender(body(true));
  expect(screen.getByDisplayValue("E12")).toBe(input);
});

it("对话里的资产解析入口只打开范围确认，目录停用或缺失版本时不推荐", () => {
  const skill = {
    ...featured,
    skill_id: "asset",
    builtin_name: "drama-scene-assets",
    name: "剧本资产清单",
    required_input: "script_excerpt",
  };
  const c = setup({
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
    settings: { skills: [] },
  });
  const open = jest.fn();
  const script = {
    episodes: [
      { id: "a", seq_no: 1 },
      { id: "b", seq_no: 2 },
    ],
    read: jest.fn(),
  };
  const body = (method: API.SkillVersion) => (
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      scriptEpisodes={script}
      onBookAssets={open}
      panelTask={{ open: false, content: null, method }}
    />
  );
  const view = render(body(skill));
  fireEvent.click(
    within(screen.getByRole("group", { name: "推荐技能" })).getByRole(
      "button",
      { name: "解析剧本资产" },
    ),
  );
  expect(open).toHaveBeenCalledTimes(1);
  expect(c.changeSettings).not.toHaveBeenCalled();
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
  for (const invalid of [
    { ...skill, enabled: false },
    { ...skill, publication: "withdrawn" },
    { ...skill, resource_hash: "" },
  ]) {
    view.rerender(body(invalid));
    expect(screen.queryByRole("button", { name: "解析剧本资产" })).toBeNull();
  }
});

it("短剧有正式分集时从可用目录推荐技能，不选择同名的个人或停用版本，操作只影响草稿", () => {
  const method = {
    ...featured,
    skill_id: "continuity",
    builtin_name: "episode-continuity-review",
    name: "跨集审稿",
    role: "continuity_reviewer",
  };
  const c = setup({
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
    settings: { skills: [] },
    skills: [
      { ...featured, name: "跨集审稿" },
      { ...method, enabled: false, skill_id: "disabled" },
      method,
    ],
  });
  const script = {
    episodes: [
      { id: "one", seq_no: 1 },
      { id: "two", seq_no: 2 },
    ],
    current: "one",
    read: jest.fn(),
  };
  const { rerender } = render(
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      scriptEpisodes={script}
    />,
  );
  const suggestions = within(screen.getByRole("group", { name: "推荐技能" }));
  fireEvent.click(suggestions.getByRole("button", { name: "跨集审稿" }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      expect.objectContaining({
        skill_id: "continuity",
        version: method.version,
        resource_hash: method.resource_hash,
      }),
    ],
  });
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.send).not.toHaveBeenCalled();
  // The range picker opens once. Keeping a skill pinned across turns
  // must not automatically reopen the picker after every reply.
  const pinned = jest.mocked(c.changeSettings).mock.calls[0]![0];
  const panel = () => (
    <ConversationWorkspace
      {...props}
      panel
      studioContext={{}}
      scriptEpisodes={script}
    />
  );
  useConversation.mockReturnValue({ ...c, settings: pinned });
  rerender(panel());
  expect(screen.getByRole("group", { name: "跨集审稿范围" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "带入提示词" }));
  expect(c.send).not.toHaveBeenCalled();
  useConversation.mockReturnValue({
    ...c,
    settings: pinned,
    summaries: [
      ...c.summaries,
      { root_run_id: "run2" },
    ] as ConversationController["summaries"],
  });
  rerender(panel());
  expect(screen.queryByRole("group", { name: "跨集审稿范围" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "调整审稿范围" }));
  expect(screen.getByRole("group", { name: "跨集审稿范围" })).toBeTruthy();
  expect(c.send).not.toHaveBeenCalled();
});
