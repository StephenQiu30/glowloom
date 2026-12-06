import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import type { GenerationSeed } from "@/components/generation/generation-input";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const state = (() => ({
  actor: "11111111-1111-4111-8111-111111111111",
  scope: "22222222-2222-4222-8222-222222222222",
  list: mockFn(),
  validate: mockFn(),
  ensure: mockFn(),
  seed: undefined as GenerationSeed | undefined,
}))();

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: state.actor } }),
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({ selected: { id: state.scope, writable: true } }),
}));

jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => mockFn(),
}));

jest.doMock("@/api/subjects", () => ({ listSubjects: state.list }));

jest.doMock("@/api/promptEditor", () => ({
  validatePromptFragment: state.validate,
}));

jest.doMock("@/components/subjects/unified-media", () => ({
  UnifiedSubjectMedia: () => <span>缩略图</span>,
}));

jest.doMock("@/api/projects", () => ({
  ensureIndependentCreation: state.ensure,
}));

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
}));

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default: (loader: () => Promise<unknown>) =>
    loader.toString().includes("rich-generation")
      ? (props: { seed: GenerationSeed }) => {
          state.seed = props.seed;
          return <p>项目创作编辑器</p>;
        }
      : (props: { onClose?: () => void; onSaved?: () => void }) => (
          <button onClick={props.onClose}>取消设置</button>
        ),
}));

const { HomeCreation } =
  require("@/app/_components/home-creation") as typeof import("@/app/_components/home-creation");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

function Page() {
  return (
    <SWRConfig value={{ provider: () => new Map() }}>
      <HomeCreation />
    </SWRConfig>
  );
}
const subject = {
  id: "33333333-3333-4333-8333-333333333333",
  owner_scope_id: state.scope,
  version_id: "44444444-4444-4444-8444-444444444444",
  revision: 1,
  name: "几何主体",
  description: "合成几何图",
  primary: {
    binding_id: "55555555-5555-4555-8555-555555555555",
    asset_id: "66666666-6666-4666-8666-666666666666",
    asset_revision: 1,
    kind: "image",
    mime_type: "image/png",
    file_name: "geometry.png",
  },
  references: [],
  favorite: false,
  created_at: "2026-10-28T00:00:00Z",
  updated_at: "2026-10-28T00:00:00Z",
};
let finishContext: (project: unknown) => void;

async function resolveContext() {
  await act(async () =>
    finishContext({
      id: "88888888-8888-4888-8888-888888888888",
      canvas_id: null,
      name: "独立创作",
      aspect_ratio: "16:9",
      style_key: null,
      revision: 1,
      update_time: "2026-11-06T00:00:00Z",
    }),
  );
}

beforeEach(() => {
  state.ensure.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishContext = resolve;
      }),
  );
  state.scope = "22222222-2222-4222-8222-222222222222";
  setCreationScope(state.scope);
  state.seed = undefined;
  state.list.mockResolvedValue({
    current_actor_id: state.actor,
    current_scope_id: state.scope,
    items: [subject],
    page: 1,
    page_size: 24,
    total: 1,
    capabilities: { intelligent_voice: { available: false } },
  });
});

it("参考入口重试准备独立上下文，不展示项目选择或未授权素材", async () => {
  let rejectContext!: (error: Error) => void;
  state.ensure.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectContext = reject;
      }),
  );
  render(<Page />);
  await waitFor(() => expect(state.ensure).toHaveBeenCalledTimes(1));
  await act(async () => rejectContext(new Error("创作空间暂不可用")));
  fireEvent.click(await screen.findByRole("button", { name: "添加参考" }));
  await waitFor(() => expect(state.ensure).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("button", { name: /选择.*项目/ })).toBeNull();
  expect(screen.queryByRole("option", { name: "上传参考内容" })).toBeNull();
  expect(screen.queryByRole("option", { name: "从参考素材添加" })).toBeNull();
  expect(state.validate).not.toHaveBeenCalled();
});

it("切换空间不会将原空间的未提交主体身份带入新项目", async () => {
  const page = render(<Page />);
  const trigger = await screen.findByRole("button", {
    name: "添加主体或素材引用",
  });
  await waitFor(() => expect(trigger).toHaveProperty("disabled", false));
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("option", { name: /几何主体/ }));
  await waitFor(() =>
    expect(
      screen
        .getByRole("textbox", { name: "创作提示词" })
        .querySelector("[data-reference-slot]")?.textContent,
    ).toBe("缩略图几何主体"),
  );
  state.scope = "77777777-7777-4777-8777-777777777777";
  act(() => {
    setCreationScope(state.scope);
    page.rerender(<Page />);
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "添加参考" })).toBeTruthy(),
  );
  await resolveContext();
  await screen.findByText("项目创作编辑器");
  expect(state.seed?.composer?.references ?? []).toHaveLength(0);
  expect(JSON.stringify(state.seed)).not.toContain(subject.id);
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  jest.clearAllMocks();
});

it.each(["创建主体", "全部主体"])(
  "未选项目时@进入%s，取消返回正文和焦点",
  async (entry) => {
    render(<Page />);
    const editor = await screen.findByRole("textbox", { name: "创作提示词" });
    fireEvent.paste(editor, {
      clipboardData: { files: [], getData: () => "保留正文 @" },
    });
    fireEvent.click(await screen.findByRole("option", { name: entry }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: entry === "创建主体" ? "取消设置" : "Close",
      }),
    );
    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(editor.textContent).toBe("保留正文 @");
    expect(state.validate).not.toHaveBeenCalled();
    expect(state.seed).toBeUndefined();
  },
);

it("可引用当前空间主体，独立上下文就绪时完整绑定随草稿传入", async () => {
  render(<Page />);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "添加主体或素材引用" }),
    ).toHaveProperty("disabled", false),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "添加主体或素材引用" }),
  );
  fireEvent.click(await screen.findByRole("option", { name: /几何主体/ }));
  await waitFor(() =>
    expect(
      screen
        .getByRole("textbox", { name: "创作提示词" })
        .querySelector("[data-reference-slot]")?.textContent,
    ).toBe("缩略图几何主体"),
  );
  const trigger = screen
    .getByText("几何主体")
    .closest("[data-slot=hover-card-trigger]")!;
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  expect(
    await screen.findByRole("button", { name: "查看参考详情：几何主体" }),
  ).toBeTruthy();
  fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
  expect(state.seed).toBeUndefined();
  expect(state.validate).not.toHaveBeenCalled();
  await resolveContext();
  await screen.findByText("项目创作编辑器");
  expect(state.seed?.composer?.references[0].source).toMatchObject({
    kind: "subject",
    sourceId: subject.id,
    sourceVersion: subject.version_id,
    media: [{ bindingId: subject.primary.binding_id }],
  });
});

it("图片主体引用切至视频不泄漏，返回图片仍有同一引用", async () => {
  render(<Page />);
  const trigger = await screen.findByRole("button", {
    name: "添加主体或素材引用",
  });
  await waitFor(() => expect(trigger).toHaveProperty("disabled", false));
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("option", { name: /几何主体/ }));
  await waitFor(() =>
    expect(
      screen.getByLabelText("创作提示词").querySelector("[data-reference-slot]")
        ?.textContent,
    ).toBe("缩略图几何主体"),
  );
  expect(screen.getByRole("button", { name: "开始生成" })).toHaveProperty(
    "disabled",
    false,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "创作类型" }), {
    key: "ArrowDown",
  });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "视频生成" }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("创作提示词").textContent).toBe(""),
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "创作类型" }), {
    key: "ArrowDown",
  });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "图片生成" }),
  );
  await waitFor(() =>
    expect(
      screen.getByLabelText("创作提示词").querySelector("[data-reference-slot]")
        ?.textContent,
    ).toBe("缩略图几何主体"),
  );
  await resolveContext();
  await screen.findByText("项目创作编辑器");
  expect(state.seed?.composer?.references).toHaveLength(1);
  expect(JSON.stringify(state.seed?.composer?.references)).toContain(
    subject.id,
  );
});
