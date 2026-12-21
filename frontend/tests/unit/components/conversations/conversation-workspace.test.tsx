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
    onReference,
  }: {
    onReference?: typeof takeReference;
  }) => {
    takeReference = onReference;
    return <div>历史消息</div>;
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
      execution_revision: 0,
    } as API.SessionView,
  });
  render(<ConversationWorkspace {...props} />);
  expect(
    screen.getByRole("link", { name: "打开画布" }).getAttribute("href"),
  ).toBe("/canvas?canvas_id=target");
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
  expect(screen.getAllByText("热门技能")).toHaveLength(1);
  expect(screen.getAllByText("创作灵感")).toHaveLength(2);
  expect(screen.getByText(featured.description)).toBeTruthy();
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
  expect(screen.getAllByText("创作灵感")).toHaveLength(3);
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

it("只为最近完成的对话提供仍可用的原版推荐，点选不自动发送", () => {
  const method = {
    ...featured,
    builtin_name: "material-check",
    resource_hash: "d".repeat(64),
    name: "素材说明核查",
    role: "continuity_reviewer",
  };
  const opts = {
    summaries: [{ root_run_id: "run" }] as ConversationController["summaries"],
    runMap: {
      run: {
        snapshot: { state: { status: "completed" } },
        intent: {
          recommended_pins: [
            { name: method.builtin_name, digest: method.resource_hash },
          ],
        },
      },
    } as unknown as ConversationController["runMap"],
    skills: [featured, method],
  };
  const c = setup(opts);
  const view = render(<ConversationWorkspace {...props} sessionID="one" />);
  expect(screen.queryByText(featured.name)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: method.name }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      expect.objectContaining({
        builtin_name: method.builtin_name,
        resource_hash: method.resource_hash,
      }),
    ],
  });
  expect(c.send).not.toHaveBeenCalled();
  expect(c.changeDraft).not.toHaveBeenCalled();
  for (const state of [
    { skills: [{ ...method, resource_hash: "e".repeat(64) }] },
    { skills: [] },
    { skills: [{ ...method, enabled: false }] },
    { methodFixed: true },
    { active: true },
    { denied: true },
  ]) {
    setup({ ...opts, ...state });
    view.rerender(<ConversationWorkspace {...props} sessionID="one" />);
    expect(screen.queryByRole("group", { name: "推荐技能" })).toBeNull();
  }
});
