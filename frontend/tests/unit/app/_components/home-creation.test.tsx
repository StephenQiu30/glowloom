import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { RichGeneration } from "@/components/generation/rich-generation";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const state = (() => ({
  session: null as { actor: { id: string } } | null,
  save: jest.fn<() => Promise<boolean>>(),
  opened: [] as { capability: string; draftID?: string }[],
  login: mockFn(),
  push: mockFn(),
  projectID: "test-project",
  readOnlyReason: "",
  generatedID: undefined as string | undefined,
  attach: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
}))();

jest.doMock("@/api/agent", () => ({ attachAgentOperation: state.attach }));
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => state.session,
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    selected: {
      id: "22222222-2222-4222-8222-222222222222",
      writable: !state.readOnlyReason,
      kind: state.readOnlyReason ? "team" : "personal",
      read_only_reason: state.readOnlyReason,
      name: "映光",
    },
  }),
}));

jest.doMock("@/api/projects", () => ({
  listProjects: mockFn(async () => ({ items: [], next_cursor: null })),
  ensureIndependentCreation: mockFn(async () => ({
    id: "33333333-3333-4333-8333-333333333333",
    canvas_id: null,
    name: "独立创作",
    aspect_ratio: "16:9",
    style_key: null,
    revision: 1,
    update_time: "2026-11-06T00:00:00Z",
  })),
}));

jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => state.login,
}));

jest.doMock("@/components/projects/new-canvas-button", () => ({
  NewCanvasButton: () => <Button>新建画布</Button>,
}));

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: state.push }),
}));

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default: (loader: () => unknown) =>
    loader.toString().includes("conversation-workspace")
      ? ConversationWorkspace
      : WorkspaceStub,
}));

jest.doMock("@/components/projects/project-picker", () => ({
  ProjectPicker: ({
    onChange,
    disabled,
    open,
  }: {
    onChange: (p: { id: string; name: string }) => void;
    disabled: boolean;
    open: boolean;
  }) => (
    <Button
      disabled={disabled}
      aria-expanded={open}
      onClick={() => onChange({ id: state.projectID, name: "验证项目" })}
    >
      选择验证项目
    </Button>
  ),
}));

const { Button } =
  require("@/components/ui/button") as typeof import("@/components/ui/button");
const { ConversationWorkspace } =
  require("@/components/conversations/conversation-workspace") as typeof import("@/components/conversations/conversation-workspace");
const { ConversationProvider } =
  require("@/components/conversations/conversation-context") as typeof import("@/components/conversations/conversation-context");
const { HomeCreation } =
  require("@/app/_components/home-creation") as typeof import("@/app/_components/home-creation");

function WorkspaceStub(props: React.ComponentProps<typeof RichGeneration>) {
  const { onCloseGuard } = props;
  useEffect(() => {
    state.opened.push({
      capability: props.seed.capability,
      draftID: props.draftID,
    });
    props.onDraftReady?.(
      props.draftID ?? state.generatedID ?? `${props.seed.capability}-draft`,
    );
    // This test verifies the page's save-before-switch contract; editor persistence has its own real tests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    onCloseGuard?.(state.save);
    return () => onCloseGuard?.(null);
  }, [onCloseGuard]);
  return (
    <div>
      <p>{props.seed.capability} 富文本编辑器</p>
      {props.headerActions}
      {props.projectControl}
      <Button onClick={() => props.onLock?.(true)}>冻结报价</Button>
      <Button
        onClick={() =>
          props.onOperationReady?.(
            "44444444-4444-4444-8444-444444444444",
            "55555555-5555-4555-8555-555555555555",
          )
        }
      >
        任务已确认
      </Button>
    </div>
  );
}
function Page() {
  return <HomeCreation />;
}
beforeEach(() => {
  state.session = null;
  state.readOnlyReason = "";
  state.projectID = "test-project";
  state.generatedID = undefined;
  localStorage.clear();
  state.opened = [];
  state.save.mockReset().mockResolvedValue(true);
  state.login.mockReset();
  state.push.mockReset();
  state.attach.mockReset().mockResolvedValue({
    id: "66666666-6666-4666-8666-666666666666",
    project_id: "33333333-3333-4333-8333-333333333333",
  });
});
afterEach(cleanup);

it.each([
  ["viewer", "联系团队管理员"],
  ["archived", "团队已归档"],
  ["governance_blocked", "等待所有权接管"],
])("团队只读首页不初始化创作表单，说明原因 %s", (reason, label) => {
  state.session = { actor: { id: "test-actor" } };
  state.readOnlyReason = reason;
  render(<Page />);
  expect(screen.getByText(new RegExp(label))).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "浏览团队资产" }).getAttribute("href"),
  ).toBe("/assets");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "新建画布" })).toBeNull();
  expect(state.opened).toHaveLength(0);
});

it("登录后直接进入生图和生视频，不显示项目选择器", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  expect(screen.queryByRole("button", { name: /选择.*项目/ })).toBeNull();
  await tab("视频生成");
  await screen.findByText("video 富文本编辑器");
  expect(screen.queryByRole("button", { name: /选择.*项目/ })).toBeNull();
});

it("首页生成受理后只提交任务标识并进入所属对话", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(
    <ConversationProvider>
      <Page />
    </ConversationProvider>,
  );
  await screen.findByText("image 富文本编辑器");
  fireEvent.click(screen.getByRole("button", { name: "任务已确认" }));
  await waitFor(() =>
    expect(state.push).toHaveBeenCalledWith(
      "/conversations/66666666-6666-4666-8666-666666666666?sourceScope=22222222-2222-4222-8222-222222222222",
    ),
  );
  expect(state.attach).toHaveBeenCalledWith(
    { pid: "33333333-3333-4333-8333-333333333333" },
    { operation_id: "44444444-4444-4444-8444-444444444444" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

it("首页生成受理后若对话同步失败，仍可用原回执访问作品", async () => {
  state.attach.mockRejectedValueOnce(new Error("暂不可用"));
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("视频生成");
  await screen.findByText("video 富文本编辑器");
  expect(state.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "任务已确认" }));
  await waitFor(() => expect(state.push).toHaveBeenCalledTimes(1));
  expect(state.push).toHaveBeenCalledWith(
    "/conversations?projectId=33333333-3333-4333-8333-333333333333&scope=22222222-2222-4222-8222-222222222222&draft=55555555-5555-4555-8555-555555555555&operation=44444444-4444-4444-8444-444444444444&type=video",
  );
});

async function tab(name: string) {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "创作类型" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "创作类型" }), {
    key: "ArrowDown",
  });
  const item = await screen.findByRole("menuitemradio", {
    name: new RegExp(name),
  });
  await act(async () => {
    fireEvent.click(item);
  });
}

it("使用紧凑类型菜单，游客切换输入不丢失且没有推荐技能行", async () => {
  render(<Page />);
  expect(screen.getByRole("button", { name: "创作类型" })).toBeTruthy();
  fireEvent.paste(await screen.findByLabelText("创作提示词"), {
    clipboardData: { files: [], getData: () => "保留这段想法" },
  });
  await tab("视频生成");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "创作类型" }).textContent,
    ).toContain("视频生成"),
  );
  expect(screen.getByLabelText("创作提示词")).toHaveProperty("textContent", "");
  await tab("图片生成");
  expect(screen.getByLabelText("创作提示词").textContent).toBe("保留这段想法");
  fireEvent.click(screen.getByRole("button", { name: "开始生成" }));
  expect(state.login).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText("推荐提示技能")).toBeNull();
  expect(state.opened).toEqual([]);
});

it("访客发送 Agent 对话时打开登录", async () => {
  render(<Page />);
  await tab("Agent 模式");
  expect(screen.queryByText(/暂未开放/)).toBeNull();
  fireEvent.paste(await screen.findByLabelText("对话创作输入"), {
    clipboardData: { files: [], getData: () => "海边海报" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  expect(state.login).toHaveBeenCalledTimes(1);
});

it("保存未确认禁止切换，确认后按类型恢复原草稿指针", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  state.save.mockResolvedValue(false);
  await tab("视频生成");
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(screen.getByText("image 富文本编辑器")).toBeTruthy();
  expect(state.opened).toHaveLength(1);
  state.save.mockResolvedValue(true);
  await tab("视频生成");
  await screen.findByText("video 富文本编辑器");
  await tab("图片生成");
  await screen.findByText("image 富文本编辑器");
  expect(state.opened.at(-1)).toEqual({
    capability: "image",
    draftID: "image-draft",
  });
});

it("报价冻结期间不能切换类型或工作模式", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  fireEvent.click(await screen.findByRole("button", { name: "冻结报价" }));
  expect(screen.getByRole("button", { name: "创作类型" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("radio", { name: "画布" })).toHaveProperty(
    "disabled",
    true,
  );
});

it("切换画布后保留输入，再切回生成仍可编辑且不提交请求", async () => {
  render(<Page />);
  fireEvent.paste(await screen.findByLabelText("创作提示词"), {
    clipboardData: { files: [], getData: () => "一片安静的海" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "画布" }));
  await waitFor(() =>
    expect(screen.getByLabelText("对话创作输入").textContent).toBe(""),
  );
  expect(screen.getByRole("button", { name: "新建画布" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.paste(screen.getByLabelText("对话创作输入"), {
    clipboardData: { files: [], getData: () => "，傍晚" },
  });
  expect(screen.getByLabelText("对话创作输入").textContent).toBe("，傍晚");
  fireEvent.click(screen.getByRole("radio", { name: "生成" }));
  await waitFor(() =>
    expect(screen.getByLabelText("创作提示词").textContent).toBe(
      "一片安静的海",
    ),
  );
  fireEvent.click(screen.getByRole("radio", { name: "画布" }));
  expect((await screen.findByLabelText("对话创作输入")).textContent).toBe(
    "，傍晚",
  );
  expect(state.login).not.toHaveBeenCalled();
  expect(state.opened).toEqual([]);
});

it("生成 Agent 和新画布分别恢复文字，切换入口不触发发送", async () => {
  render(<Page />);
  await tab("Agent 模式");
  const paste = async (text: string) =>
    fireEvent.paste(await screen.findByLabelText("对话创作输入"), {
      clipboardData: { files: [], getData: () => text },
    });
  const switchTo = async (mode: string, text: string) => {
    const toggle = screen.getByRole("radio", { name: mode });
    await waitFor(() => expect(toggle).toHaveProperty("disabled", false));
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(screen.getByLabelText("对话创作输入").textContent).toBe(text);
    });
  };
  await paste("写一段海边对白");
  await switchTo("画布", "");
  await paste("画三个分镜");
  await switchTo("生成", "写一段海边对白");
  await switchTo("画布", "画三个分镜");
  expect(state.login).not.toHaveBeenCalled();
  expect(state.push).not.toHaveBeenCalled();
});

it("六类文字草稿往返隔离，首次选择目标类型为空", async () => {
  render(<Page />);
  for (const name of [
    "图片生成",
    "视频生成",
    "Agent 模式",
    "音乐生成",
    "音频生成",
    "数字人",
  ]) {
    await tab(name);
    const editor = await screen.findByLabelText(
      name === "Agent 模式" ? "对话创作输入" : "创作提示词",
    );
    expect(editor.textContent).toBe("");
    fireEvent.paste(editor, {
      clipboardData: { files: [], getData: () => name + "独立内容" },
    });
  }
  for (const name of [
    "图片生成",
    "视频生成",
    "Agent 模式",
    "音乐生成",
    "音频生成",
    "数字人",
  ]) {
    await tab(name);
    expect(
      (
        await screen.findByLabelText(
          name === "Agent 模式" ? "对话创作输入" : "创作提示词",
        )
      ).textContent,
    ).toBe(name + "独立内容");
  }
});

it("账号切换立即隔离独立创作的草稿指针", async () => {
  state.session = { actor: { id: "account-a" } };
  const page = render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await screen.findByText("image 富文本编辑器");
  await tab("视频生成");
  await screen.findByText("video 富文本编辑器");
  await tab("图片生成");
  await screen.findByText("image 富文本编辑器");
  expect(state.opened.at(-1)?.draftID).toBe("image-draft");
  state.session = { actor: { id: "account-b" } };
  page.rerender(<Page />);
  await screen.findByText("image 富文本编辑器");
  expect(state.opened.at(-1)?.draftID).toBeUndefined();
});

it("音频可直接创作，也可切换到项目工作区", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("音频生成");
  expect(screen.queryByRole("button", { name: "添加参考素材" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "添加主体或素材引用" }),
  ).toBeNull();
  expect(await screen.findByText("audio 富文本编辑器")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "选择验证项目" }));
  await screen.findByText("audio 富文本编辑器");
  await tab("视频生成");
  await screen.findByText("video 富文本编辑器");
  await tab("音频生成");
  await screen.findByText("audio 富文本编辑器");
  expect(state.opened.at(-1)).toEqual({
    capability: "audio",
    draftID: "audio-draft",
  });
});

it("动作模仿未选项目时解释双参考要求，选择项目后进入视频工作区", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("动作模仿");
  expect(screen.queryByRole("textbox", { name: "创作提示词" })).toBeNull();
  expect(
    await screen.findByText(/选择项目后添加角色图片与动作视频/),
  ).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "选择验证项目" }));
  await screen.findByText("video 富文本编辑器");
  expect(state.opened.at(-1)?.capability).toBe("video");
});

it("数字人台词与音乐选项各自保留且不进入其他类型", async () => {
  render(<Page />);
  await tab("数字人");
  fireEvent.paste(await screen.findByLabelText("创作提示词"), {
    clipboardData: { files: [], getData: () => "你好，欢迎来到这里" },
  });
  fireEvent.click(screen.getByRole("button", { name: "生成参数" }));
  expect(screen.getByText(/选择项目后添加角色图片与讲话音频/)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await tab("音乐生成");
  fireEvent.click(screen.getByRole("button", { name: "生成参数" }));
  expect(screen.getByLabelText("创作提示词").textContent).toBe("");
  fireEvent.click(screen.getByRole("radio", { name: "纯音乐" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await tab("数字人");
  expect(screen.getByLabelText("创作提示词").textContent).toBe(
    "你好，欢迎来到这里",
  );
  expect(screen.queryByRole("radio", { name: "纯音乐" })).toBeNull();
  await tab("音乐生成");
  fireEvent.click(screen.getByRole("button", { name: "生成参数" }));
  expect(
    screen.getByRole("radio", { name: "纯音乐" }).getAttribute("aria-checked"),
  ).toBe("true");
});

it("项目音频草稿页面内复用，重新打开不复用本机指针", async () => {
  state.session = { actor: { id: "voice-owner" } };
  state.generatedID = "47b69106-3c3e-44ca-a50a-a89108d1c6c1";
  let view = render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("音频生成");
  fireEvent.click(await screen.findByRole("button", { name: "选择验证项目" }));
  await screen.findByText("audio 富文本编辑器");
  await tab("视频生成");
  await screen.findByText("video 富文本编辑器");
  await tab("音频生成");
  await screen.findByText("audio 富文本编辑器");
  expect(state.opened.at(-1)?.draftID).toBe(state.generatedID);
  view.unmount();
  view = render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("音频生成");
  fireEvent.click(await screen.findByRole("button", { name: "选择验证项目" }));
  await screen.findByText("audio 富文本编辑器");
  expect(state.opened.at(-1)?.draftID).toBeUndefined();
  view.unmount();
  state.session = { actor: { id: "other-owner" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("音频生成");
  fireEvent.click(await screen.findByRole("button", { name: "选择验证项目" }));
  await screen.findByText("audio 富文本编辑器");
  expect(state.opened.at(-1)?.draftID).toBeUndefined();
});

it("访客登录后分别保留 Agent 和画布正文，无需另选项目", async () => {
  const view = render(
    <ConversationProvider>
      <Page />
    </ConversationProvider>,
  );
  await tab("Agent 模式");
  fireEvent.paste(await screen.findByLabelText("对话创作输入"), {
    clipboardData: { files: [], getData: () => "访客尚未发送的正文" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "画布" }));
  await waitFor(() =>
    expect(screen.getByLabelText("对话创作输入").textContent).toBe(""),
  );
  fireEvent.paste(screen.getByLabelText("对话创作输入"), {
    clipboardData: { files: [], getData: () => "访客画布草稿" },
  });
  state.session = { actor: { id: "signed-in" } };
  view.rerender(
    <ConversationProvider>
      <Page />
    </ConversationProvider>,
  );
  await screen.findByText("image 富文本编辑器");
  await tab("Agent 模式");
  expect((await screen.findByLabelText("对话创作输入")).textContent).toBe(
    "访客尚未发送的正文",
  );
  fireEvent.click(screen.getByRole("radio", { name: "画布" }));
  await waitFor(() =>
    expect(screen.getByLabelText("对话创作输入").textContent).toBe(
      "访客画布草稿",
    ),
  );
  expect(screen.queryByRole("button", { name: "选择验证项目" })).toBeNull();
});

it("keeps independent Agent input when a different tool selects a business project", async () => {
  state.session = { actor: { id: "draft-owner" } };
  render(
    <ConversationProvider>
      <Page />
    </ConversationProvider>,
  );
  await screen.findByText("image 富文本编辑器");
  await tab("Agent 模式");
  fireEvent.paste(await screen.findByLabelText("对话创作输入"), {
    clipboardData: { files: [], getData: () => "独立对话草稿" },
  });
  await tab("音频生成");
  fireEvent.click(await screen.findByRole("button", { name: "选择验证项目" }));
  await screen.findByText("audio 富文本编辑器");
  await tab("Agent 模式");
  await screen.findByLabelText("对话创作输入");
  expect(screen.queryByRole("button", { name: "选择验证项目" })).toBeNull();
  expect((await screen.findByLabelText("对话创作输入")).textContent).toBe(
    "独立对话草稿",
  );
});

it("3D 预览切换输入与纹理参数，不能发起生成", async () => {
  state.session = { actor: { id: "test-actor" } };
  render(<Page />);
  await screen.findByText("image 富文本编辑器");
  await tab("3D 生成");
  expect(await screen.findByLabelText("正视图")).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "生成纹理" }));
  expect(screen.queryByText("纹理精度")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "文生 3D" }), {
    button: 0,
  });
  expect(screen.getByRole("textbox", { name: "模型描述" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "生成" })).toHaveProperty(
    "disabled",
    true,
  );
});
