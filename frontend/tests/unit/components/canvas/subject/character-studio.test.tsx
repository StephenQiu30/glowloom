import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import type { ComponentProps } from "react";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { RichGeneration } from "@/components/generation/rich-generation";
import { validatePromptDraft } from "@/components/generation/prompt-document";
import { mockFn } from "../../../../test-mocks";

type Composer = ComponentProps<typeof RichGeneration>;
const api = {
  list: mockFn(),
  version: mockFn(),
  preview: mockFn(),
  guard: mockFn(),
};
let composer: Composer;
jest.doMock("@/api/subjects", () => ({
  listSubjects: api.list,
  getSubjectVersion: api.version,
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

const { CharacterStudio } =
  require("@/components/canvas-editor/subject/character-studio") as typeof import("@/components/canvas-editor/subject/character-studio");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const projectID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const subject = {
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
  render(
    <CharacterStudio
      client={client}
      projectID={projectID}
      actorID="actor"
      scopeID="scope"
      onCreate={create}
      onClose={close}
    />,
  );
  return { create, close, epoch };
}
const button = (name: string) => screen.getByRole("button", { name });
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
