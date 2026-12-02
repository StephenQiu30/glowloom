import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

const api = (() => ({ list: mockFn(), get: mockFn() }))();

jest.doMock("@/api/bible", () => ({
  listBibleEntries: api.list,
  getBibleEntry: api.get,
}));

jest.doMock("@/components/subjects/subject-editor", () => ({
  SubjectEditor: () => null,
}));

jest.doMock("@/components/subjects/subject-detail", () => ({
  SubjectDetail: () => null,
}));

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => null,
}));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { SubjectList } =
  require("@/components/subjects/subject-list") as typeof import("@/components/subjects/subject-list");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const project = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const version = "33333333-3333-4333-8333-333333333333";
const detail = {
  head: {
    id,
    project_id: project,
    kind: "character",
    revision: 1,
    current_version_id: version,
  },
  current: {
    id: version,
    entry_id: id,
    project_id: project,
    character: { name: "角色" },
  },
};
afterEach(() => {
  cleanup();
  setCreationScope(null);
  resetTestMocks();
});

it("空间退休时取消分页，迟到的列表不读取详情", async () => {
  setCreationScope(project);
  const response = Promise.withResolvers<unknown>();
  api.list.mockReturnValueOnce(response.promise);
  api.get.mockResolvedValue(detail);
  render(<SubjectList projectID={project} />);
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => {
    setCreationScope(id);
    response.resolve({ entries: [detail] });
  });
  expect(api.get).not.toHaveBeenCalled();
  expect(api.list.mock.calls[0][1].signal.aborted).toBe(true);
  expect(screen.queryByRole("button", { name: "创建角色" })).toBeNull();
});

it("换空间停止剩余详情批次，已经发出的读取共用原授权", async () => {
  setCreationScope(project);
  const pending = Promise.withResolvers<unknown>();
  const entries = Array.from({ length: 9 }, (_, index) => ({
    head: { ...detail.head, id: `22222222-2222-4222-8222-22222222222${index}` },
  }));
  api.list.mockResolvedValue({ entries });
  api.get.mockImplementation(async ({ id: entryID }) => {
    await pending.promise;
    return {
      ...detail,
      head: { ...detail.head, id: entryID },
      current: { ...detail.current, entry_id: entryID },
    };
  });
  render(<SubjectList projectID={project} />);
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(8));
  const signal = api.list.mock.calls[0][1].signal;
  expect(
    api.get.mock.calls.every(([, options]) => options.signal === signal),
  ).toBe(true);
  await act(async () => {
    setCreationScope(id);
    pending.resolve(undefined);
  });
  expect(signal.aborted).toBe(true);
  expect(api.get).toHaveBeenCalledTimes(8);
});

it("主体页复用真实游标前后翻页，调整数量回到首屏", async () => {
  const otherID = "44444444-4444-4444-8444-444444444444";
  const other = {
    head: { ...detail.head, id: otherID },
    current: {
      ...detail.current,
      entry_id: otherID,
      character: { name: "另一角色" },
    },
  };
  api.get.mockImplementation(async (params) =>
    params.id === otherID ? other : detail,
  );
  api.list.mockImplementation(async (params) =>
    params.cursor
      ? { entries: [other], next_cursor: undefined }
      : { entries: [detail], next_cursor: "next-subject-page" },
  );
  render(<SubjectList projectID={project} />);
  await screen.findByText("角色");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("另一角色");
  expect(screen.queryByText("角色")).toBeNull();
  expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({
    limit: 20,
    cursor: "next-subject-page",
  });
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  await screen.findByText("角色");
  fireEvent.keyDown(
    screen.getByRole("combobox", { name: "主体分页每页数量" }),
    { key: "ArrowDown" },
  );
  fireEvent.click(await screen.findByRole("option", { name: "50 条" }));
  await waitFor(() =>
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({
      limit: 50,
      cursor: undefined,
    }),
  );
});
it.each(["success", "failure"])(
  "筛选切换后丢弃旧分页的 %s，不覆盖新游标或加载状态",
  async (outcome) => {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    let deletedResolve!: (v: unknown) => void;
    api.get.mockResolvedValue(detail);
    api.list
      .mockResolvedValueOnce({ entries: [detail], next_cursor: "active-page" })
      .mockImplementationOnce(
        () =>
          new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((yes) => {
            deletedResolve = yes;
          }),
      )
      .mockResolvedValue({ entries: [], next_cursor: undefined });
    render(<SubjectList projectID={project} />);
    await screen.findByText("角色");
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "已删除" }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    await act(async () => {
      if (outcome === "success")
        resolve({ entries: [], next_cursor: "stale-page" });
      else reject(new Error("stale failure"));
    });
    expect(screen.getByLabelText("正在读取主体")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
    await act(async () =>
      deletedResolve({ entries: [], next_cursor: "deleted-page" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(4));
    expect(api.list.mock.calls[3][0]).toMatchObject({
      deleted: true,
      cursor: "deleted-page",
    });
    expect(api.list.mock.calls[1][1].signal.aborted).toBe(true);
  },
);
