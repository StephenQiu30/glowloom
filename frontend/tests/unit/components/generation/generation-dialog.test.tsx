import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { CanvasReferenceSource } from "@/components/generation/reference-source";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

const api = (() => ({
  models: mockFn(),
  quote: mockFn(),
  estimate: mockFn(),
  confirm: mockFn(),
  get: mockFn(),
  text: mockFn(),
  download: mockFn(),
  list: mockFn(),
  cancel: mockFn(),
  recover: mockFn(),
  identity: mockFn(),
  preferences: mockFn(),
  create: mockFn(),
  save: mockFn(),
  current: mockFn(),
  resolve: mockFn(),
  preview: mockFn(),
  validate: mockFn(),
  upload: mockFn(),
  uploadResult: mockFn(),
  drafts: mockFn(),
  branchList: mockFn(),
  branchWrite: mockFn(),
}))();

jest.doMock("file-saver", () => ({ saveAs: api.download }));

jest.doMock("@/api/identity", () => ({
  getSession: api.identity,
  getMyPreferences: api.preferences,
}));

jest.doMock("@/api/models", () => ({ listProjectModels: api.models }));

jest.doMock("@/api/operations", () => ({
  createFreeQuote: api.quote,
  estimateGeneration: api.estimate,
  confirmOperationQuote: api.confirm,
  getOperation: api.get,
  getOperationText: api.text,
  listProjectOperations: api.list,
  cancelOperation: api.cancel,
  recoverOperation: api.recover,
}));

jest.doMock("@/api/promptEditor", () => ({
  validatePromptFragment: api.validate,
  createPromptDraft: api.create,
  savePromptDraft: api.save,
  readPromptDraft: mockFn(),
  listPromptDrafts: api.drafts,
  currentPromptSubmission: api.current,
  resolvePromptSubmission: api.resolve,
  resolvePromptUpload: api.uploadResult,
}));

jest.doMock("@/api/media", () => ({
  getMediaPreview: api.preview,
  uploadMediaAsset: api.upload,
}));

jest.doMock("@/components/generation/draft-save", () => ({
  ...jest.requireActual<typeof import("@/components/generation/draft-save")>(
    "@/components/generation/draft-save",
  ),
  branchJournal: {
    list: api.branchList,
    write: api.branchWrite,
    remove: async () => true,
  },
}));

jest.doMock("@/components/projects/project-picker", () => ({
  ProjectPicker: () => null,
}));

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => null,
  ProjectMediaPicker: () => null,
}));

const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { GenerationDialog } =
  require("@/components/generation/generation-dialog") as typeof import("@/components/generation/generation-dialog");
const { TaskDetail } =
  require("@/components/generation/task-detail") as typeof import("@/components/generation/task-detail");
const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const { RichGeneration } =
  require("@/components/generation/rich-generation") as typeof import("@/components/generation/rich-generation");
const { draftRequest } =
  require("@/components/generation/draft-save") as typeof import("@/components/generation/draft-save");
const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { mediaBinding } =
  require("@/components/generation/reference-controls") as typeof import("@/components/generation/reference-controls");

const id = "11111111-1111-4111-8111-111111111111";
const version = "44444444-4444-4444-8444-444444444444";
const project = {
  id: "22222222-2222-4222-8222-222222222222",
  canvas_id: "33333333-3333-4333-8333-333333333333",
  name: "验证项目",
  aspect_ratio: "16:9",
  style_key: null,
  revision: 1,
  update_time: "2026-10-13T00:00:00Z",
};
let current: API.SubmissionCurrent;
let quote: API.QuoteResponse;
function saved(body: API.DraftRequest) {
  return {
    draft_id: id,
    revision: body.expected_revision! + 1,
    draft_hash: "draft-hash",
    input_hash: "input-hash",
    draft: {
      ...body.draft,
      mode: body.draft?.mode ?? null,
      modelVersion: body.draft?.modelVersion ?? null,
    },
  };
}
beforeEach(() => {
  resetTestMocks();
  api.branchList.mockResolvedValue([]);
  api.branchWrite.mockResolvedValue(undefined);
  api.validate.mockResolvedValue({});
  api.estimate.mockResolvedValue({
    credits: "2.4",
    kind: "estimate",
    basis: "per_image",
    quantity: "2",
  });
  api.uploadResult.mockResolvedValue({ found: false });
  current = { epoch: 0 };
  quote = {
    operation_id: id,
    quote_micros: 100,
    available_micros: 1000,
    confirmable: true,
    expires_at: "2099-01-01",
    confirm_key: "confirm-key",
    submission_id: id,
  };
  api.identity.mockResolvedValue({ actor: { id } });
  api.preferences.mockResolvedValue({
    prompt_suffix: "",
    theme: "system",
    revision: "1",
  });
  api.create.mockImplementation(async (_, body) => saved(body));
  api.save.mockImplementation(async (_, body) => saved(body));
  api.current.mockImplementation(async () => current);
  api.resolve.mockImplementation(async () => (current = { epoch: 2 }));
  api.quote.mockImplementation(async (_, body) => {
    current = {
      epoch: 1,
      submission: {
        id,
        state: "quoted",
        operation_id: id,
        confirm_key: "confirm-key",
        input_source: body.input_source,
        quote,
      },
    };
    return quote;
  });
  api.confirm.mockImplementation(async () => {
    current = {
      ...current,
      submission: { ...current.submission, state: "accepted" },
    };
    return { reservation_id: id, budget_revision: 2, available_micros: 900 };
  });
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "completed",
    inputs: [],
    outputs: [],
  });
  api.preview.mockResolvedValue({
    asset: { id, project_id: project.id, kind: "image", revision: 3 },
  });
  api.models.mockResolvedValue({
    items: [
      {
        id,
        key: "actual",
        display_name: "真实模型",
        capability: "image.generate",
        status: "active",
        provider_status: "active",
        credential_present: true,
        available: true,
        mode_availability: [
          { mode: "text_to_image", available: true },
          { mode: "text2audio", available: true },
        ],
        current_version: {
          id: version,
          modes: ["text_to_image"],
          limits: { max_outputs: 4 },
          param_schema: [],
        },
      },
    ],
  });
});
afterEach(cleanup);
it("音乐空目录保留纯音乐草稿，不显示文本朗读", async () => {
  api.models.mockResolvedValue({ items: [] });
  const composer = {
    ...emptyPromptDraft(),
    mode: "music_instrumental",
    params: { duration_ms: 60000 },
  };
  render(
    <RichGeneration
      projectID={project.id}
      seed={{
        project,
        capability: "audio",
        creationType: "music",
        prompt: "",
        composer,
      }}
      presentation="home"
    />,
  );
  await screen.findByLabelText("音乐创作编辑器");
  expect(screen.getByText("纯音乐")).toBeTruthy();
  expect(screen.queryByText("文本朗读")).toBeNull();
  expect(api.create.mock.calls[0][1].draft.mode).toBe("music_instrumental");
  expect(api.quote).not.toHaveBeenCalled();
});

it("动作模仿通过统一参考入口添加内容且没有可见正文", async () => {
  api.models.mockResolvedValue({ items: [] });
  const composer = { ...emptyPromptDraft(), mode: "motion" };
  render(
    <RichGeneration
      projectID={project.id}
      seed={{
        project,
        capability: "video",
        creationType: "motion",
        prompt: "",
        composer,
      }}
      presentation="home"
    />,
  );
  await screen.findByLabelText("动作模仿创作编辑器");
  fireEvent.click(await screen.findByRole("button", { name: "添加参考" }));
  expect(
    await screen.findByRole("option", { name: "从参考素材添加" }),
  ).toBeTruthy();
  expect(screen.getByRole("option", { name: "上传参考内容" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "创作提示词" })).toBeNull();
  expect(api.quote).not.toHaveBeenCalled();
});

it("动作模仿用已发布模型的角色图片和驱动视频检查费用", async () => {
  const composer = {
    ...emptyPromptDraft(),
    mode: "motion",
    modelVersion: version,
  };
  const inputs = [
    mediaBinding({ id, kind: "image", revision: 3 }, "character_image"),
    mediaBinding(
      { id: project.canvas_id, kind: "video", revision: 2 },
      "driving_video",
    ),
  ];
  for (const input of inputs) {
    input.order = composer.references.length;
    composer.references.push(input);
    composer.labelState.allocations[input.id] = {
      labelKind: input.mediaKind,
      ordinal: 1,
    };
    composer.labelState.highWater[input.mediaKind] = 1;
  }
  api.models.mockResolvedValue({
    items: [
      {
        id: version,
        display_name: "动作模仿",
        key: "motion",
        capability: "video.generate",
        available: true,
        mode_availability: [{ mode: "motion", available: true }],
        input_roles: ["prompt", "character_image", "driving_video"],
        current_version: {
          id: version,
          modes: ["motion"],
          param_schema: [],
          limits: {
            max_outputs: 1,
            roles: {
              character_image: { types: ["image"], min_count: 1, max_count: 1 },
              driving_video: { types: ["video"], min_count: 1, max_count: 1 },
            },
          },
        },
      },
    ],
  });
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{
        project,
        prompt: "",
        capability: "video",
        creationType: "motion",
        composer,
      }}
    />,
  );
  await screen.findByLabelText("动作模仿创作编辑器");
  const quoteAction = screen.getByRole("button", { name: "检查费用" });
  await waitFor(() => expect(quoteAction.hasAttribute("disabled")).toBe(false));
  fireEvent.click(quoteAction);
  await waitFor(() => expect(api.quote).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][1].draft).toMatchObject({
    modelVersion: version,
    mode: "motion",
    references: inputs,
  });
  expect(api.confirm).not.toHaveBeenCalled();
});

it.each(["image", "video"] as const)(
  "首页 %s 的快捷引用和技能共用正文，打开工具不报价",
  async (capability) => {
    const onSkillShortcut = mockFn();
    api.drafts.mockResolvedValue({ items: [] });
    render(
      <RichGeneration
        projectID={project.id}
        presentation="home"
        seed={{ project, prompt: "", capability }}
        onSkillShortcut={onSkillShortcut}
      />,
    );
    const editor = await screen.findByRole("textbox", { name: "创作提示词" });
    const skills = screen.getByRole("button", { name: "使用创作技能" });
    await waitFor(() => expect(skills.hasAttribute("disabled")).toBe(false));
    fireEvent.click(skills);
    fireEvent.keyDown(editor, { key: "/" });
    expect(onSkillShortcut).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "引用参考" }));
    expect(
      await screen.findByRole("dialog", { name: "引用候选" }),
    ).toBeTruthy();
    expect(editor.textContent).toBe("@");
    expect(api.quote).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
  },
);

it.each([
  { capacity: 0, label: "暂无支持当前参考的模型" },
  { capacity: 1, label: "暂无支持当前参考的模型" },
  { capacity: 2, label: "真实模型" },
])(
  "角色造型按真实参考数量筛选模型且不丢弃草稿，容量 $capacity",
  async ({ capacity, label }) => {
    const catalog = await api.models();
    const model = catalog.items[0];
    if (capacity) {
      model.input_roles = ["reference_image"];
      model.current_version.limits.roles = {
        reference_image: { types: ["image"], max_count: capacity },
      };
    }
    catalog.items.unshift({
      ...model,
      id: project.id,
      display_name: "图层拆分模型",
      input_roles: ["reference_image"],
      mode_availability: [{ mode: "image_layers", available: true }],
      current_version: {
        ...model.current_version,
        id: project.id,
        modes: ["image_layers"],
        limits: { roles: { reference_image: { types: ["image"] } } },
      },
    });
    api.models.mockResolvedValue(catalog);
    const composer = emptyPromptDraft();
    composer.document.content[0].content = [{ type: "text", text: "蓝外套" }];
    for (const asset of [id, project.id]) {
      const binding = mediaBinding(
        { id: asset, kind: "image", revision: 3 },
        "reference_image",
      );
      binding.order = composer.references.length;
      composer.references.push(binding);
      composer.labelState.allocations[binding.id] = {
        labelKind: "image",
        ordinal: (composer.labelState.highWater.image = binding.order + 1),
      };
    }
    render(
      <RichGeneration
        projectID={project.id}
        presentation="home"
        seed={{
          prompt: "",
          capability: "image",
          creationType: "image",
          composer,
        }}
        allowImageLayers={false}
        renderReferenceControls={({ session, draft }) => (
          <button
            onClick={() => session.removeReference(draft.references[0].id)}
          >
            参考 {draft.references.length}
          </button>
        )}
      />,
    );
    const picker = await screen.findByRole("button", { name: "生成模型" });
    expect(picker.textContent).toContain(label);
    const two = await screen.findByRole("button", { name: "参考 2" });
    if (capacity < 2) {
      expect(
        screen
          .getByRole("button", { name: "检查费用" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(api.estimate).not.toHaveBeenCalled();
    }
    fireEvent.click(two);
    const one = await screen.findByRole("button", { name: "参考 1" });
    if (!capacity) fireEvent.click(one);
    await waitFor(() => expect(picker.textContent).not.toContain("暂无支持"));
    expect(
      screen.getByRole("textbox", { name: "创作提示词" }).textContent,
    ).toContain("蓝外套");
    expect(api.quote).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
  },
);

it("首页内联富文本保存正文且不提供放大弹窗，不触发报价", async () => {
  const onDraftReady = mockFn();
  api.drafts.mockResolvedValue({ items: [] });
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{ project, prompt: "首页初始正文", capability: "image" }}
      onDraftReady={onDraftReady}
    />,
  );
  const editor = await screen.findByRole("textbox", { name: "创作提示词" });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  expect(onDraftReady).toHaveBeenCalledWith(id);
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      getData: (type: string) => (type === "text/plain" ? "首页补充正文" : ""),
    },
  });
  expect(screen.queryByRole("button", { name: "更多工具" })).toBeNull();
  expect(screen.queryByRole("button", { name: "展开编辑器" })).toBeNull();
  await waitFor(() =>
    expect(
      JSON.stringify(api.save.mock.calls.at(-1)?.[1].draft.document),
    ).toContain("首页补充正文"),
  );
  expect(api.quote).not.toHaveBeenCalled();
  expect(api.confirm).not.toHaveBeenCalled();
});
async function open(reference = false, firstModeLabel = "text_to_image") {
  render(
    <GenerationDialog
      seed={{
        project,
        prompt: "清晨的海边",
        capability: "image",
        ...(reference
          ? { reference: { assetID: id, kind: "image" as const } }
          : {}),
      }}
      onClose={() => {}}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "生成模型" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: /真实模型/ }));
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: "生成模式" }).textContent,
    ).toContain(firstModeLabel),
  );
}

async function compactWorkspace(
  withReference = false,
  sources: CanvasReferenceSource[] = [],
  recovered = false,
  capability: "image" | "video" | "text" = "image",
  prompt = "保留同一富文本会话",
) {
  const draft = emptyPromptDraft();
  if (prompt)
    draft.document.content[0].content = [{ type: "text", text: prompt }];
  draft.modelVersion = version;
  draft.mode = capability === "video" ? "text2video" : "text_to_image";
  draft.params = { output_count: 1, aspect_ratio: "16:9" };
  const models = await api.models();
  if (withReference) {
    const binding = mediaBinding(
      { id, kind: "image", revision: 3 },
      "reference_image",
    );
    draft.references.push(binding);
    draft.labelState.highWater.image = 1;
    draft.labelState.allocations[binding.id] = {
      labelKind: "image",
      ordinal: 1,
    };
  }
  // The picker must accept images even before the first reference is bound.
  models.items[0].input_roles = ["reference_image"];
  models.items[0].current_version.limits.roles = {
    reference_image: { types: ["image"], max_count: 4 },
  };
  models.items[0].current_version.param_schema = [
    {
      field: "aspect_ratio",
      label: "画幅",
      type: "string",
      component: "select",
      enum: ["16:9", "1:1"],
    },
  ];
  if (capability === "video") {
    draft.params.duration_ms = 5000;
    models.items[0].current_version.param_schema.push({
      field: "duration_ms",
      label: "视频时长",
      type: "integer",
      component: "input",
      min: 3000,
      max: 10000,
    });
  }
  if (capability === "text") {
    draft.mode = "chat";
    draft.params = { temperature: 0.5, output_count: 1 };
    const model = models.items[0];
    model.capability = "text.generate";
    model.current_version.modes = ["chat"];
    model.mode_availability = [{ mode: "chat", available: true }];
    model.current_version.param_schema = [
      {
        field: "temperature",
        label: "温度",
        type: "number",
        component: "input",
        min: 0,
        max: 2,
        step: 0.1,
      },
    ];
  }
  api.models.mockResolvedValue(models);
  const pointer = {
    kind: "canvas_input" as const,
    canvas_id: project.canvas_id,
    node_id: id,
    canvas_revision: 7,
    input_revision: 2,
  };
  const canvas = {
    contextKey: `canvas/${id}`,
    draft,
    onChange: mockFn(),
    waitForNode: mockFn(async () => {}),
    referenceSources: sources,
    flush: mockFn(async () => pointer),
  };
  const props = {
    projectID: project.id,
    presentation: "canvas" as const,
    canvas,
    seed: {
      project,
      prompt: "",
      capability,
      source: {
        canvas_id: project.canvas_id,
        node_id: id,
        revision: 7,
      },
    },
  };
  if (recovered)
    current = {
      epoch: 1,
      submission: {
        id,
        state: "quoted",
        operation_id: id,
        confirm_key: "confirm-key",
        input_source: pointer,
        quote,
      },
    };
  const view = render(<RichGeneration {...props} />);
  if (recovered) await screen.findByRole("dialog", { name: "确认生成" });
  else await screen.findByRole("textbox", { name: "创作提示词" });
  if (!recovered)
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "生成" }).hasAttribute("disabled"),
      ).toBe(!prompt),
    );
  return { ...view, props, canvas, pointer };
}

it("画布紧凑呈现等新节点保存但不物化空输入，重渲染不重新初始化", async () => {
  const { props, canvas, rerender } = await compactWorkspace();
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  expect(editor.getAttribute("data-placeholder")).toBe(
    "上传参考图、输入文字或 @ 主体，描述你想生成的图片",
  );
  expect(editor.closest('[data-slot="composer-editor"]')).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "生成模型" }).textContent,
  ).toContain("真实模型");
  expect(screen.queryByRole("combobox", { name: "生成模式" })).toBeNull();
  expect(screen.queryByText("全能参考")).toBeNull();
  expect(canvas.flush).not.toHaveBeenCalled();
  expect(canvas.waitForNode).toHaveBeenCalledTimes(1);
  expect(canvas.waitForNode.mock.invocationCallOrder[0]).toBeLessThan(
    api.current.mock.invocationCallOrder[0],
  );
  expect(api.current.mock.calls[0][0]).toMatchObject({
    pid: project.id,
    owner_kind: "canvas_input",
    canvas_id: project.canvas_id,
    node_id: id,
  });
  expect(api.create).not.toHaveBeenCalled();
  rerender(<RichGeneration {...props} canvas={{ ...canvas }} />);
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
  expect(canvas.flush).not.toHaveBeenCalled();
  expect(canvas.waitForNode).toHaveBeenCalledTimes(1);
});

it("恢复标签页时遇到短暂网络错误仍可编辑，身份改变后锁定原草稿", async () => {
  const { canvas } = await compactWorkspace();
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  api.identity.mockRejectedValueOnce(
    new RequestError("dependency_unavailable", 503),
  );
  await act(async () => {
    fireEvent(document, new Event("visibilitychange"));
  });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  expect(canvas.onChange).not.toHaveBeenCalled();
  api.identity.mockResolvedValueOnce({ actor: { id: "other-actor" } });
  await act(async () => {
    fireEvent(window, new Event("online"));
  });
  expect(screen.queryByRole("textbox", { name: "创作提示词" })).toBeNull();
});

it("紧凑参数使用模型schema与候选上限，同一画布来源报价后才允许确认", async () => {
  const { canvas, pointer } = await compactWorkspace();
  const parameterTrigger = screen.getByRole("button", { name: "生成参数" });
  fireEvent.click(parameterTrigger);
  expect(screen.getByRole("radiogroup", { name: "画面比例" })).toBeTruthy();
  expect(parameterTrigger.textContent).toContain("16:9");
  expect(parameterTrigger.textContent).toContain("1张");
  expect(screen.queryByRole("button", { name: "生成数量" })).toBeNull();
  const countGroup = await screen.findByRole("radiogroup", {
    name: "生成数量",
  });
  expect(within(countGroup).getAllByRole("radio")).toHaveLength(4);
  fireEvent.click(within(countGroup).getByRole("radio", { name: "2" }));
  await waitFor(() =>
    expect(canvas.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ output_count: 2 }),
      }),
    ),
  );
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(parameterTrigger));
  expect(parameterTrigger.textContent).toContain("2张");
  const generate = screen.getByRole("button", { name: "生成" });
  fireEvent.click(generate);
  fireEvent.click(generate);
  await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(1));
  expect(api.quote).toHaveBeenCalledTimes(1);
  expect(api.quote.mock.calls[0][1].input_source).toEqual(pointer);
  expect(screen.queryByRole("dialog", { name: "确认生成" })).toBeNull();
});

it("没有可用模型时只显示模型入口，隐藏空参数菜单", async () => {
  api.models.mockResolvedValue({ items: [] });
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{ project, prompt: "保留正文", capability: "image" }}
    />,
  );
  await screen.findByRole("textbox", { name: "创作提示词" });
  expect(screen.getByRole("button", { name: "生成模型" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "生成参数" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "所属项目" })).toBeNull();
  expect(api.quote).not.toHaveBeenCalled();
});

it("画布视频按目录展示全能参考，保留文生视频提交模式和原正文", async () => {
  const models = await api.models();
  const video = models.items[0];
  const modes = ["text2video", "omni_reference"];
  video.capability = "video.generate";
  video.current_version.modes = modes;
  video.mode_availability = modes.map((mode) => ({
    mode,
    available: true,
  }));
  api.models.mockResolvedValue(models);
  const { canvas } = await compactWorkspace(false, [], false, "video");
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  expect(
    screen.getByRole("button", { name: "视频参考模式" }).textContent,
  ).toContain("全能参考");
  const options = screen.getByRole("button", { name: "生成参数" });
  expect(options.textContent).toContain("16:9");
  expect(options.textContent).toContain("5s");
  expect(screen.queryByRole("button", { name: "视频时长" })).toBeNull();
  expect(screen.queryByText("需要调整")).toBeNull();
  expect(canvas.draft.mode).toBe("text2video");
  expect(canvas.onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
  expect(editor.textContent).toContain("保留同一富文本会话");
  expect(api.quote).not.toHaveBeenCalled();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("画布视频在同一菜单调整画幅与时长，保留毫秒协议", async () => {
  const models = await api.models();
  const model = models.items[0];
  model.capability = "video.generate";
  model.current_version.modes = ["text2video"];
  model.mode_availability = [{ mode: "text2video", available: true }];
  const { canvas } = await compactWorkspace(false, [], false, "video");
  const trigger = screen.getByRole("button", { name: "生成参数" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "生成参数" });
  expect(
    within(dialog).getByRole("radiogroup", { name: "画面比例" }),
  ).toBeTruthy();
  const duration = within(dialog).getByRole("spinbutton", {
    name: "时长（秒）",
  });
  expect(duration).toHaveProperty("value", "5");
  fireEvent.change(duration, { target: { value: "8" } });
  expect(canvas.onChange.mock.calls.at(-1)?.[0].params).toEqual({
    aspect_ratio: "16:9",
    output_count: 1,
    duration_ms: 8000,
  });
  expect(trigger.textContent).toContain("8s");
  expect(api.quote).not.toHaveBeenCalled();
});

it("定位分镜或文本节点时不估算空白内容，不提交报价", async () => {
  jest.useFakeTimers();
  try {
    const { canvas } = await compactWorkspace(false, [], false, "text", "");
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(api.estimate).not.toHaveBeenCalled();
    expect(api.quote).not.toHaveBeenCalled();
    expect(canvas.flush).not.toHaveBeenCalled();
    expect(screen.queryByText("暂时无法估算")).toBeNull();
    expect(screen.queryByText("补全生成输入后估算")).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it("空白图片节点仍可按规格预估积分", async () => {
  await compactWorkspace(false, [], false, "image", "");
  await waitFor(() => expect(api.estimate).toHaveBeenCalled());
  expect(api.quote).not.toHaveBeenCalled();
});

it("文本节点底栏只保留模型和生成按钮，添加菜单可编辑参数和引用", async () => {
  api.estimate.mockResolvedValue({
    credits: "1.2",
    kind: "estimate",
    basis: "per_1k_tokens",
    quantity: "1",
  });
  const { canvas } = await compactWorkspace(false, [], false, "text");
  const toolbar = screen.getByRole("group", { name: "生成工具" });
  expect(
    within(toolbar)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["生成模型", "生成"]);
  expect(await within(toolbar).findByText("预计消耗 1.2 积分")).toBeTruthy();
  const add = screen.getByRole("button", { name: "添加参考" });
  fireEvent.click(add);
  fireEvent.click(await screen.findByRole("option", { name: "生成设置" }));
  const dialog = await screen.findByRole("dialog", { name: "生成设置" });
  const temperature = within(dialog).getByRole("spinbutton", { name: "温度" });
  expect(temperature).toHaveProperty("value", "0.5");
  expect(
    within(dialog).getByRole("combobox", { name: "生成数量" }),
  ).toBeTruthy();
  fireEvent.change(temperature, { target: { value: "0.8" } });
  expect(canvas.onChange.mock.calls.at(-1)?.[0].params).toEqual({
    temperature: 0.8,
    output_count: 1,
  });
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "生成设置" })).toBeNull(),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "创作提示词" }),
    ),
  );
  fireEvent.click(add);
  fireEvent.click(
    await screen.findByRole("option", { name: "提及素材或主体" }),
  );
  expect(await screen.findByRole("dialog", { name: "引用候选" })).toBeTruthy();
  expect(
    screen.getByRole("textbox", { name: "创作提示词" }).textContent,
  ).toContain("保留同一富文本会话");
  expect(api.quote).not.toHaveBeenCalled();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("画布空图片的快捷提及使用同一正文和引用候选，不触发报价", async () => {
  await compactWorkspace(false, [], false, "image", "");
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  fireEvent.click(screen.getByRole("button", { name: "引用参考" }));
  expect(await screen.findByRole("dialog", { name: "引用候选" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "主体" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "图片" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
  expect(editor.textContent).toBe("@");
  expect(api.quote).not.toHaveBeenCalled();
});

it("画布创作技能可从添加参考菜单打开，与斜线使用同一入口且保留正文", async () => {
  const { props, canvas, rerender } = await compactWorkspace();
  const openSkill = mockFn();
  rerender(<RichGeneration {...props} onSkillShortcut={openSkill} />);
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  fireEvent.click(screen.getByRole("button", { name: "添加参考" }));
  fireEvent.click(await screen.findByRole("option", { name: "使用创作技能" }));
  expect(openSkill).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "添加参考素材" })).toBeNull(),
  );
  fireEvent.keyDown(editor, { key: "/" });
  expect(openSkill).toHaveBeenCalledTimes(2);
  expect(editor.textContent).toBe("保留同一富文本会话");
  expect(canvas.onChange).not.toHaveBeenCalled();
  expect(api.quote).not.toHaveBeenCalled();
});

it.each(["image", "video", "text"] as const)(
  "画布 %s 加号展示三种来源，选择画布只切换输入模式",
  async (capability) => {
    const { props, canvas, rerender } = await compactWorkspace(
      false,
      [],
      false,
      capability,
    );
    const onStartReferenceSelection = mockFn();
    rerender(
      <RichGeneration
        {...props}
        canvas={{ ...canvas, onStartReferenceSelection }}
      />,
    );
    const editor = screen.getByRole("textbox", { name: "创作提示词" });
    const add = screen.getByRole("button", { name: "添加参考" });
    fireEvent.keyDown(add, { key: "Enter" });
    const choices = await screen.findAllByRole("menuitem");
    expect(choices.map((item) => item.textContent)).toEqual([
      capability === "image" ? "上传图片" : "上传参考内容",
      "从资产库添加",
      "从画布选择",
    ]);
    fireEvent.click(choices[2]);
    expect(onStartReferenceSelection).toHaveBeenCalledTimes(1);
    expect(editor.textContent).toBe("保留同一富文本会话");
    expect(canvas.onChange).not.toHaveBeenCalled();
    expect(api.quote).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "更多参考操作" }));
    expect(
      await screen.findByRole("option", { name: "复制正文与引用" }),
    ).toBeTruthy();
  },
);

it("紧凑加号与提及入口仍调用已有引用控制器", async () => {
  await compactWorkspace();
  fireEvent.click(screen.getByRole("button", { name: "添加参考" }));
  expect(await screen.findByRole("option", { name: "添加主体" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "上传参考内容" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "粘贴站内引用" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "提及素材或主体" }));
  expect(await screen.findByRole("dialog", { name: "引用候选" })).toBeTruthy();
  expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "创作提示词" }),
    ),
  );
  expect(screen.getByRole("option", { name: "主体" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "图片" })).toBeTruthy();
  expect(
    screen.queryByRole("option", { name: "搜索项目素材与主体" }),
  ).toBeNull();
});

it("@分类候选展示已连接内容，核验后替换为真实引用且不混入未连接素材", async () => {
  const linked = {
    nodeID: crypto.randomUUID(),
    edgeID: crypto.randomUUID(),
    title: "已连接海报",
    kind: "image" as const,
    assetID: id,
  };
  const { canvas, props, rerender } = await compactWorkspace(false, [
    linked,
    {
      nodeID: crypto.randomUUID(),
      title: "未连接海报",
      kind: "image",
      assetID: crypto.randomUUID(),
    },
  ]);
  rerender(
    <RichGeneration
      {...props}
      canvas={{ ...canvas, incomingSources: [linked] }}
    />,
  );
  api.preview.mockResolvedValue({
    asset: { id, project_id: project.id, kind: "image", revision: 3 },
  });
  fireEvent.click(screen.getByRole("button", { name: "提及素材或主体" }));
  expect(
    await screen.findByRole("option", { name: "已连接海报" }),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "图片引用候选" })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: "图片" }));
  expect(screen.queryByRole("option", { name: /未连接海报/ })).toBeNull();
  const submenu = await screen.findByRole("dialog", { name: "图片引用候选" });
  fireEvent.click(within(submenu).getByRole("option", { name: /已连接海报/ }));
  await waitFor(() =>
    expect(canvas.onChange.mock.calls.at(-1)?.[0].references).toEqual([
      expect.objectContaining({
        id: linked.edgeID,
        source: { kind: "media", sourceId: id, sourceVersion: "3" },
      }),
    ]),
  );
  expect(
    screen
      .getByRole("textbox", { name: "创作提示词" })
      .querySelectorAll("[data-prompt-reference]"),
  ).toHaveLength(1);
  expect(screen.queryByRole("dialog", { name: "引用候选" })).toBeNull();
});

it("@核验期间连接被移除时拒绝旧结果，不把断线素材加入正文", async () => {
  const linked = {
    nodeID: crypto.randomUUID(),
    edgeID: crypto.randomUUID(),
    title: "待核验海报",
    kind: "image" as const,
    assetID: id,
  };
  const { canvas, props, rerender } = await compactWorkspace();
  rerender(
    <RichGeneration
      {...props}
      canvas={{ ...canvas, incomingSources: [linked] }}
    />,
  );
  let resolve!: (value: { asset: API.AssetSummary }) => void;
  api.preview.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "提及素材或主体" }));
  fireEvent.click(await screen.findByRole("option", { name: "图片" }));
  const submenu = await screen.findByRole("dialog", { name: "图片引用候选" });
  fireEvent.click(within(submenu).getByRole("option", { name: /待核验海报/ }));
  await waitFor(() => expect(typeof resolve).toBe("function"));
  rerender(
    <RichGeneration {...props} canvas={{ ...canvas, incomingSources: [] }} />,
  );
  resolve({
    asset: { id, project_id: project.id, kind: "image", revision: 3 },
  });
  await findFeedback("参考连接或来源已变化");
  expect(canvas.onChange.mock.calls.at(-1)?.[0].references ?? []).toEqual([]);
  expect(screen.getByRole("textbox", { name: "创作提示词" }).textContent).toBe(
    "@保留同一富文本会话",
  );
});

it("从画布添加先核验真实素材版本，同一来源不重复且不触发生成", async () => {
  const source = {
    nodeID: crypto.randomUUID(),
    title: "画布图片",
    kind: "image" as const,
    assetID: id,
  };
  const { canvas } = await compactWorkspace(false, [
    source,
    { nodeID: crypto.randomUUID(), title: "空图片", kind: "image" },
  ]);
  api.preview.mockResolvedValue({
    asset: { id, project_id: project.id, kind: "image", revision: 3 },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.click(screen.getByRole("button", { name: "添加参考" }));
    fireEvent.click(await screen.findByRole("option", { name: "从画布选择" }));
    expect(
      screen
        .getByRole("option", { name: /空图片/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: "画布图片" }));
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(attempt + 1));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加参考素材" })).toBeNull(),
    );
  }
  expect(canvas.onChange.mock.calls.at(-1)?.[0].references).toEqual([
    expect.objectContaining({
      source: { kind: "media", sourceId: id, sourceVersion: "3" },
    }),
  ]);
  expect(api.preview).toHaveBeenCalledWith(
    { pid: project.id, asset_id: id },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(api.quote).not.toHaveBeenCalled();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("画布素材回执跨项目时拒绝添加，保留原正文与输入", async () => {
  const { canvas } = await compactWorkspace(false, [
    {
      nodeID: crypto.randomUUID(),
      title: "画布图片",
      kind: "image",
      assetID: id,
    },
  ]);
  api.preview.mockResolvedValue({
    asset: { id, project_id: crypto.randomUUID(), kind: "image", revision: 3 },
  });
  fireEvent.click(screen.getByRole("button", { name: "添加参考" }));
  fireEvent.click(await screen.findByRole("option", { name: "从画布选择" }));
  fireEvent.click(screen.getByRole("option", { name: "画布图片" }));
  await findFeedback("参考素材范围不匹配");
  expect(canvas.onChange.mock.calls.at(-1)?.[0].references ?? []).toEqual([]);
  expect(
    screen.getByRole("textbox", { name: "创作提示词" }).textContent,
  ).toContain("保留同一富文本会话");
});

it("空上游只显示禁用占位，移除真实参考同时清除正文标签", async () => {
  const { canvas, props, rerender } = await compactWorkspace(true);
  rerender(
    <RichGeneration
      {...props}
      canvas={{
        ...canvas,
        incomingSources: [
          {
            nodeID: crypto.randomUUID(),
            edgeID: crypto.randomUUID(),
            title: "空上游",
            kind: "image",
          },
        ],
      }}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "空上游：内容为空" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "查看图片1详情" }));
  fireEvent.click(await screen.findByRole("button", { name: "移除" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "移除参考及标签" }),
  );
  await waitFor(() =>
    expect(canvas.onChange.mock.calls.at(-1)?.[0].references).toHaveLength(0),
  );
  expect(
    JSON.stringify(canvas.onChange.mock.calls.at(-1)?.[0].document),
  ).not.toContain('"type":"reference"');
  expect(
    canvas.onChange.mock.calls.at(-1)?.[0].labelState.highWater.image,
  ).toBe(1);
  expect(api.confirm).not.toHaveBeenCalled();
});

it("紧凑引用默认缩略，详情内提及写入同一富文本会话", async () => {
  const { canvas } = await compactWorkspace(true);
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  expect(screen.queryByLabelText("图片1角色")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看图片1详情" }));
  await screen.findByRole("dialog", { name: "参考详情" });
  expect(screen.getByLabelText("图片1角色")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "提及" }));
  await waitFor(() =>
    expect(
      JSON.stringify(canvas.onChange.mock.calls.at(-1)?.[0].document),
    ).toContain('"type":"reference"'),
  );
  expect(screen.queryByRole("dialog", { name: "参考详情" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
  expect(editor.textContent).toContain("保留同一富文本会话");
  expect(editor.textContent).toContain("图片1");
});

it("紧凑上传进入同一审核与恢复流程，失败重试复用引用身份和幂等键", async () => {
  const { canvas } = await compactWorkspace(true);
  const assetID = "55555555-5555-4555-8555-555555555555";
  api.upload
    .mockRejectedValueOnce(new RequestError("request_unconfirmed"))
    .mockResolvedValueOnce({
      asset: {
        id: assetID,
        project_id: project.id,
        kind: "image",
        revision: 4,
      },
    });
  fireEvent.click(screen.getByRole("button", { name: "添加参考" }));
  fireEvent.change(screen.getByLabelText("上传参考文件"), {
    target: {
      files: [new File(["fixture"], "reference.png", { type: "image/png" })],
    },
  });
  await screen.findByRole("dialog", { name: "参考详情" });
  const upload = screen.getByRole("button", { name: "上传 / 重试原请求" });
  expect(upload.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "生成", hidden: true }));
  expect(api.quote).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("checkbox", { name: "我已确认这些素材可以用于本次创作" }),
  );
  fireEvent.click(upload);
  await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "上传 / 重试原请求" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "上传 / 重试原请求" }));
  await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
  expect(api.upload.mock.calls[1]).toEqual(api.upload.mock.calls[0]);
  await waitFor(() =>
    expect(canvas.onChange.mock.calls.at(-1)?.[0].references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: { kind: "media", sourceId: assetID, sourceVersion: "4" },
        }),
      ]),
    ),
  );
  expect(api.quote).not.toHaveBeenCalled();
});

it("模型目录503仍能输入和保存，局部重试恢复模型且保留正文引用与会话", async () => {
  api.models
    .mockRejectedValueOnce(new RequestError("dependency_unavailable", 503))
    .mockRejectedValueOnce(new RequestError("dependency_unavailable", 503));
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [{ type: "text", text: "初始正文" }];
  draft.modelVersion = version;
  draft.mode = "text_to_image";
  const binding = mediaBinding(
    { id, kind: "image", revision: 3 },
    "reference_image",
  );
  draft.references = [binding];
  draft.labelState.highWater.image = 1;
  draft.labelState.allocations[binding.id] = { labelKind: "image", ordinal: 1 };
  const canvas = {
    contextKey: "model-failure",
    draft,
    onChange: mockFn(),
    flush: mockFn(async () => ({
      kind: "canvas_input" as const,
      canvas_id: project.canvas_id,
      node_id: id,
      canvas_revision: 1,
      input_revision: 1,
    })),
  };
  render(
    <RichGeneration
      projectID={project.id}
      presentation="canvas"
      canvas={canvas}
      seed={{
        project,
        prompt: "",
        capability: "image",
        source: {
          canvas_id: project.canvas_id,
          node_id: id,
          revision: 1,
        },
      }}
    />,
  );
  const editor = await screen.findByRole("textbox", { name: "创作提示词" });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  expect(await findFeedback("模型暂不可用")).toBeTruthy();
  expect(screen.queryByText(/dependency_unavailable/)).toBeNull();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(screen.getByRole("button", { name: "重试模型目录" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "生成" }));
  expect(api.quote).not.toHaveBeenCalled();
  expect(screen.queryByText("需要调整")).toBeNull();
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      getData: (type: string) =>
        type === "text/plain" ? "目录失败时新增正文" : "",
    },
  });
  await waitFor(() =>
    expect(
      JSON.stringify(canvas.onChange.mock.calls.at(-1)?.[0].document),
    ).toContain("目录失败时新增正文"),
  );
  fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
  await waitFor(() => expect(canvas.flush).toHaveBeenCalledTimes(1));
  const edited = canvas.onChange.mock.calls.at(-1)?.[0];
  const identityCalls = api.identity.mock.calls.length;
  const submissionCalls = api.current.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "重试模型目录" }));
  await waitFor(() => expect(api.models).toHaveBeenCalledTimes(2));
  const feedback = await findFeedback("模型暂不可用");
  fireEvent.click(
    within(feedback.closest<HTMLElement>("[data-sonner-toast]")!).getByRole(
      "button",
      { name: "重试" },
    ),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "重试模型目录" })).toBeNull(),
  );
  expect(
    screen.getByRole("button", { name: "生成模型" }).textContent,
  ).toContain("真实模型");
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
  expect(canvas.onChange.mock.calls.at(-1)?.[0]).toEqual(edited);
  expect(edited.references[0]).toEqual(binding);
  expect(api.identity).toHaveBeenCalledTimes(identityCalls);
  expect(api.current).toHaveBeenCalledTimes(submissionCalls);
  expect(canvas.flush).toHaveBeenCalledTimes(1);
  expect(api.quote).not.toHaveBeenCalled();
});

it("未确认的报价重试复用保存后的草稿指针和幂等键，确认前不提交生成", async () => {
  api.quote.mockRejectedValueOnce(new RequestError("request_unconfirmed"));
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await findFeedback();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByRole("button", { name: "确认生成" });
  expect(api.models.mock.calls[0][0].capability).toBe("image.generate");
  expect(api.quote.mock.calls[0]).toEqual(api.quote.mock.calls[1]);
  expect(api.quote.mock.calls[0][1]).toEqual({
    input_source: { kind: "prompt_draft", draft_id: id, revision: 2 },
    expected_submission_epoch: 0,
    force_regenerate: false,
  });
  expect(api.confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认生成" }));
  await screen.findByRole("heading", { name: "已完成" });
  expect(api.confirm).toHaveBeenCalledTimes(1);
});

it("过期报价只允许更新费用，先释放旧报价再读取新报价", async () => {
  quote.expires_at = "2000-01-01";
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByText("报价已过期，请重新检查费用。");
  expect(screen.queryByRole("button", { name: "确认生成" })).toBeNull();
  quote = { ...quote, expires_at: "2099-01-01" };
  fireEvent.click(screen.getByRole("button", { name: "更新费用" }));
  await screen.findByRole("button", { name: "确认生成" });
  expect(api.resolve.mock.calls[0][1]).toEqual({
    action: "discard_quote",
    expected_epoch: 1,
  });
  expect(api.quote).toHaveBeenCalledTimes(2);
  expect(api.resolve.mock.invocationCallOrder[0]).toBeLessThan(
    api.quote.mock.invocationCallOrder[1],
  );
  expect(api.quote.mock.calls[1][1].expected_submission_epoch).toBe(2);
  expect(api.quote.mock.calls[0][2].headers["Idempotency-Key"]).not.toBe(
    api.quote.mock.calls[1][2].headers["Idempotency-Key"],
  );
  expect(api.confirm).not.toHaveBeenCalled();
});

it("更新费用时释放旧报价失败，不创建另一报价或执行确认", async () => {
  quote.expires_at = "2000-01-01";
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByRole("button", { name: "更新费用" });
  api.resolve.mockRejectedValueOnce(new RequestError("request_unconfirmed"));
  fireEvent.click(screen.getByRole("button", { name: "更新费用" }));
  await findFeedback();
  expect(api.quote).toHaveBeenCalledTimes(1);
  expect(api.confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "确认生成" })).toBeNull();
});

it.each([
  ["text_to_image", "image_to_image", "text_to_image", "image_to_image"],
  ["text2image", "image2image", "文生图", "图生图"],
])(
  "画布在 %s / %s 下按模型角色和素材版本保存图生图草稿再报价",
  async (textMode, imageMode, textLabel, imageLabel) => {
    const models = await api.models();
    models.items[0].input_roles = ["reference_image"];
    models.items[0].current_version.modes = [textMode, imageMode];
    models.items[0].mode_availability = [
      { mode: textMode, available: true },
      { mode: imageMode, available: true },
    ];
    models.items[0].current_version.limits.roles = {
      reference_image: {
        types: ["image"],
        min_count: 1,
        for_modes: [imageMode],
      },
    };
    await open(true, textLabel);
    expect(
      screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "生成模式" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name: imageLabel }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "检查费用" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
    await waitFor(() => expect(api.quote).toHaveBeenCalledTimes(1));
    const draft = api.save.mock.calls.at(-1)![1].draft;
    const persisted = await api.save.mock.results.at(-1)!.value;
    expect(draft.mode).toBe(imageMode);
    expect(draft.references).toEqual([
      expect.objectContaining({
        role: "reference_image",
        source: { kind: "media", sourceId: id, sourceVersion: "3" },
      }),
    ]);
    expect(persisted.revision).toBeGreaterThan(1);
    expect(api.quote.mock.calls[0][1].input_source.revision).toBe(
      persisted.revision,
    );
    expect(api.confirm).not.toHaveBeenCalled();
  },
);

it("模型不支持参考时必须明确移除参考和标签，不能静默丢弃", async () => {
  await open(true);
  expect(
    screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(api.quote).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "移除" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "移除参考及标签" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
    ).toBe(false),
  );
});

it("报价后编辑输入会阻止确认旧报价", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByRole("button", { name: "确认生成" });
  fireEvent.change(screen.getByLabelText("候选数量"), {
    target: { value: "2" },
  });
  expect(screen.queryByRole("button", { name: "确认生成" })).toBeNull();
  expect(screen.getByRole("button", { name: "更新费用" })).toBeTruthy();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("模式查询发现当前模型停用后保留输入并禁用报价", async () => {
  const page = await api.models();
  page.items[0].current_version.modes = ["text_to_image", "image_to_image"];
  page.items[0].mode_availability = [
    { mode: "text_to_image", available: true },
    { mode: "image_to_image", available: true },
  ];
  await open();
  api.models.mockResolvedValue({
    items: [{ ...page.items[0], available: false, status: "disabled" }],
  });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "生成模式" }), {
    key: "ArrowDown",
  });
  fireEvent.click(
    await screen.findByRole("option", { name: "image_to_image" }),
  );
  await screen.findByText("该模型当前不可用");
  expect(
    screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.getByRole("combobox", { name: "生成模式" }).textContent).toBe(
    "text_to_image",
  );
  expect(
    screen.getByRole("textbox", { name: "创作提示词" }).textContent,
  ).toContain("清晨的海边");
  expect(api.quote).not.toHaveBeenCalled();
});

it("重新显示页面时重新核验参考，撤权后保留正文并阻止报价", async () => {
  const page = await api.models();
  page.items[0].input_roles = ["reference_image"];
  page.items[0].current_version.limits.roles = {
    reference_image: { types: ["image"] },
  };
  await open(true);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  api.validate.mockRejectedValue(new Error("来源权限已撤销"));
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(api.validate).toHaveBeenCalledTimes(2));
  await screen.findByText("参考已失效或暂时无法核验，请重新选择或重新核验。");
  expect(
    screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(
    screen.getByRole("textbox", { name: "创作提示词" }).textContent,
  ).toContain("清晨的海边");
  expect(api.quote).not.toHaveBeenCalled();
  api.validate.mockResolvedValue({});
  fireEvent.click(screen.getByRole("button", { name: "重新核验参考" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
    ).toBe(false),
  );
});

it("恢复报价即使正文相同也必须核对独立草稿修订", async () => {
  api.create.mockImplementation(async (_, body) => {
    const result = saved(body);
    result.revision = 2;
    result.draft = {
      ...result.draft,
      modelVersion: version,
      mode: "text_to_image",
    };
    current = {
      epoch: 1,
      submission: {
        id,
        state: "quoted",
        operation_id: id,
        confirm_key: "confirm-key",
        quote,
        input_source: { kind: "prompt_draft", draft_id: id, revision: 1 },
        draft: {
          ...result.draft,
          mode: "text_to_image",
          modelVersion: version,
        },
      },
    };
    return result;
  });
  render(
    <GenerationDialog
      seed={{ project, prompt: "清晨的海边", capability: "image" }}
      onClose={() => {}}
    />,
  );
  await screen.findByRole("button", { name: "更新费用" });
  expect(screen.queryByRole("button", { name: "确认生成" })).toBeNull();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("画布共享富文本不读写本地恢复分支", async () => {
  await compactWorkspace();
  expect(api.branchList).not.toHaveBeenCalled();
  expect(api.branchWrite).not.toHaveBeenCalled();
  expect(screen.queryByText(/恢复.*分支/)).toBeNull();
});

it.each([
  ["audio", "audio.generate"],
  ["image", "image.edit"],
  ["text", "text.structured"],
] as const)(
  "再次创作%s使用原始%s能力筛选模型，进入时不报价",
  async (capability, exactCapability) => {
    render(
      <GenerationDialog
        seed={{
          project,
          prompt: "",
          capability,
          reuse: {
            id,
            project_id: project.id,
            status: "completed",
            capability: exactCapability,
            inputs: [{ role: "prompt", text: "真实历史描述" }],
            outputs: [],
          },
        }}
        onClose={() => {}}
      />,
    );
    await screen.findByRole("textbox", { name: "创作提示词" });
    expect(api.models).toHaveBeenCalledWith(
      expect.objectContaining({ capability: exactCapability }),
      expect.anything(),
    );
    api.list.mockResolvedValue({ items: [] });
    fireEvent.click(screen.getByRole("button", { name: "查看生成历史" }));
    await waitFor(() =>
      expect(api.list).toHaveBeenCalledWith(
        expect.objectContaining({ capability: exactCapability }),
      ),
    );
    expect(api.quote).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
  },
);
it("文档详情只展开选定结果，仍保留完整任务作为复用来源", async () => {
  const other = "55555555-5555-4555-8555-555555555555";
  const task: API.TaskDetail = {
    id,
    project_id: project.id,
    status: "completed",
    billing_outcome: {
      charge_state: "settled",
      charged_micros: 1,
      delivery_state: "ready",
      regenerate: "confirm",
      provider_settlement_state: "unknown",
      reconciliation_required: false,
    },
    capability: "text.structured",
    inputs: [{ role: "prompt", text: "原始提示词" }],
    params: { seed: 42 },
    outputs: [
      { id, kind: "json", moderation_status: "passed", text: "第一个文档" },
      {
        id: other,
        kind: "json",
        moderation_status: "passed",
        text: "第二个文档",
      },
    ],
  };
  api.get.mockResolvedValue(task);
  const reuse = mockFn();
  render(
    <TaskDetail
      projectID={project.id}
      id={id}
      outputID={other}
      presentation="asset"
      onReuse={reuse}
    />,
  );
  await screen.findByText("第二个文档");
  expect(screen.queryByText("第一个文档")).toBeNull();
  expect(screen.getByText("原始提示词")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "复用参数重新报价" }));
  expect(reuse).toHaveBeenCalledWith(task);
  expect(api.quote).not.toHaveBeenCalled();
});

it("asset detail accepts a completed official document and explains original-only preview", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    capability: "document.generate",
    status: "completed",
    outputs: [
      { id, kind: "document", media_asset_id: id, moderation_status: "passed" },
    ],
  });
  render(
    <TaskDetail
      projectID={project.id}
      id={id}
      outputID={id}
      presentation="asset"
    />,
  );
  expect(
    await screen.findByText("正式文档仅提供原件，下载原件以查看。"),
  ).toBeTruthy();
});

it("历史作品缺少可核对的版本时不提供可发送的引用入口", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "completed",
    capability: "image.generate",
    outputs: [
      { id, kind: "image", media_asset_id: id, moderation_status: "passed" },
    ],
  });
  render(
    <TaskDetail
      id={id}
      projectID={project.id}
      presentation="conversation"
      onReference={mockFn(async () => {})}
    />,
  );
  expect(await screen.findByText("暂缺素材版本，无法引用")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "用作参考" })).toBeNull();
});

it.each(["image", "video"])(
  "从对话的第二个已通过审核的 %s 结果继续创作，不自动采用或报价",
  async (kind) => {
    const second = "3b638de3-f4cc-4c67-bfa3-e0b05bd483e5";
    const other = "0ff39183-c3df-477a-a02c-9b5370542676";
    api.get.mockResolvedValue({
      id,
      project_id: project.id,
      status: "completed",
      capability: kind + ".generate",
      inputs: [],
      outputs: [id, second, other]
        .map((asset, index) => ({
          id: asset,
          media_asset_id: asset,
          media_asset_revision: index + 12,
          sequence: index,
          kind,
          moderation_status: index === 2 ? "blocked" : "passed",
        }))
        .reverse(),
    });
    const useReference = mockFn(async () => {}),
      adopt = mockFn();
    render(
      <TaskDetail
        id={id}
        projectID={project.id}
        presentation="conversation"
        onReference={useReference}
        onAdopt={adopt}
      />,
    );
    const actions = await screen.findAllByRole("button", { name: "用作参考" });
    expect(
      screen.getByText(kind === "image" ? "第 2 张" : "第 2 段"),
    ).toBeTruthy();
    expect(actions).toHaveLength(2);
    await act(async () => {
      fireEvent.click(actions[1]);
    });
    expect(useReference).toHaveBeenCalledWith(second, kind, 13);
    expect(useReference).toHaveBeenCalledTimes(1);
    expect(adopt).not.toHaveBeenCalled();
    expect(api.quote).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: "采用结果到画布" })[1],
      );
    });
    expect(adopt).toHaveBeenCalledWith(second, kind, 13);
  },
);

it("对话里首图不可用时保留原始第二张的编号", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "completed",
    capability: "image.generate",
    inputs: [],
    output_count: 2,
    outputs: [
      {
        id: "3b638de3-f4cc-4c67-bfa3-e0b05bd483e5",
        sequence: 0,
        kind: "image",
        moderation_status: "pending",
      },
      {
        id: "0ff39183-c3df-477a-a02c-9b5370542676",
        sequence: 1,
        kind: "image",
        media_asset_id: id,
        moderation_status: "passed",
      },
    ],
  });
  render(
    <TaskDetail
      id={id}
      projectID={project.id}
      presentation="conversation"
      taskName="第 1 项"
    />,
  );
  expect(await screen.findByText("第 2 张")).toBeTruthy();
  expect(screen.getByText(/第 1 项/)).toBeTruthy();
  expect(screen.queryByText("第 1 张")).toBeNull();
});

it.each([
  ["provider_request_limited", "图片请求受限"],
  ["provider_rate_limited", "图片请求过于频繁"],
  ["provider_insufficient_quota", "图片服务额度受限"],
])(
  "Agent 的未决图片卡仅查询原任务，不推断扣费或重新派单 %s",
  async (code, title) => {
    api.get.mockResolvedValue({
      id,
      project_id: project.id,
      status: "unknown",
      origin: "agent_creation",
      capability: "image.generate",
      failure_code: code,
      model_name: "openai/gpt-image-2",
      output_count: 1,
      params: { quality: "medium", size: "1024x1536" },
      inputs: [],
      outputs: [],
      billing_outcome: {
        charge_state: "unknown",
        reconciliation_required: true,
      },
    });
    render(
      <TaskDetail id={id} projectID={project.id} presentation="conversation" />,
    );
    const label = await screen.findByText(title);
    expect(
      screen.getByText(
        "openai/gpt-image-2 · 1 张 · 中等画质 · 2:3 · 1024 × 1536",
      ),
    ).toBeTruthy();
    expect(
      label.closest('[data-slot="task-card"]')?.getAttribute("data-state"),
    ).toBe("waiting");
    expect(screen.getByText(/费用尚未确认/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "费用明细" })).toHaveLength(1);
    expect(screen.queryByText(/已释放|已扣费|重试|未发出/)).toBeNull();
    const reads = api.get.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "重新查询" }));
    await waitFor(() =>
      expect(api.get.mock.calls.length).toBeGreaterThan(reads),
    );
    expect(api.get.mock.calls.at(-1)?.[0]).toEqual({
      id,
      project_id: project.id,
    });
    for (const action of [api.quote, api.confirm, api.recover])
      expect(action).not.toHaveBeenCalled();
  },
);

it("在对话里只核对原单，不重新报价、取回或发起生成", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "unknown",
    capability: "image.generate",
    inputs: [],
    outputs: [],
  });
  render(
    <TaskDetail id={id} projectID={project.id} presentation="conversation" />,
  );
  await screen.findByText("结果待核对，请勿重复提交");
  const reads = api.get.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "重新查询" }));
  await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(reads));
  expect(api.get.mock.calls.at(-1)?.[0]).toEqual({
    id,
    project_id: project.id,
  });
  for (const action of [api.quote, api.confirm, api.recover])
    expect(action).not.toHaveBeenCalled();
});
it.each([0, 503, 403, 404, 429])(
  "任务卡查单中断（%s），自动核对限于原任务的短时断线",
  async (status) => {
    jest.useFakeTimers();
    try {
      const temporary = [0, 503].includes(status);
      const result = {
        id,
        project_id: project.id,
        status: "unknown",
        capability: "image.generate",
        inputs: [],
        outputs: [],
      };
      api.get
        .mockResolvedValueOnce(result)
        .mockRejectedValue(new RequestError("request_unconfirmed", status));
      const { unmount } = render(
        <TaskDetail
          id={id}
          projectID={project.id}
          presentation="conversation"
        />,
      );
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(screen.getByText("结果待核对，请勿重复提交")).toBeTruthy();
      await act(() => jest.advanceTimersByTimeAsync(3000));
      expect(api.get).toHaveBeenCalledTimes(2);
      expect(!!screen.queryByText("暂时无法查询原任务，请勿重复提交")).toBe(
        temporary,
      );
      expect(screen.queryByText(/重试原请求/)).toBeNull();
      await act(() => jest.advanceTimersByTimeAsync(30000));
      expect(api.get).toHaveBeenCalledTimes(temporary ? 3 : 2);
      if (temporary) {
        api.get.mockResolvedValue(result);
        fireEvent.click(screen.getByRole("button", { name: "重新查询" }));
        await act(() => jest.advanceTimersByTimeAsync(0));
        expect(screen.getByText("结果待核对，请勿重复提交")).toBeTruthy();
        expect(api.get.mock.calls.at(-1)?.[0]).toEqual({
          id,
          project_id: project.id,
        });
      }
      for (const action of [api.quote, api.confirm, api.recover])
        expect(action).not.toHaveBeenCalled();
      unmount();
    } finally {
      jest.useRealTimers();
    }
  },
);

it("查单中断后用户先查到原单，取消预定的补查", async () => {
  jest.useFakeTimers();
  try {
    const result = {
      id,
      project_id: project.id,
      status: "unknown",
      capability: "image.generate",
      inputs: [],
      outputs: [],
    };
    api.get
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new RequestError("request_unconfirmed"))
      .mockResolvedValue({ ...result, status: "cancelled" });
    const { unmount } = render(
      <TaskDetail id={id} projectID={project.id} presentation="conversation" />,
    );
    await act(() => jest.advanceTimersByTimeAsync(0));
    await act(() => jest.advanceTimersByTimeAsync(3000));
    expect(screen.getByText("暂时无法查询原任务，请勿重复提交")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新查询" }));
    await act(() => jest.advanceTimersByTimeAsync(30000));
    expect(screen.queryByText(/请勿重复提交/)).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.confirm).not.toHaveBeenCalled();
    unmount();
  } finally {
    jest.useRealTimers();
  }
});
it("文字结果采用等待画布保存并在失败时保留结果供重试", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "completed",
    capability: "text.generate",
    inputs: [],
    outputs: [
      { id, kind: "json", moderation_status: "passed", text: "可采用正文" },
    ],
  });
  let reject!: (cause: Error) => void;
  const adopt = mockFn(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  );
  render(<TaskDetail projectID={project.id} id={id} onAdoptText={adopt} />);
  await screen.findByText("可采用正文");
  fireEvent.click(screen.getByRole("button", { name: "采用结果到画布" }));
  expect(adopt).toHaveBeenCalledWith(id, id);
  expect(
    (screen.getByRole("button", { name: "正在保存结果…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  reject(new Error("节点结果已变化，请重新确认采用"));
  await findFeedback("节点结果已变化，请重新确认采用");
  expect(screen.getByText("可采用正文")).toBeTruthy();
  expect(
    (
      screen.getByRole("button", {
        name: "采用结果到画布",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

it("助手紧凑展示保持提示词草稿归属并经正式报价后确认发送", async () => {
  render(
    <RichGeneration
      projectID={project.id}
      presentation="assistant"
      headerActions={<button>使用技能</button>}
      seed={{ project, prompt: "讨论海报构图", capability: "image" }}
    />,
  );
  const editor = await screen.findByRole("textbox", { name: "创作提示词" });
  expect(editor.getAttribute("contenteditable")).toBe("true");
  expect(editor.closest('[data-presentation="assistant"]')).toBeTruthy();
  expect(screen.getByRole("button", { name: "使用技能" })).toBeTruthy();
  expect(
    await screen.findByRole("button", { name: "从本地、画布或资产库添加" }),
  ).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "生成模式" })).toBeNull();
  expect(screen.getByRole("button", { name: "生成模型" })).toBeTruthy();
  expect(screen.queryByText("全能参考")).toBeNull();
  fireEvent.keyDown(await screen.findByRole("button", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /真实模型/ }),
  );
  await waitFor(() =>
    expect(
      api.save.mock.calls.some(
        (call) => call[1].draft.modelVersion === version,
      ),
    ).toBe(true),
  );
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(api.quote).toHaveBeenCalledTimes(1));
  expect(api.quote.mock.calls[0]![1].input_source).toMatchObject({
    kind: "prompt_draft",
    draft_id: id,
  });
  expect(api.current.mock.calls[0]![0]).toMatchObject({
    owner_kind: "prompt_draft",
    draft_id: id,
  });
  expect(api.confirm).not.toHaveBeenCalled();
  expect(await screen.findByRole("dialog", { name: "确认生成" })).toBeTruthy();
});

it("音频目录与标题独立，朗读原文不追加视觉偏好且不显示素材入口", async () => {
  api.preferences.mockResolvedValue({ prompt_suffix: "视觉风格后缀" });
  api.models.mockResolvedValue({ items: [] });
  render(
    <GenerationDialog
      seed={{ project, prompt: "你好，欢迎回来。", capability: "audio" }}
      onClose={() => {}}
    />,
  );
  expect(screen.getByRole("heading", { name: "音频生成" })).toBeTruthy();
  await screen.findByRole("textbox", { name: "创作提示词" });
  expect(api.models.mock.calls[0][0].capability).toBe("audio.generate");
  expect(JSON.stringify(api.create.mock.calls[0][1])).not.toContain(
    "视觉风格后缀",
  );
  expect(screen.queryByRole("button", { name: "添加参考" })).toBeNull();
});

it("音频草稿保存后按来源指针报价，正文引用为空且不自动确认", async () => {
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [{ type: "text", text: "欢迎回来。" }];
  draft.modelVersion = version;
  draft.mode = "text2audio";
  draft.params = { speaker: "fixture_voice", output_count: 1 };
  api.models.mockResolvedValue({
    items: [
      {
        id,
        key: "audio",
        display_name: "配音模型",
        capability: "audio.generate",
        status: "active",
        provider_status: "active",
        credential_present: true,
        available: true,
        mode_availability: [
          { mode: "text_to_image", available: true },
          { mode: "text2audio", available: true },
        ],
        current_version: {
          id: version,
          modes: ["text2audio"],
          limits: { max_outputs: 1 },
          param_schema: [
            {
              field: "speaker",
              label: "音色",
              type: "string",
              component: "input",
              default: "fixture_voice",
              required: true,
            },
          ],
        },
      },
    ],
  });
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{ project, prompt: "", composer: draft, capability: "audio" }}
    />,
  );
  await screen.findByRole("textbox", { name: "创作提示词" });
  const quoteButton = screen.getByRole<HTMLButtonElement>("button", {
    name: "检查费用",
  });
  await waitFor(() => expect(quoteButton.disabled).toBe(false));
  fireEvent.click(quoteButton);
  await screen.findByRole("button", { name: "确认生成" });
  expect(api.quote.mock.calls[0][1]).toMatchObject({
    input_source: { kind: "prompt_draft", draft_id: id },
  });
  expect(api.models.mock.calls[0][0].capability).toBe("audio.generate");
  expect(api.quote.mock.calls[0][1].capability).toBeUndefined();
  expect(api.create.mock.calls[0][1].draft.references).toEqual([]);
  expect(api.create.mock.calls[0][1].draft.mode).toBe("text2audio");
  expect(api.quote.mock.calls[0][1].media_inputs).toBeUndefined();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("费用未决只允许原任务恢复且同一恢复请求复用幂等键", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "manual",
    outputs: [],
    billing_outcome: {
      charge_state: "pending",
      delivery_state: "recoverable",
      regenerate: "blocked",
      reconciliation_required: true,
    },
  });
  api.recover.mockRejectedValueOnce(new Error("reply lost")).mockResolvedValue({
    target_id: id,
    target_type: "operation",
    action: "recover",
    accepted: true,
  });
  render(<TaskDetail projectID={project.id} id={id} onReuse={mockFn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "继续取回原任务" }),
  );
  await waitFor(() => expect(api.recover).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "继续取回原任务",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "继续取回原任务" }));
  await waitFor(() => expect(api.recover).toHaveBeenCalledTimes(2));
  expect(api.recover.mock.calls[0][2].headers["Idempotency-Key"]).toBe(
    api.recover.mock.calls[1][2].headers["Idempotency-Key"],
  );
  expect(screen.queryByRole("button", { name: "复用参数重新报价" })).toBeNull();
  expect(api.confirm).not.toHaveBeenCalled();
  expect(api.quote).not.toHaveBeenCalled();
});

it("已扣费终态恢复交付后仍展示原正文，执行失败不伪称退款", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "failed",
    capability: "text.generate",
    outputs: [
      { id, kind: "json", moderation_status: "passed", text: "取回的原正文" },
    ],
    billing_outcome: {
      charge_state: "settled",
      charged_micros: 19,
      delivery_state: "ready",
      regenerate: "confirm",
      provider_settlement_state: "unknown",
      reconciliation_required: false,
    },
  });
  render(<TaskDetail projectID={project.id} id={id} />);
  await screen.findByText("取回的原正文");
  expect(screen.queryByText(/实扣：¥0.000019/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "费用记录" }));
  expect(screen.getByText(/实扣：¥0.000019/)).toBeTruthy();
  expect(screen.queryByText(/退款已入账/)).toBeNull();
  expect(api.quote).not.toHaveBeenCalled();
});
it("切换项目后迟到的原恢复回执不能覆盖当前任务或锁住按钮", async () => {
  let reply!: (value: API.WorkflowControlResult) => void;
  const other = "77777777-7777-4777-8777-777777777777";
  const original = {
    id,
    project_id: project.id,
    status: "manual",
    outputs: [],
    billing_outcome: {
      charge_state: "pending",
      delivery_state: "recoverable",
      regenerate: "blocked",
      reconciliation_required: true,
    },
  };
  api.get
    .mockResolvedValueOnce(original)
    .mockResolvedValue({ ...original, project_id: other });
  api.recover.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const { rerender } = render(<TaskDetail projectID={project.id} id={id} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "继续取回原任务" }),
  );
  await waitFor(() => expect(api.recover).toHaveBeenCalledTimes(1));
  rerender(<TaskDetail projectID={other} id={id} />);
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "继续取回原任务",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  const calls = api.get.mock.calls.length;
  reply({
    target_id: id,
    target_type: "operation",
    action: "recover",
    accepted: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(api.get.mock.calls.length).toBe(calls);
  expect(api.quote).not.toHaveBeenCalled();
});

it.each([undefined, -1, Number.MAX_SAFE_INTEGER + 1])(
  "恢复报价金额%s不能展示时禁止新确认",
  async (amount) => {
    api.create.mockImplementation(async (_, body) => {
      const result = saved(body);
      result.draft = {
        ...result.draft,
        modelVersion: version,
        mode: "text_to_image",
      };
      current = {
        epoch: 1,
        submission: {
          id,
          state: "quoted",
          operation_id: id,
          confirm_key: "confirm-key",
          quote: { ...quote, quote_micros: amount },
          input_source: {
            kind: "prompt_draft",
            draft_id: id,
            revision: result.revision,
          },
          draft: {
            ...result.draft,
            mode: "text_to_image",
            modelVersion: version,
          },
        },
      };
      return result;
    });
    await open();
    const button = await screen.findByRole("button", {
      name: "确认生成",
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(api.confirm).not.toHaveBeenCalled();
  },
);
it.each([
  [0, "项目预算不足，请调整数量或联系管理员。"],
  [undefined, "当前报价暂不可确认，请检查项目预算或更新费用。"],
  [200_000, "当前报价暂不可确认，请检查项目预算或更新费用。"],
])(
  "不可确认报价的预算提示区分已知和未知余额：%s",
  async (available, message) => {
    api.create.mockImplementation(async (_, body) => {
      const result = saved(body);
      result.draft = {
        ...result.draft,
        modelVersion: version,
        mode: "text_to_image",
      };
      current = {
        epoch: 1,
        submission: {
          id,
          state: "quoted",
          operation_id: id,
          confirm_key: "confirm-key",
          quote: {
            ...quote,
            quote_micros: 120_000,
            available_micros: available,
            confirmable: false,
            quote_detail: { estimated_credits: 2 },
          },
          input_source: {
            kind: "prompt_draft",
            draft_id: id,
            revision: result.revision,
          },
          draft: {
            ...result.draft,
            mode: "text_to_image",
            modelVersion: version,
          },
        },
      };
      return result;
    });
    await open();
    const button = await screen.findByRole("button", { name: "确认生成" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(message)).toBeTruthy();
    if (available !== 0) expect(screen.queryByText(/^项目预算不足/)).toBeNull();
    expect(api.confirm).not.toHaveBeenCalled();
    expect(api.quote).not.toHaveBeenCalled();
  },
);

it("无法显示金额仍可沿原幂等键核对已发出的未知确认", async () => {
  api.confirm.mockImplementationOnce(async () => {
    quote.quote_micros = Number.MAX_SAFE_INTEGER + 1;
    throw new RequestError("request_unconfirmed");
  });
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认生成" }));
  const retry = await screen.findByRole("button", { name: "核对状态" });
  await waitFor(() =>
    expect((retry as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(retry);
  await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(2));
  expect(api.confirm.mock.calls[0]).toEqual(api.confirm.mock.calls[1]);
});

it.each(["failed", "manual"])(
  "%s接受恢复后持续读取原任务直到完整交付，并停止轮询",
  async (status) => {
    const original = {
      id,
      project_id: project.id,
      status,
      capability: "text.generate",
      outputs: [],
      billing_outcome: {
        charge_state: "settled",
        charged_micros: 19,
        delivery_state: "recoverable",
        regenerate: "blocked",
        reconciliation_required: false,
      },
    };
    api.get
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(original)
      .mockResolvedValue({
        ...original,
        outputs: [
          {
            id,
            kind: "json",
            moderation_status: "passed",
            text: "异步恢复原正文",
          },
        ],
        billing_outcome: {
          ...original.billing_outcome,
          delivery_state: "ready",
          regenerate: "confirm",
        },
      });
    api.recover.mockResolvedValue({
      target_id: id,
      target_type: "operation",
      action: "recover",
      accepted: true,
    });
    render(<TaskDetail projectID={project.id} id={id} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "继续取回原任务" }),
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    await screen.findByText("异步恢复原正文", {}, { timeout: 4500 });
    expect(api.get).toHaveBeenCalledTimes(3);
    await new Promise((resolve) => setTimeout(resolve, 3100));
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(
      api.get.mock.calls.every(
        ([params]) => params.id === id && params.project_id === project.id,
      ),
    ).toBe(true);
    expect(api.quote).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
  },
  10000,
);
it("new explicit retry after acknowledged original query is still pending yields new recovery event", async () => {
  const state = {
    id,
    project_id: project.id,
    status: "manual",
    inputs: [],
    outputs: [],
    billing_outcome: {
      charge_state: "pending",
      delivery_state: "recoverable",
      regenerate: "blocked",
    },
  };
  api.get.mockResolvedValue(state);
  api.recover.mockResolvedValue({
    target_id: id,
    target_type: "operation",
    action: "recover",
    accepted: true,
  });
  render(<TaskDetail projectID={project.id} id={id} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "继续取回原任务" }),
  );
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "继续取回原任务" }));
  await waitFor(() => expect(api.recover).toHaveBeenCalledTimes(2));
  expect(api.recover.mock.calls[0][2].headers["Idempotency-Key"]).not.toBe(
    api.recover.mock.calls[1][2].headers["Idempotency-Key"],
  );
});

it("画布恢复报价显示积分与确认操作，打开页面不提交", async () => {
  quote.quote_detail = { exact_credits: "1.5" };
  await compactWorkspace(false, [], true);
  const dialog = await screen.findByRole("dialog", { name: "确认生成" });
  expect(
    within(dialog)
      .getAllByRole("button")
      .map((btn) => btn.textContent),
  ).toEqual(["取消", "确认"]);
  expect(within(dialog).getByText("预计消耗 1.5 积分")).toBeTruthy();
  expect(within(dialog).queryByText("费用说明")).toBeNull();
  expect(api.confirm).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));
  await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(1));
});
it("恢复的画布报价可取消且不扣费", async () => {
  await compactWorkspace(false, [], true);
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  await waitFor(() => expect(api.resolve).toHaveBeenCalled());
  expect(api.confirm).not.toHaveBeenCalled();
});

it("首页打开模型菜单时读取当前项目目录并更新已发布模型", async () => {
  const available = await api.models();
  api.models.mockClear();
  api.models
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValueOnce(available);
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{ project, prompt: "", capability: "image" }}
    />,
  );
  const trigger = await screen.findByRole("button", { name: "生成模型" });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(
    await screen.findByRole("menuitemradio", { name: /真实模型/ }),
  ).toBeTruthy();
  expect(api.models).toHaveBeenCalledTimes(2);
  expect(api.models.mock.calls.at(-1)?.[0]).toMatchObject({
    project_id: project.id,
    capability: "image.generate",
  });
  expect(api.quote).not.toHaveBeenCalled();
});

it("首页取消报价后继续编辑，第二次检查费用仍打开确认弹窗", async () => {
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{ project, prompt: "清晨的海边", capability: "image" }}
    />,
  );
  const editor = await screen.findByRole("textbox", { name: "创作提示词" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成模型" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /真实模型/ }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成模型" }).textContent,
    ).toContain("真实模型"),
  );
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByRole("dialog", { name: "确认生成" });
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "确认生成" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "检查费用" }).hasAttribute("disabled"),
    ).toBe(false);
  });
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      getData: (type: string) => (type === "text/plain" ? "白色陶瓷杯" : ""),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByRole("dialog", { name: "确认生成" });
  expect(api.quote).toHaveBeenCalledTimes(2);
  expect(api.quote.mock.calls[1][1].expected_submission_epoch).toBe(2);
  expect(
    JSON.stringify(api.save.mock.calls.at(-1)?.[1].draft.document),
  ).toContain("白色陶瓷杯");
  expect(api.confirm).not.toHaveBeenCalled();
});

it("未知确认先核对已接受的原提交，不重复执行确认", async () => {
  api.confirm.mockRejectedValueOnce(new RequestError("request_unconfirmed"));
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认生成" }));
  const retry = await screen.findByRole("button", { name: "核对状态" });
  current = {
    ...current,
    submission: { ...current.submission, state: "accepted" },
  };
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "已完成" });
  expect(api.confirm).toHaveBeenCalledTimes(1);
  expect(api.quote).toHaveBeenCalledTimes(1);
});

it("未知确认查询失败时锁定编辑，核对恢复后复用原确认键", async () => {
  api.confirm.mockRejectedValueOnce(new RequestError("request_unconfirmed"));
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认生成" }));
  const retry = await screen.findByRole("button", { name: "核对状态" });
  api.current.mockRejectedValueOnce(new RequestError("request_unconfirmed"));
  fireEvent.click(retry);
  await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
  expect(api.confirm).toHaveBeenCalledTimes(1);
  expect(api.quote).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "取消" })).toBeNull();
  expect(screen.getByLabelText("生成模型").hasAttribute("disabled")).toBe(true);
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "已完成" });
  expect(api.confirm.mock.calls[0]).toEqual(api.confirm.mock.calls[1]);
});

it("报价操作冲突后提供状态恢复入口，读回已接受任务时不重新扣费", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  await screen.findByRole("button", { name: "确认生成" });
  api.resolve.mockRejectedValueOnce(
    new RequestError("submission_already_accepted"),
  );
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  const recover = await screen.findByRole("button", { name: "核对状态" });
  current = {
    ...current,
    submission: { ...current.submission, state: "accepted" },
  };
  fireEvent.click(recover);
  await screen.findByRole("heading", { name: "已完成" });
  expect(api.quote).toHaveBeenCalledTimes(1);
  expect(api.confirm).not.toHaveBeenCalled();
});

it.each([
  { amount: 5_000_000, valid: true },
  { amount: 100, valid: false },
])(
  "画布快捷生成核对预占和上限，确认沿用原单 $amount",
  async ({ amount, valid }) => {
    quote.quote_micros = amount;
    quote.available_micros = 5_000_000;
    quote.quote_detail = {
      exact_credits: "50",
      amount_kind: "actual_usage",
      reserved_credits: "50",
      authorized_credits: "51",
    };
    await compactWorkspace();
    fireEvent.click(screen.getByRole("button", { name: "生成" }));
    if (!valid) {
      await screen.findByText("暂时无法核对原任务，请稍后重新查询。");
      expect(screen.queryByRole("dialog", { name: "确认生成" })).toBeNull();
      expect(api.confirm).not.toHaveBeenCalled();
      return;
    }
    const dialog = await screen.findByRole("dialog", { name: "确认生成" });
    expect(
      within(dialog).getByText("本次预占 50 积分，最多扣 51 积分"),
    ).toBeTruthy();
    expect(api.confirm).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(1));
    expect(api.quote).toHaveBeenCalledTimes(1);
  },
);

it("分镜视频先显示费用，确认后只提交已报价的操作", async () => {
  quote.quote_detail = { exact_credits: "25", amount_kind: "actual_usage" };
  const { props, rerender } = await compactWorkspace();
  rerender(<RichGeneration {...props} reviewQuote />);
  fireEvent.click(screen.getByRole("button", { name: "检查费用" }));
  const dialog = await screen.findByRole("dialog", { name: "确认生成" });
  expect(within(dialog).getByText("本次预占 25 积分")).toBeTruthy();
  expect(within(dialog).queryByText("按实际用量扣费")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "费用说明" })).toBeNull();
  expect(api.quote).toHaveBeenCalledTimes(1);
  expect(api.confirm).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "确认生成" }));
  await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(1));
  expect(api.quote).toHaveBeenCalledTimes(1);
});

it.each(["过期", "不可确认"])("画布报价%s时不提交", async (reason) => {
  if (reason === "过期") quote.expires_at = "2020-01-01";
  else quote.confirmable = false;
  await compactWorkspace();
  fireEvent.click(screen.getByRole("button", { name: "生成" }));
  await screen.findByText(
    reason === "过期"
      ? "报价已过期，请重新检查费用。"
      : "当前报价不可用，请检查积分余额或调整生成参数。",
  );
  expect(api.confirm).not.toHaveBeenCalled();
});

it("紧凑画布工作区直接展示导演工具栏与编辑器且无放大入口", async () => {
  const { props, rerender } = await compactWorkspace(true);
  rerender(
    <RichGeneration
      {...props}
      canvasToolbar={
        <div role="toolbar" aria-label="导演工具箱">
          <button>配色</button>
        </div>
      }
    />,
  );
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  expect(screen.queryByRole("button", { name: "展开编辑器" })).toBeNull();
  expect(screen.getByRole("toolbar", { name: "导演工具箱" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
});

function defaultCanvasOwner(readOnly = false) {
  const draft = emptyPromptDraft();
  draft.document.content[0].content = [
    { type: "text", text: "默认选择保留正文" },
  ];
  const canvas = {
    contextKey: `default-${readOnly}`,
    draft,
    readOnly,
    onChange: mockFn(),
    flush: mockFn(),
  };
  render(
    <RichGeneration
      projectID={project.id}
      presentation="canvas"
      canvas={canvas}
      seed={{
        project,
        prompt: "",
        capability: "image",
        source: { canvas_id: project.canvas_id, node_id: id },
      }}
    />,
  );
  return canvas;
}

it("默认模型只用于展示，首次编辑时才随正文写入画布", async () => {
  const canvas = defaultCanvasOwner();
  await screen.findByRole("textbox", { name: "创作提示词" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成模型" }).textContent,
    ).toContain("真实模型"),
  );
  const editor = screen.getByRole("textbox", { name: "创作提示词" });
  fireEvent.focus(editor);
  fireEvent.blur(editor);
  expect(canvas.onChange).not.toHaveBeenCalled();
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      getData: (kind: string) => (kind === "text/plain" ? "编辑" : ""),
    },
  });
  expect(canvas.onChange).toHaveBeenCalledTimes(1);
  expect(canvas.onChange.mock.calls[0][0]).toMatchObject({
    modelVersion: version,
    mode: "text_to_image",
    params: { output_count: 1 },
  });
  expect(JSON.stringify(canvas.onChange.mock.calls[0][0].document)).toContain(
    "默认选择保留正文",
  );
  expect(api.create).not.toHaveBeenCalled();
  expect(api.quote).not.toHaveBeenCalled();
  expect(api.confirm).not.toHaveBeenCalled();
});

it("只读画布不自动选择或保存默认模型", async () => {
  const canvas = defaultCanvasOwner(true);
  await screen.findByRole("textbox", { name: "创作提示词" });
  expect(
    screen.getByRole("button", { name: "生成模型" }).textContent,
  ).toContain("选择模型");
  expect(canvas.onChange).not.toHaveBeenCalled();
});

it("目录恢复只补充当前展示的默认模型，未编辑的画布仍保持干净", async () => {
  api.models.mockRejectedValueOnce(
    new RequestError("dependency_unavailable", 503),
  );
  const canvas = defaultCanvasOwner();
  await screen.findByRole("textbox", { name: "创作提示词" });
  fireEvent.click(screen.getByRole("button", { name: "重试模型目录" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成模型" }).textContent,
    ).toContain("真实模型"),
  );
  expect(canvas.onChange).not.toHaveBeenCalled();
});

it("目录恢复后为未选择草稿补默认模型，保留同一输入器与已输入正文", async () => {
  api.models.mockRejectedValueOnce(
    new RequestError("dependency_unavailable", 503),
  );
  const canvas = defaultCanvasOwner();
  const editor = await screen.findByRole("textbox", { name: "创作提示词" });
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      getData: (kind: string) => (kind === "text/plain" ? "恢复前输入" : ""),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "重试模型目录" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "生成模型" }).textContent,
    ).toContain("真实模型"),
  );
  expect(screen.getByRole("textbox", { name: "创作提示词" })).toBe(editor);
  const latest = canvas.onChange.mock.calls.at(-1)?.[0];
  expect(latest.modelVersion).toBe(version);
  expect(latest.mode).toBe("text_to_image");
  expect(JSON.stringify(latest.document)).toContain("恢复前输入");
  expect(api.current).toHaveBeenCalledTimes(1);
  expect(api.quote).not.toHaveBeenCalled();
});

it("画布结算后再解锁输入，排队和执行中不提前确认结果", async () => {
  await compactWorkspace();
  const source = { canvas_id: project.canvas_id, node_id: id };
  api.get
    .mockResolvedValueOnce({
      id,
      project_id: project.id,
      status: "submitted",
      queued: true,
      source,
      billing_outcome: { charge_state: "pending" },
    })
    .mockResolvedValue({
      id,
      project_id: project.id,
      source,
      billing_outcome: { charge_state: "settled" },
      status: "completed",
      inputs: [{ role: "prompt", text: "不应重复展示的提示词" }],
      outputs: [],
      params: { size: "2K" },
      editor_draft: emptyPromptDraft(),
      editor_compiler_version: "internal-compiler",
    });
  fireEvent.click(screen.getByRole("button", { name: "生成" }));
  expect(await screen.findByRole("button", { name: "排队中" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(api.resolve).not.toHaveBeenCalled();
  await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1), {
    timeout: 3500,
  });
  expect(screen.queryByRole("region", { name: "生成结果" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "生成任务" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "确认生成" })).toBeNull();
  expect(screen.queryByText("不应重复展示的提示词")).toBeNull();
  expect(screen.queryByText("当时使用的完整输入")).toBeNull();
  expect(screen.queryByText("internal-compiler")).toBeNull();
  expect(screen.queryByText("生成参数")).toBeNull();
  expect(screen.queryByRole("button", { name: "继续创作" })).toBeNull();
  expect(api.confirm).toHaveBeenCalledTimes(1);
  await screen.findByRole("button", { name: "生成" });
  expect(api.resolve.mock.calls.at(-1)?.[1].action).toBe("acknowledge_result");
  expect(api.confirm).toHaveBeenCalledTimes(1);
});

it("生成工作台报告原任务并等结算回执解锁输入，只确认一次", async () => {
  current = {
    epoch: 1,
    submission: { id, state: "accepted", operation_id: id },
  };
  const onOperationReady = mockFn();
  const workspace = (settledOperations: ReadonlySet<string>) => (
    <RichGeneration
      projectID={project.id}
      seed={{ project, capability: "image", creationType: "image", prompt: "" }}
      presentation="conversation"
      settledOperations={settledOperations}
      onOperationReady={onOperationReady}
    />
  );
  const view = render(workspace(new Set()));
  expect(
    await screen.findByRole("button", { name: "生成处理中" }),
  ).toHaveProperty("disabled", true);
  await waitFor(() => expect(onOperationReady).toHaveBeenCalledWith(id, id));
  expect(api.resolve).not.toHaveBeenCalled();
  view.rerender(workspace(new Set([id])));
  await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1));
  expect(api.resolve.mock.calls[0][1].action).toBe("acknowledge_result");
  expect(onOperationReady).toHaveBeenCalledTimes(1);
  expect(api.quote).not.toHaveBeenCalled();
});

it("创作入口等待时只显示可访问动效，完成后直接展示结果", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "submitted",
    outputs: [],
  });
  render(<TaskDetail projectID={project.id} id={id} presentation="inline" />);
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  expect(screen.getByRole("progressbar", { name: "生成中" }).textContent).toBe(
    "",
  );
  expect(screen.queryByRole("button", { name: "取消生成" })).toBeNull();
  expect(screen.queryByText("正在生成")).toBeNull();
});

it("shows explicit unreviewed text and downloads the whole original without adopting a truncated preview", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: project.id,
    status: "completed",
    capability: "text.generate",
    outputs: [
      {
        id: version,
        kind: "json",
        text: "有界预览",
        text_truncated: true,
        moderation_status: "skipped",
        output_policy: "unreviewed_text_v1",
      },
    ],
    billing_outcome: {
      charge_state: "settled",
      delivery_state: "ready",
      charged_micros: 100000,
    },
  });
  api.text.mockResolvedValue("完整的原始生成文本");
  const adopt = mockFn();
  const available = mockFn();
  render(
    <TaskDetail
      id={id}
      projectID={project.id}
      outputID={version}
      presentation="asset"
      onAvailabilityChange={available}
      onAdoptText={adopt}
    />,
  );
  await screen.findByText("有界预览");
  expect(available).toHaveBeenLastCalledWith(true);
  expect(screen.getByText(/此文本未经内容审核/)).toBeTruthy();
  expect(screen.getByText(/预览不能直接采用/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "采用结果到画布" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "下载完整文本" }));
  await waitFor(() =>
    expect(api.text).toHaveBeenCalledWith(
      { id, project_id: project.id },
      { responseType: "text" },
    ),
  );
  await waitFor(() => expect(api.download).toHaveBeenCalled());
  expect(adopt).not.toHaveBeenCalled();
});

it.each(["provider_empty_text", "provider_output_refused"])(
  "shows known no-text outcome %s with the settled bill",
  async (failure_code) => {
    api.get.mockResolvedValue({
      id,
      project_id: project.id,
      status: "failed",
      capability: "text.generate",
      failure_code,
      outputs: [],
      billing_outcome: {
        charge_state: "settled",
        delivery_state: "unrecoverable",
        charged_micros: 100000,
      },
    });
    render(<TaskDetail id={id} projectID={project.id} />);
    await screen.findByText(/原调用已按实际用量结算|原账单保留/);
    fireEvent.click(screen.getByRole("button", { name: "费用记录" }));
    expect(await screen.findByText(/已记录实扣/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "采用结果到画布" })).toBeNull();
  },
);

it("画布视频可切换首尾帧与视频编辑，并使用各模式发布的参数", async () => {
  const modes = ["text2video", "image2video", "video_edit", "video_extend"];
  api.models.mockResolvedValue({
    items: [
      {
        id,
        available: true,
        display_name: "Seedance 2.5",
        capability: "video.generate",
        input_roles: ["prompt", "first_frame", "last_frame", "reference_video"],
        mode_availability: modes.map((mode) => ({ mode, available: true })),
        current_version: {
          id: version,
          modes,
          param_schema: [
            {
              field: "duration",
              label: "视频时长",
              type: "integer",
              component: "input",
              min: 4,
              max: 30,
              default: 5,
              for_modes: ["text2video", "image2video", "video_extend"],
            },
          ],
          limits: {
            max_outputs: 1,
            roles: {
              first_frame: {
                types: ["image"],
                min_count: 1,
                max_count: 1,
                for_modes: ["image2video"],
              },
              last_frame: {
                types: ["image"],
                max_count: 1,
                for_modes: ["image2video"],
              },
              reference_video: {
                types: ["video"],
                max_count: 1,
                for_modes: ["video_edit", "video_extend"],
              },
            },
          },
        },
      },
    ],
  });
  const draft = {
    ...emptyPromptDraft(),
    modelVersion: version,
    mode: "text2video",
  };
  const onChange = mockFn();
  render(
    <RichGeneration
      projectID={project.id}
      seed={{
        project,
        prompt: "",
        capability: "video",
        source: { canvas_id: project.canvas_id, node_id: id },
      }}
      presentation="canvas"
      canvas={{
        contextKey: `canvas/${id}`,
        draft,
        onChange,
        flush: async () => ({
          kind: "canvas_input",
          canvas_id: project.canvas_id,
          node_id: id,
          canvas_revision: 1,
          input_revision: 1,
        }),
      }}
    />,
  );
  const modeMenu = await screen.findByRole("button", { name: "视频参考模式" });
  await waitFor(() => expect(modeMenu.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(modeMenu, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "首尾帧" }));
  await screen.findByRole("button", { name: "尾帧" });
  expect(screen.getByRole("button", { name: "首帧" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "生成参数" }).textContent,
  ).toContain("5s");
  await waitFor(() => expect(modeMenu.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(modeMenu, { key: "ArrowDown" });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "视频编辑" }),
  );
  await waitFor(() => expect(modeMenu.textContent).toContain("视频编辑"));
  expect(screen.queryByRole("button", { name: "生成参数" })).toBeNull();
  expect(screen.queryByRole("button", { name: "首帧" })).toBeNull();
  expect(api.confirm).not.toHaveBeenCalled();
});

it.each(["home", "conversation"] as const)(
  "%s 视频在当前模型的全能参考与首帧间切换，只显示发布的帧角色",
  async (presentation) => {
    const modes = ["text2video", "image2video", "omni_reference"];
    api.models.mockResolvedValue({
      items: [
        {
          id,
          available: true,
          display_name: "视频模型",
          capability: "video.generate",
          mode_availability: modes.map((mode) => ({ mode, available: true })),
          input_roles: ["prompt", "reference_image", "first_frame"],
          current_version: {
            id: version,
            modes,
            param_schema: [],
            limits: {
              max_outputs: 1,
              roles: {
                first_frame: {
                  types: ["image"],
                  for_modes: ["image2video"],
                  min_count: 1,
                  max_count: 1,
                },
                reference_image: {
                  types: ["image"],
                  for_modes: ["omni_reference"],
                  max_count: 4,
                },
              },
            },
          },
        },
      ],
    });
    render(
      <RichGeneration
        projectID={project.id}
        seed={{
          project,
          capability: "video",
          creationType: "video",
          prompt: "",
        }}
        presentation={presentation}
      />,
    );
    if (presentation === "home") {
      const model = await screen.findByRole("button", { name: "生成模型" });
      await waitFor(() => expect(model.hasAttribute("disabled")).toBe(false));
      fireEvent.keyDown(model, { key: "ArrowDown" });
      fireEvent.click(
        await screen.findByRole("menuitemradio", { name: "视频模型" }),
      );
    }
    const trigger = await screen.findByRole("button", {
      name: "视频参考模式",
    });
    expect(trigger.textContent).toContain("全能参考");
    await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "首帧" }));
    expect(await screen.findByRole("button", { name: "首帧" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "尾帧" })).toBeNull();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.quote).not.toHaveBeenCalled();
    expect(api.confirm).not.toHaveBeenCalled();
  },
);

it.each(["home", "conversation"] as const)(
  "%s 图片展示模型支持的背景，保留生成数量",
  async (presentation) => {
    api.models.mockResolvedValue({
      items: [
        {
          id,
          available: true,
          display_name: "图片模型",
          capability: "image.generate",
          mode_availability: [{ mode: "text2image", available: true }],
          current_version: {
            id: version,
            modes: ["text2image"],
            limits: { max_outputs: 2 },
            param_schema: [
              {
                field: "background",
                label: "背景选项",
                type: "string",
                component: "select",
                enum: ["transparent", "opaque"],
                default: "opaque",
              },
            ],
          },
        },
      ],
    });
    render(
      <RichGeneration
        projectID={project.id}
        seed={{
          project,
          capability: "image",
          creationType: "image",
          prompt: "",
        }}
        presentation={presentation}
      />,
    );
    if (presentation === "home") {
      const model = await screen.findByRole("button", { name: "生成模型" });
      await waitFor(() => expect(model.hasAttribute("disabled")).toBe(false));
      fireEvent.keyDown(model, { key: "ArrowDown" });
      fireEvent.click(
        await screen.findByRole("menuitemradio", { name: /^图片模型/ }),
      );
    }
    expect(
      await screen.findByRole("button", { name: "生成数量" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "图片背景" }));
    fireEvent.click(await screen.findByRole("radio", { name: "透明" }));
    expect(
      screen.getByRole("button", { name: "图片背景" }).textContent,
    ).toContain("透明");
    expect(screen.queryByRole("button", { name: "生成参数" })).toBeNull();
    expect(api.quote).not.toHaveBeenCalled();
  },
);

it("首页图片使用比例尺寸摘要，展示画质并隐藏重复尺寸输入", async () => {
  const models = await api.models();
  const model = models.items[0];
  model.display_name = "GPT Image 2.5 Flare";
  model.current_version.param_schema = [
    {
      field: "size",
      label: "size",
      component: "select",
      type: "string",
      enum: ["1024x1024", "1536x1024", "1024x1536"],
      default: "1024x1024",
    },
    {
      field: "quality",
      label: "quality",
      component: "select",
      type: "string",
      enum: ["low", "medium", "high"],
      default: "medium",
    },
  ];
  api.models.mockResolvedValue(models);
  render(
    <RichGeneration
      projectID={project.id}
      presentation="home"
      seed={{ project, capability: "image", creationType: "image", prompt: "" }}
    />,
  );
  const picker = await screen.findByRole("button", { name: "生成模型" });
  await waitFor(() => expect(picker.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /^GPT Image 2\.5 Flare/ }),
  );

  const format = screen.getByRole("button", { name: "生成参数" });
  expect(format.textContent).toContain("1:1");
  expect(format.textContent).toContain("1024 × 1024");
  expect(
    screen.getByRole("button", { name: "图片画质" }).textContent,
  ).toContain("中");
  fireEvent.click(format);
  fireEvent.click(await screen.findByRole("radio", { name: "2:3" }));
  expect(format.textContent).toContain("2:3");
  if (format.getAttribute("aria-expanded") === "false") fireEvent.click(format);
  expect(format.textContent).toContain("1024 × 1536");
  expect(screen.queryByRole("textbox", { name: "宽度（像素）" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "高度（像素）" })).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(api.quote).not.toHaveBeenCalled();
});

it("视频参考直接断开指定连线，空素材也可移除", async () => {
  const { canvas, props, rerender } = await compactWorkspace(
    false,
    [],
    false,
    "video",
  );
  const onDisconnect = jest.fn<(id: string) => boolean>(() => true);
  const edgeID = crypto.randomUUID();
  rerender(
    <RichGeneration
      {...props}
      canvas={{
        ...canvas,
        onDisconnect,
        incomingSources: [
          {
            edgeID,
            nodeID: crypto.randomUUID(),
            kind: "image",
            title: "错连素材",
          },
        ],
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "断开错连素材" }));
  expect(onDisconnect).toHaveBeenCalledWith(edgeID);
});

it.each(["ready", "wrong-revision", "unavailable", "incomplete"] as const)(
  "对话组图按原顺序对应操作，只有完整、已授权的结果进入图库 (%s)",
  async (mode) => {
    const second = "3b638de3-f4cc-4c67-bfa3-e0b05bd483e5";
    const images = [id, second];
    const onReference = mockFn(async () => {});
    const onAdopt = mockFn();
    setCreationScope("gallery");
    try {
      api.get.mockResolvedValue({
        id,
        project_id: project.id,
        status: "completed",
        capability: "image.generate",
        output_count: mode === "incomplete" ? 3 : 2,
        inputs: [],
        outputs: images
          .map((asset, index) => ({
            id: asset,
            kind: "image",
            moderation_status: "passed",
            sequence: index,
            media_asset_id: asset,
            media_asset_revision: 8 + index,
          }))
          .reverse(),
      });
      api.preview.mockImplementation(
        async ({ asset_id }: { asset_id: string }) => ({
          asset: {
            id: asset_id,
            kind: "image",
            project_id: project.id,
            revision: mode === "wrong-revision" ? 7 : asset_id === id ? 8 : 9,
          },
          expires_at: new Date(Date.now() + 60000).toISOString(),
          url: "https://fixture.test/" + asset_id,
        }),
      );
      const { container } = render(
        <TaskDetail
          id={id}
          projectID={project.id}
          presentation="conversation"
          resultActions
          onReference={onReference}
          onAdopt={onAdopt}
        />,
      );
      if (mode === "ready" || mode === "unavailable") {
        const open = await screen.findByRole("button", {
          name: "查看大图 · 第 2 张",
        });
        expect(screen.queryByText("预览结果")).toBeNull();
        expect(
          container.querySelectorAll('[data-slot="image-gallery"]'),
        ).toHaveLength(1);
        expect(container.querySelectorAll("img")).toHaveLength(2);
        expect(open.querySelector("img")?.getAttribute("src")).toBe(
          "https://fixture.test/" + second,
        );
        if (mode === "ready") {
          fireEvent.click(open);
          const dialog = await screen.findByRole("dialog");
          expect(within(dialog).getByRole("img").getAttribute("alt")).toBe(
            "第 2 张",
          );
          fireEvent.keyDown(document, { key: "ArrowLeft" });
          expect(within(dialog).getByRole("img").getAttribute("alt")).toBe(
            "第 1 张",
          );
          expect(onReference).not.toHaveBeenCalled();
          expect(onAdopt).not.toHaveBeenCalled();
          fireEvent.keyDown(dialog, { key: "Escape" });
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          expect(screen.getAllByText("下载原件")).toHaveLength(2);
        } else {
          fireEvent.error(open.querySelector("img")!);
        }
      }
      if (mode !== "ready") {
        expect(await screen.findAllByText("预览结果")).toHaveLength(2);
        expect(
          container.querySelector('[data-slot="image-gallery"]'),
        ).toBeNull();
      }
      expect(api.preview).toHaveBeenCalledTimes(mode === "incomplete" ? 0 : 2);
      expect(screen.getAllByText(/第 \d 张/).map((x) => x.textContent)).toEqual(
        ["第 1 张", "第 2 张"],
      );
      await act(async () => {
        fireEvent.click(screen.getAllByText("用作参考")[1]!);
      });
      expect(onReference).toHaveBeenCalledWith(second, "image", 9);
      expect(onAdopt).not.toHaveBeenCalled();
      expect(api.quote).not.toHaveBeenCalled();
      expect(api.confirm).not.toHaveBeenCalled();
      act(() => setCreationScope("retired"));
      expect(container.querySelector('[data-slot="image-gallery"]')).toBeNull();
    } finally {
      cleanup();
      setCreationScope(null);
    }
  },
);

it.each([false, true])(
  "时间线恢复完整草稿，只有重新生成才请求一次报价，等待本人确认 review=%s",
  async (review) => {
    const draft = emptyPromptDraft();
    draft.document.content[0].content = [
      { type: "text", text: "夕阳下的海面，保持原构图" },
    ];
    draft.mode = "text_to_image";
    draft.modelVersion = version;
    draft.params = { output_count: 1 };
    api.preferences.mockResolvedValue({
      prompt_suffix: "不应重复",
      theme: "system",
      revision: "1",
    });
    const reuse = {
      id,
      project_id: project.id,
      status: "completed" as const,
      capability: "image.generate",
      requested_by_me: true,
      editor_draft: draftRequest(draft),
      inputs: [],
      outputs: [],
    };
    render(
      <RichGeneration
        projectID={project.id}
        seed={{
          project,
          capability: "image",
          creationType: "image",
          prompt: "",
          reuse,
        }}
        presentation="conversation"
        reviewReuse={review}
        settledOperations={new Set()}
      />,
    );
    if (review) {
      expect(
        await screen.findByRole("dialog", { name: "确认生成" }),
      ).toBeTruthy();
      expect(api.quote).toHaveBeenCalledTimes(1);
      expect(api.quote.mock.calls[0][1]).toMatchObject({
        force_regenerate: true,
        input_source: { kind: "prompt_draft", draft_id: id },
      });
    } else {
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "检查费用" })).toHaveProperty(
          "disabled",
          false,
        ),
      );
      expect(api.quote).not.toHaveBeenCalled();
    }
    expect(api.create.mock.calls[0][1].draft).toMatchObject({
      document: draft.document,
      modelVersion: version,
      mode: draft.mode,
      params: draft.params,
    });
    expect(api.confirm).not.toHaveBeenCalled();
  },
);
