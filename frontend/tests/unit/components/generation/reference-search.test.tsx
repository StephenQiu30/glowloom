import { render, findFeedback } from "../../../feedback";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReferenceSearch } from "@/components/generation/reference-search";
import { getRequestContext, setCreationScope } from "@/lib/request";
const api = vi.hoisted(() => ({
  media: vi.fn(),
  listSubjects: vi.fn(),
  getSubject: vi.fn(),
}));
vi.mock("@/api/media", () => ({ listMediaAssets: api.media }));
vi.mock("@/api/bible", () => ({
  listBibleEntries: api.listSubjects,
  getBibleEntry: api.getSubject,
}));
vi.mock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => null,
}));
beforeEach(() => setCreationScope("scope"));
afterEach(() => {
  cleanup();
  setCreationScope(null);
  vi.useRealTimers();
  vi.resetAllMocks();
});
it("a retired search does not dispatch its debounced project read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  api.media.mockResolvedValue({ items: [] });
  render(
    <ReferenceSearch
      context={getRequestContext()}
      projectID="project"
      initialQuery="旧查询"
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  await act(async () => {
    setCreationScope(null);
    await vi.advanceTimersByTimeAsync(250);
  });
  expect(api.media).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("搜索项目引用")).toBeNull();
});

it("rejects a loaded project candidate immediately after its scope retires", async () => {
  api.media.mockResolvedValue({
    items: [
      {
        id: "old",
        project_id: "project",
        kind: "image",
        file_name: "旧素材.png",
      },
    ],
  });
  const chosen = vi.fn();
  render(
    <ReferenceSearch
      context={getRequestContext()}
      projectID="project"
      initialQuery=""
      onSelect={chosen}
      onClose={vi.fn()}
    />,
  );
  const candidate = await screen.findByRole("option", { name: /旧素材/ });
  const signal = api.media.mock.calls[0][1].signal as AbortSignal;
  act(() => {
    setCreationScope(null);
    fireEvent.click(candidate);
  });
  expect(signal.aborted).toBe(true);
  expect(chosen).not.toHaveBeenCalled();
  expect(screen.queryByRole("option", { name: /旧素材/ })).toBeNull();
});
it("ignores an older authorized search result and selects the current result by keyboard", async () => {
  let release!: (page: API.AssetPage) => void;
  api.media.mockImplementationOnce(
    () =>
      new Promise<API.AssetPage>((resolve) => {
        release = resolve;
      }),
  );
  const chosen = vi.fn();
  render(
    <ReferenceSearch
      context={getRequestContext()}
      projectID="project"
      initialQuery="旧"
      onSelect={chosen}
      onClose={() => {}}
    />,
  );
  await waitFor(() => expect(api.media).toHaveBeenCalledTimes(1));
  api.media.mockResolvedValue({
    items: [
      {
        id: "new",
        project_id: "project",
        kind: "image",
        file_name: "新图片.png",
      },
    ],
  });
  fireEvent.change(screen.getByLabelText("搜索项目引用"), {
    target: { value: "新" },
  });
  await screen.findByRole("option", { name: /新图片/ });
  release({
    items: [
      {
        id: "old",
        project_id: "project",
        kind: "image",
        file_name: "旧图片.png",
      },
    ],
  });
  await waitFor(() =>
    expect(screen.queryByRole("option", { name: /旧图片/ })).toBeNull(),
  );
  fireEvent.keyDown(screen.getByLabelText("搜索项目引用"), { key: "Enter" });
  expect(chosen).toHaveBeenCalledWith([expect.objectContaining({ id: "new" })]);
});
it("rejects a response from a different project", async () => {
  api.media.mockResolvedValue({
    items: [
      {
        id: "other",
        project_id: "private",
        kind: "image",
        file_name: "私有图片",
      },
    ],
  });
  render(
    <ReferenceSearch
      context={getRequestContext()}
      projectID="project"
      initialQuery=""
      onSelect={() => {}}
      onClose={() => {}}
    />,
  );
  await findFeedback();
  expect(screen.queryByText("私有图片")).toBeNull();
});

it("项目引用仍可用原场景主体的固定版本", async () => {
  const project = "11111111-1111-4111-8111-111111111111";
  const id = "22222222-2222-4222-8222-222222222222";
  const version = "33333333-3333-4333-8333-333333333333";
  const head = {
    id,
    project_id: project,
    kind: "location",
    revision: 1,
    current_version_id: version,
  };
  const subject = {
    head,
    current: {
      id: version,
      entry_id: id,
      project_id: project,
      location: { name: "雨巷" },
    },
  };
  api.media.mockResolvedValue({ items: [] });
  api.listSubjects.mockResolvedValue({ entries: [{ head }] });
  api.getSubject.mockResolvedValue(subject);
  const insert = vi.fn();
  render(
    <ReferenceSearch
      context={getRequestContext()}
      projectID={project}
      initialQuery="雨巷"
      onSelect={insert}
      onClose={vi.fn()}
    />,
  );
  fireEvent.keyDown(screen.getByRole("combobox", { name: "引用检索类型" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "场景主体" }));
  fireEvent.click(await screen.findByRole("option", { name: /雨巷/ }));
  expect(api.listSubjects).toHaveBeenCalledWith(
    expect.objectContaining({ pid: project, kind: "location" }),
    expect.anything(),
  );
  expect(api.getSubject).toHaveBeenCalledWith(
    { pid: project, kind: "location", id },
    expect.anything(),
  );
  expect(insert).toHaveBeenCalledWith([expect.objectContaining({ subject })]);
});

it("uses command keyboard selection without submitting the separate batch checkboxes", async () => {
  api.media.mockResolvedValue({
    items: ["first", "second"].map((id) => ({
      id,
      project_id: "project",
      kind: "image",
      file_name: `${id}.png`,
    })),
  });
  const chosen = vi.fn();
  render(
    <ReferenceSearch
      context={getRequestContext()}
      projectID="project"
      initialQuery=""
      onSelect={chosen}
      onClose={() => {}}
    />,
  );
  await screen.findByRole("option", { name: /second.png/ });
  const search = screen.getByLabelText("搜索项目引用");
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(chosen).toHaveBeenCalledTimes(1);
  expect(chosen).toHaveBeenCalledWith([
    expect.objectContaining({ id: "second" }),
  ]);

  chosen.mockClear();
  fireEvent.click(screen.getByRole("checkbox", { name: "second.png" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "first.png" }));
  expect(chosen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "插入所选 2 项" }));
  expect(chosen).toHaveBeenCalledWith([
    expect.objectContaining({ id: "second" }),
    expect.objectContaining({ id: "first" }),
  ]);
});
