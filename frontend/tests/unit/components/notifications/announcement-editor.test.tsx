import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { SWRConfig } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  mockedFunction,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

const router = (() => ({ push: mockFn() }))();

jest.doMock("next/navigation", () => ({ useRouter: () => router }));

jest.doMock("@/api/notifications", () => ({
  listPlatformNotifications: mockFn(),
  createPlatformNotification: mockFn(),
  savePlatformNotification: mockFn(),
  publishPlatformNotification: mockFn(),
}));

jest.doMock("@/components/auth/session", () => ({
  useSession: () => ({
    actor: { id: "admin-1", platform_role: "platform_admin" },
  }),
}));

jest.doMock("@/api/identity", () => ({ platformTeams: mockFn() }));

const { AnnouncementList } =
  require("@/components/notifications/announcement-list") as typeof import("@/components/notifications/announcement-list");
const { AnnouncementEditor } =
  require("@/components/notifications/announcement-editor") as typeof import("@/components/notifications/announcement-editor");
const api =
  require("@/api/notifications") as typeof import("@/api/notifications");
const { requireAnnouncement } =
  require("@/components/notifications/contracts") as typeof import("@/components/notifications/contracts");

const saved = {
  id: "notice-a",
  version: "1",
  status: "draft",
  draft: { title: "维护通知", body: "今晚维护" },
};
beforeEach(() => {
  mockedFunction(api.savePlatformNotification).mockResolvedValue(saved);
  mockedFunction(api.createPlatformNotification).mockResolvedValue(saved);
  mockedFunction(api.publishPlatformNotification).mockResolvedValue({
    ...saved,
    version: "2",
    status: "active",
  });
});

it("定时编辑使用北京时间，长期有效和手动关闭独立提交", async () => {
  const announcement = requireAnnouncement({
    ...saved,
    draft: {
      title: "维护通知",
      body: "今晚维护",
      placement: "modal",
      audience: "authenticated",
      starts_at: "2099-11-17T01:00:00Z",
      ends_at: "0001-01-01T00:00:00Z",
      endless: true,
      manual_close: true,
      frequency: "daily",
      duration_seconds: 5,
      inbox: true,
    },
  });
  render(<AnnouncementEditor announcement={announcement} />);
  expect(
    (screen.getByLabelText("开始时间 · 北京时间") as HTMLInputElement).value,
  ).toBe("2099-11-17T09:00");
  expect(screen.queryByLabelText("截止时间 · 北京时间")).toBeNull();
  expect(screen.queryByLabelText("停留时长（秒）")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(api.savePlatformNotification).toHaveBeenCalled());
  expect(api.savePlatformNotification).toHaveBeenCalledWith(
    { id: "notice-a" },
    expect.objectContaining({
      content: expect.objectContaining({
        starts_at: "2099-11-17T01:00:00Z",
        ends_at: undefined,
        endless: true,
        manual_close: true,
        frequency: "daily",
      }),
    }),
  );
});
afterEach(() => {
  cleanup();
  restoreGlobals();
  resetTestMocks();
});

it("新通知先保存再发布，默认5秒并跳转真实详情", async () => {
  render(<AnnouncementEditor />);
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "维护通知" },
  });
  fireEvent.change(screen.getByLabelText("正文"), {
    target: { value: "今晚维护" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await waitFor(() =>
    expect(api.publishPlatformNotification).toHaveBeenCalled(),
  );
  expect(api.createPlatformNotification).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({
        title: "维护通知",
        body: "今晚维护",
        duration_seconds: 5,
      }),
    }),
  );
  expect(api.publishPlatformNotification).toHaveBeenCalledWith(
    { id: "notice-a" },
    expect.objectContaining({ expected_version: "1" }),
  );
  expect(router.push).toHaveBeenCalledWith("/admin/notifications/notice-a");
});

it("发布失败后重试复用保存和发布命令，不创建第二条公告", async () => {
  mockedFunction(api.publishPlatformNotification)
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ ...saved, version: "2", status: "active" });
  render(<AnnouncementEditor />);
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "维护通知" },
  });
  fireEvent.change(screen.getByLabelText("正文"), {
    target: { value: "今晚维护" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await waitFor(() => expect(router.push).toHaveBeenCalled());
  expect(api.createPlatformNotification).toHaveBeenCalledTimes(1);
  expect(mockedFunction(api.publishPlatformNotification).mock.calls[0]).toEqual(
    mockedFunction(api.publishPlatformNotification).mock.calls[1],
  );
});

it("保存结果未知时保留原内容和命令，先恢复原保存再发布", async () => {
  mockedFunction(api.createPlatformNotification)
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(saved);
  render(<AnnouncementEditor />);
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "维护通知" },
  });
  fireEvent.change(screen.getByLabelText("正文"), {
    target: { value: "今晚维护" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发布" }));
  await screen.findByRole("alert");
  expect(
    (screen.getByLabelText("标题") as HTMLInputElement).matches(":disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重试原操作" }));
  await waitFor(() => expect(router.push).toHaveBeenCalled());
  expect(mockedFunction(api.createPlatformNotification).mock.calls[0]).toEqual(
    mockedFunction(api.createPlatformNotification).mock.calls[1],
  );
});

it.each(["保存草稿", "发布"])(
  "在通知列表中%s保留搜索、页码和焦点",
  async (command) => {
    mockedFunction(api.listPlatformNotifications).mockImplementation(
      async (query) => ({
        items: [saved],
        next_cursor: query.cursor ? undefined : "page-2",
      }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AnnouncementList />
      </SWRConfig>,
    );
    const search = screen.getByRole("searchbox", { name: "搜索通知" });
    fireEvent.change(search, { target: { value: "维护" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索通知标题" }));
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    await waitFor(() =>
      expect(api.listPlatformNotifications).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: "page-2", search: "维护" }),
      ),
    );
    const edit = await screen.findByRole("button", { name: "编辑 维护通知" });
    fireEvent.click(edit);
    const dialog = await screen.findByRole("dialog", { name: "编辑通知" });
    fireEvent.change(within(dialog).getByLabelText("正文"), {
      target: { value: "维护时间已更新" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: command }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编辑通知" })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(edit));
    expect(api.savePlatformNotification).toHaveBeenCalledWith(
      { id: saved.id },
      expect.objectContaining({
        expected_version: saved.version,
        content: expect.objectContaining({ body: "维护时间已更新" }),
      }),
    );
    expect(api.publishPlatformNotification).toHaveBeenCalledTimes(
      command === "发布" ? 1 : 0,
    );
    expect(
      mockedFunction(api.listPlatformNotifications).mock.calls.at(-1)?.[0],
    ).toEqual(expect.objectContaining({ cursor: "page-2", search: "维护" }));
    expect((search as HTMLInputElement).value).toBe("维护");
    expect(router.push).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "查看 维护通知" }).getAttribute("href"),
    ).toBe("/admin/notifications/notice-a");
  },
);

it("通知移出筛选结果后将焦点还给搜索框", async () => {
  mockedFunction(api.listPlatformNotifications)
    .mockResolvedValueOnce({ items: [saved] })
    .mockResolvedValue({ items: [] });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AnnouncementList />
    </SWRConfig>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "编辑 维护通知" }));
  const dialog = await screen.findByRole("dialog", { name: "编辑通知" });
  fireEvent.click(within(dialog).getByRole("button", { name: "发布" }));
  await screen.findByText("没有符合条件的通知");
  const search = screen.getByRole("searchbox", { name: "搜索通知" });
  await waitFor(() => expect(document.activeElement).toBe(search));
});

it("通知筛选就地应用日期范围，关闭浮层后不遮挡列表", async () => {
  mockedFunction(api.listPlatformNotifications).mockResolvedValue({
    items: [saved],
  });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AnnouncementList />
    </SWRConfig>,
  );
  await screen.findByRole("button", { name: "编辑 维护通知" });
  expect(screen.getByRole("combobox", { name: "状态" })).toBeTruthy();
  const trigger = screen.getByRole("button", { name: "筛选" });
  fireEvent.click(trigger);
  const filters = screen.getByRole("dialog", { name: "筛选" });
  expect(filters.getAttribute("data-slot")).toBe("popover-content");
  fireEvent.change(within(filters).getByLabelText("生效开始日期"), {
    target: { value: "2026-12-21" },
  });
  fireEvent.change(within(filters).getByLabelText("生效结束日期"), {
    target: { value: "2026-12-27" },
  });
  fireEvent.click(within(filters).getByRole("button", { name: "应用筛选" }));
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("已应用 2 项条件")).toBeTruthy();
  await waitFor(() =>
    expect(api.listPlatformNotifications).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "2026-12-20T16:00:00.000Z",
        to: "2026-12-27T16:00:00.000Z",
        cursor: undefined,
      }),
    ),
  );
});

it("手机通知列表在筛选中选择状态，应用后能独立重置", async () => {
  stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: mockFn(),
    removeEventListener: mockFn(),
  }));
  mockedFunction(api.listPlatformNotifications).mockResolvedValue({
    items: [saved],
  });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AnnouncementList />
    </SWRConfig>,
  );
  await screen.findByRole("button", { name: "编辑 维护通知" });
  expect(screen.queryByRole("combobox", { name: "状态" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "筛选" }));
  const panel = within(screen.getByRole("dialog", { name: "筛选" }));
  fireEvent.keyDown(panel.getByRole("combobox", { name: "状态" }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("option", { name: "草稿" }));
  expect(api.listPlatformNotifications).not.toHaveBeenCalledWith(
    expect.objectContaining({ status: "draft" }),
  );
  fireEvent.click(panel.getByRole("button", { name: "应用筛选" }));
  await waitFor(() =>
    expect(api.listPlatformNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ status: "draft", cursor: undefined }),
    ),
  );
  expect(screen.getByText("已应用 1 项条件")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  expect(screen.queryByText("已应用 1 项条件")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();
});
