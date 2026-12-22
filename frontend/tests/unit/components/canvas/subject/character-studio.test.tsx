import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { Activity, type ComponentProps } from "react";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { RichGeneration } from "@/components/generation/rich-generation";
import { validatePromptDraft } from "@/components/generation/prompt-document";
import { mockFn } from "../../../../test-mocks";

type Composer = ComponentProps<typeof RichGeneration>;
const api = {
  list: mockFn(),
  version: mockFn(),
  update: mockFn(),
  read: mockFn(),
  preview: mockFn(),
  guard: mockFn(),
  image: mockFn(),
  catalog: mockFn(),
  prepare: mockFn(),
  upload: mockFn(),
};
let composer: Composer;
jest.doMock("@/api/subjects", () => ({
  listSubjects: api.list,
  getSubjectVersion: api.version,
  updateSubject: api.update,
  getSubject: api.read,
}));
jest.doMock("@/api/media", () => ({ getMediaPreview: api.preview }));
jest.doMock("@/components/subjects/unified-media", () => ({
  UnifiedSubjectMedia: () => null,
}));
jest.doMock("@/components/feedback/feedback-toast", () => ({
  FeedbackToast: ({ message }: { message: string }) => (
    <p role="alert">{message}</p>
  ),
}));
jest.doMock("@/components/generation/rich-generation", () => ({
  RichGeneration: (props: Composer) => {
    composer = props;
    props.onCloseGuard?.(api.guard);
    return <div aria-label="角色编辑器" />;
  },
}));

jest.doMock("@/components/canvas-editor/subject/character-landmarks", () => ({
  CharacterDetection: class {
    async detect() {
      return { faces: [], bodies: [] };
    }
    close() {}
  },
}));
jest.doMock("@/components/canvas-editor/subject/character-materials", () => ({
  readCharacterImage: api.image,
  characterFile: api.prepare,
  importCharacterFiles: api.upload,
}));
jest.doMock("@/lib/project-model-catalog", () => ({
  readProjectModelCatalog: api.catalog,
}));
jest.doMock("@/components/canvas-editor/subject/character-retouch", () => ({
  ...jest.requireActual<
    typeof import("@/components/canvas-editor/subject/character-retouch")
  >("@/components/canvas-editor/subject/character-retouch"),
  renderCharacter: () => {},
}));
const { CharacterEditor } =
  require("@/components/canvas-editor/subject/character-editor") as typeof import("@/components/canvas-editor/subject/character-editor");
const { characterTemplates } =
  require("@/components/canvas-editor/subject/character-templates") as typeof import("@/components/canvas-editor/subject/character-templates");
const { CharacterCommandDialog } =
  require("@/components/canvas-editor/subject/character-command") as typeof import("@/components/canvas-editor/subject/character-command");
const { CharacterStudio } =
  require("@/components/canvas-editor/subject/character-studio") as typeof import("@/components/canvas-editor/subject/character-studio");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const projectID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const subject: ComponentProps<typeof CharacterCommandDialog>["subject"] = {
  id: "11111111-1111-4111-8111-111111111111",
  version_id: "22222222-2222-4222-8222-222222222222",
  owner_scope_id: "scope",
  revision: 2,
  type: "character",
  name: "灯塔看守人",
  description: "蓝色外套",
  primary: {
    binding_id: "33333333-3333-4333-8333-333333333333",
    asset_id: "44444444-4444-4444-8444-444444444444",
    asset_revision: 2,
    kind: "image",
    file_name: "role.png",
    mime_type: "image/png",
  },
  references: [],
  favorite: false,
  created_at: "2026-11-28T00:00:00Z",
  updated_at: "2026-11-28T00:00:00Z",
};
const asset = {
  id: "55555555-5555-4555-8555-555555555555",
  revision: 3,
  kind: "image",
  project_id: projectID,
};

beforeEach(() => {
  setCreationScope("scope");
  api.list.mockResolvedValue({
    current_actor_id: "actor",
    current_scope_id: "scope",
    page: 1,
    page_size: 20,
    total: 1,
    items: [subject],
    capabilities: { intelligent_voice: { available: false } },
  });
  api.version.mockResolvedValue(subject);
  api.preview.mockResolvedValue({ asset });
  api.guard.mockResolvedValue(true);
  api.image.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  for (const fn of Object.values(api)) fn.mockReset();
});
function openStudio() {
  const create = mockFn(() => true),
    close = mockFn(),
    epoch = mockFn(() => "v1");
  const client = {
    getDocumentEpoch: epoch,
    getSnapshot: () => ({ writable: true, migration: false }),
  } as unknown as CanvasYjsLiveSession;
  const studio = (hidden: boolean) => (
    <Activity mode={hidden ? "hidden" : "visible"}>
      <CharacterStudio
        client={client}
        projectID={projectID}
        actorID="actor"
        scopeID="scope"
        onCreate={create}
        onClose={close}
      />
    </Activity>
  );
  const { rerender } = render(studio(false));
  return {
    create,
    close,
    epoch,
    suspend: (hidden: boolean) => rerender(studio(hidden)),
  };
}
const button = (name: string) => screen.getByRole("button", { name });
it("服装造型先核对项目参考能力，不支持时保留服装和权限选择且不上传", async () => {
  api.catalog.mockResolvedValue([
    {
      available: true,
      mode_availability: [{ mode: "text2image", available: true }],
      current_version: { id: "text-only", modes: ["text2image"] },
      input_roles: ["prompt"],
    },
    {
      available: true,
      mode_availability: [{ mode: "image_layers", available: true }],
      input_roles: ["reference_image"],
      current_version: {
        id: "layers-only",
        modes: ["image_layers"],
        limits: { roles: { reference_image: { types: ["image"] } } },
      },
    },
  ]);
  render(
    <CharacterEditor
      client={{} as CanvasYjsLiveSession}
      role={characterTemplates[0]}
      actorID="actor"
      scopeID="scope"
      projectID={projectID}
      onClose={mockFn()}
      onBack={mockFn()}
      onSaved={mockFn()}
      checkOwner={() => {}}
    />,
  );
  fireEvent.click(button("服装造型"));
  const jacket = "姜黄色复古夹克和牛仔裤";
  await waitFor(() =>
    expect(button(jacket).hasAttribute("disabled")).toBe(false),
  );
  fireEvent.click(button(jacket));
  const design = () => button("生成新造型");
  expect(design().hasAttribute("disabled")).toBe(true);
  const consent = screen.getByRole("checkbox", {
    name: "我有使用权限，且无待授权真人内容。",
  });
  fireEvent.click(consent);
  await waitFor(() => expect(design().hasAttribute("disabled")).toBe(false));
  fireEvent.click(design());
  await screen.findByText("暂无支持当前参考的模型");
  expect(api.catalog).toHaveBeenCalledWith(
    { project_id: projectID, capability: "image.generate", limit: 100 },
    { signal: expect.any(AbortSignal) },
  );
  expect(api.prepare).not.toHaveBeenCalled();
  expect(api.upload).not.toHaveBeenCalled();
  expect(button(jacket).getAttribute("aria-pressed")).toBe("true");
  expect(consent.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(button(jacket));
  expect(screen.queryByText("暂无支持当前参考的模型")).toBeNull();
});
it("精修改名按 Enter 应用，输入法选词和 Esc 均不会关掉正在精修的角色", async () => {
  const close = mockFn(),
    save = mockFn();
  render(
    <CharacterEditor
      client={{} as CanvasYjsLiveSession}
      role={characterTemplates[0]}
      actorID="actor"
      scopeID="scope"
      projectID={projectID}
      onClose={close}
      onBack={mockFn()}
      onSaved={save}
      checkOwner={() => {}}
    />,
  );
  const rename = () => button("编辑角色名称");
  const field = () => screen.getByRole("textbox", { name: "角色名称" });
  fireEvent.click(rename());
  fireEvent.change(field(), { target: { value: "夜班守塔人" } });
  fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
  expect(field()).toBeTruthy();
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(screen.getByRole("heading", { name: "夜班守塔人" })).toBeTruthy();
  fireEvent.click(rename());
  fireEvent.change(field(), { target: { value: "未确认" } });
  fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
  expect(field()).toBeTruthy();
  fireEvent.keyDown(field(), { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "夜班守塔人" })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(rename()));
});

it("同一画布重连后保留搜索词，丢弃断开前的角色读取并允许再次选择", async () => {
  let resolveOld!: (value: typeof subject) => void;
  api.version.mockImplementationOnce(
    () =>
      new Promise<typeof subject>((resolve) => {
        resolveOld = resolve;
      }),
  );
  const { create, close, suspend } = openStudio();
  fireEvent.change(screen.getByRole("textbox", { name: "搜索" }), {
    target: { value: "灯塔" },
  });
  fireEvent.click(await screen.findByRole("button", { name: subject.name }));
  expect(api.version).toHaveBeenCalledTimes(1);
  const signal = api.version.mock.calls[0][1].signal as AbortSignal;
  suspend(true);
  expect(signal.aborted).toBe(true);
  suspend(false);
  await act(async () => resolveOld(subject));
  expect(screen.queryByRole("button", { name: "精修角色" })).toBeNull();
  expect(
    (screen.getByRole("textbox", { name: "搜索" }) as HTMLInputElement).value,
  ).toBe("灯塔");
  const again = await screen.findByRole("button", { name: subject.name });
  expect(again.hasAttribute("disabled")).toBe(false);
  fireEvent.click(again);
  await screen.findByRole("button", { name: "精修角色" });
  expect(create).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("重连中断角色改名后只允许用同一请求核对结果，不能带新名称重发", async () => {
  const updated = {
    ...subject,
    name: "夜班",
    revision: subject.revision + 1,
    version_id: asset.id,
  };
  api.update
    .mockImplementationOnce(
      (_params, _body, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("已取消", "AbortError")),
            { once: true },
          );
        }),
    )
    .mockResolvedValue(updated);
  api.read.mockResolvedValue(updated);
  const done = mockFn();
  const client = {
    getSnapshot: () => ({ writable: true }),
  } as unknown as CanvasYjsLiveSession;
  const dialog = (hidden: boolean) => (
    <Activity mode={hidden ? "hidden" : "visible"}>
      <CharacterCommandDialog
        subject={subject}
        action="rename"
        client={client}
        checkOwner={() => {}}
        onClose={() => {}}
        onDone={done}
      />
    </Activity>
  );
  const { rerender } = render(dialog(false));
  fireEvent.change(screen.getByRole("textbox", { name: "角色名称" }), {
    target: { value: updated.name },
  });
  fireEvent.click(button("重命名"));
  expect(api.update).toHaveBeenCalledTimes(1);
  rerender(dialog(true));
  rerender(dialog(false));
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(
    screen.getByRole("textbox", { name: "角色名称" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(done).toHaveBeenCalledWith(
      expect.objectContaining({ name: updated.name }),
    ),
  );
  expect(api.update).toHaveBeenCalledTimes(2);
  const [first, second] = api.update.mock.calls;
  expect(first[1]).toEqual(second[1]);
  expect(first[2].headers["Idempotency-Key"]).toBeTruthy();
  expect(second[2].headers).toEqual(first[2].headers);
  expect(first[2].signal.aborted).toBe(true);
  expect(second[2].signal.aborted).toBe(false);
});
it("重连时遇到不同画布会话则关闭造型室，旧草稿不能写入新画布", async () => {
  const { create, close, epoch, suspend } = openStudio();
  fireEvent.click(button("北境游侠"));
  suspend(true);
  epoch.mockReturnValue("v2");
  suspend(false);
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(create).not.toHaveBeenCalled();
});

it("opens an image draft, waits for its close guard and never creates a node on back", async () => {
  const { create, close } = openStudio();
  fireEvent.click(button("生成新角色"));
  expect(composer.seed).toMatchObject({
    creationType: "image",
    capability: "image",
    prompt: "",
  });
  expect(composer.reviewQuote).toBe(true);
  expect(composer.seed.composer).toBeUndefined();
  api.guard.mockResolvedValueOnce(false);
  fireEvent.click(button("返回"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "草稿保存尚未确认",
  );
  fireEvent.click(button("返回"));
  expect(
    await screen.findByRole("button", { name: "生成新角色" }),
  ).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
});
it("loads characters with the pinned version and defers creation until the source is accepted", async () => {
  const { create, close } = openStudio();
  fireEvent.click(await screen.findByRole("button", { name: subject.name }));
  expect(api.list.mock.calls[0][0]).toMatchObject({
    type: "character",
    page: 1,
  });
  await screen.findByRole("button", { name: "精修角色" });
  expect(screen.queryByLabelText("角色编辑器")).toBeNull();
  fireEvent.click(button("角色造型"));
  await screen.findByLabelText("角色编辑器");
  expect(api.version.mock.calls[0][0]).toEqual({
    id: subject.id,
    version: subject.version_id,
  });
  const draft = composer.seed.composer!;
  validatePromptDraft(draft);
  expect(draft.references[0].source).toMatchObject({
    kind: "subject",
    sourceId: subject.id,
    sourceVersion: subject.version_id,
  });
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(button("添加到画布"));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "subject",
      title: subject.name,
      media: expect.objectContaining({
        kind: "subject",
        subject: expect.objectContaining({ version_id: subject.version_id }),
      }),
    }),
  );
});
it("rejects an obsolete subject response before opening a composer", async () => {
  api.version.mockResolvedValue({ ...subject, version_id: asset.id });
  const { create } = openStudio();
  fireEvent.click(await screen.findByRole("button", { name: subject.name }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByLabelText("角色编辑器")).toBeNull();
  expect(create).not.toHaveBeenCalled();
});
it("allows only a verified image in the active project to create a local subject", async () => {
  const { create, close } = openStudio();
  fireEvent.click(button("生成新角色"));
  await act(async () => {
    await expect(composer.onAdopt!(asset.id, "video")).rejects.toThrow(
      "请选择生成的角色图片",
    );
    api.preview.mockResolvedValueOnce({
      asset: { ...asset, project_id: "another" },
    });
    await expect(composer.onAdopt!(asset.id, "image")).rejects.toThrow(
      "生成图片已失效",
    );
    expect(create).not.toHaveBeenCalled();
    await composer.onAdopt!(asset.id, "image");
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "subject",
      primary: { asset_id: asset.id, asset_revision: 3, kind: "image" },
    }),
  );
  expect(close).toHaveBeenCalledTimes(1);
});
it("rejects a changed canvas while the returned media is being verified", async () => {
  const { create, close, epoch } = openStudio();
  fireEvent.click(button("生成新角色"));
  api.preview.mockImplementation(async () => {
    epoch.mockReturnValue("v2");
    return { asset };
  });
  await act(async () => {
    await expect(composer.onAdopt!(asset.id, "image")).rejects.toThrow(
      "画布或空间已变化",
    );
  });
  expect(create).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("关闭角色大图后，焦点回到打开它的缩略图，详情保持打开", async () => {
  const { create, close } = openStudio();
  fireEvent.click(button("灯塔守望者"));
  const view = button("查看三视图");
  view.focus();
  fireEvent.click(view);
  fireEvent.click(await screen.findByRole("button", { name: "关闭预览" }));
  await waitFor(() => expect(document.activeElement).toBe(view));
  expect(button("使用模板")).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});
it("按年代和标题筛选真实视图，在选择模板和返回时不写入画布或角色库", async () => {
  const { create, close } = openStudio();
  const search = screen.getByRole("textbox", { name: "搜索" });
  fireEvent.change(search, { target: { value: "古代" } });
  expect(screen.queryByRole("button", { name: "灯塔守望者" })).toBeNull();
  fireEvent.click(button("北境游侠"));
  expect(button("查看立绘图")).toBeTruthy();
  expect(button("查看肖像特写")).toBeTruthy();
  expect(button("查看三视图")).toBeTruthy();
  fireEvent.click(button("添加到画布"));
  expect(screen.getByRole("checkbox")).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(button("返回"));
  expect(button("北境游侠")).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
});
