import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { mockFn, resetTestMocks } from "../../../test-mocks";

let params = new URLSearchParams();
const session = () => ({
  actor: { id: "admin", revision: "1", platform_role: "platform_admin" },
  session_id: "session",
});
const readMonitoring = mockFn();
const readDataCenter = mockFn();
const readPlatformTaskUsage = mockFn();
const push = mockFn();
jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => params,
}));
jest.doMock("@/components/auth/session", () => ({
  useSession: session,
  useOptionalSession: session,
}));
jest.doMock("@/components/layout/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => children,
}));
jest.doMock("@/api/dataCenter", () => ({
  readMonitoring,
  readDataCenter,
  readPlatformTaskUsage,
}));
const { DataCenter } =
  require("@/app/admin/analytics/data-center") as typeof import("@/app/admin/analytics/data-center");

afterEach(() => {
  cleanup();
  params = new URLSearchParams();
  resetTestMocks();
});

it("默认进入用户页，主导航与专题分开，切换到年历即移除上个页面的数据", async () => {
  readMonitoring
    .mockResolvedValueOnce({
      from: "2026-01-01",
      to: "2026-01-07",
      first_sample: "2026-01-01T00:00:00Z",
      total: { visitors: 1 },
      rows: [{ key: "actor", name: "李明", requests: 3, views: 1 }],
    })
    .mockResolvedValueOnce({
      from: "2026-01-01",
      to: "2026-01-07",
      as_of: "2026-01-07T13:00:00Z",
      cells: [{ day: "2026-01-04", spent: "107" }],
      finance: true,
    });
  const page = render(<DataCenter />);
  const nav = within(screen.getByRole("navigation", { name: "数据中心视图" }));
  expect(nav.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "用户",
    "积分",
    "模型",
    "页面",
    "接口",
    "性能",
    "专题",
  ]);
  expect(nav.getByRole("link", { name: "专题" }).getAttribute("href")).toBe(
    "/admin/analytics?panel=business",
  );
  const table = await screen.findByRole("table");
  const link = within(table).getByRole("link", { name: "李明 · 接口 · 3" });
  expect(link.getAttribute("href")).toContain("dc_actor=actor");
  expect(table.querySelector('[class*="underline"]')).toBeNull();
  expect(
    screen.getByRole("heading", { level: 1 }).classList.contains("sr-only"),
  ).toBe(true);
  params = new URLSearchParams("view=credits");
  page.rerender(<DataCenter />);
  expect(screen.queryByRole("table")).toBeNull();
  const calendar = await screen.findByRole("group", { name: "每日积分消耗" });
  expect(
    within(calendar).getByRole("button", { name: /1月4日 · 107 积分/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("heading", { level: 1 }).classList.contains("sr-only"),
  ).toBe(true);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("radiogroup", { name: "统计范围" })).toBeNull();
  expect(page.container.querySelector('[data-slot="chart"]')).toBeNull();
  expect(readMonitoring.mock.calls.at(-1)?.[0]).toMatchObject({
    domain: "credits",
    group: "calendar",
  });
});

it("专题直接展示日期与对照区间，收起更多条件后仍能提交筛选", async () => {
  params = new URLSearchParams("panel=business&page=2");
  readDataCenter.mockResolvedValueOnce({
    generation: "snapshot",
    criteria: { from: "2026-12-21", to: "2026-12-27", compare: "previous" },
  });
  render(<DataCenter />);
  const form = await screen.findByRole("form", { name: "数据筛选" });
  const filters = within(form);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "数据筛选" })).toBeNull();
  expect(filters.getByLabelText("起始日期")).toHaveProperty(
    "value",
    "2026-12-21",
  );
  fireEvent.change(filters.getByLabelText("截止日期"), {
    target: { value: "2026-12-26" },
  });
  fireEvent.change(filters.getByLabelText("对照区间"), {
    target: { value: "weekday" },
  });
  const more = filters.getByRole("button", { name: "更多筛选" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(more);
  fireEvent.change(filters.getByLabelText("来源入口"), {
    target: { value: "canvas" },
  });
  fireEvent.click(more);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(filters.getByRole("button", { name: "筛选" }));
  expect(push).toHaveBeenCalledTimes(1);
  const url = new URL(String(push.mock.calls[0][0]), "http://localhost");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    panel: "business",
    from: "2026-12-21",
    to: "2026-12-26",
    compare: "weekday",
    origin: "canvas",
  });
  expect(url.searchParams.has("page")).toBe(false);
});

it("任务页的筛选跟随当前页签，任务关键字和类型只发给用量接口", async () => {
  params = new URLSearchParams("panel=business&view=tasks");
  const criteria = { from: "2026-12-21", to: "2026-12-27" };
  readDataCenter.mockResolvedValueOnce({
    generation: 7,
    criteria,
    authority: { details: true },
  });
  readPlatformTaskUsage.mockResolvedValue({ ...criteria, total: 0, rows: [] });
  render(<DataCenter />);
  const form = within(await screen.findByRole("form", { name: "数据筛选" }));
  fireEvent.change(form.getByLabelText("任务类型"), {
    target: { value: "video" },
  });
  fireEvent.change(form.getByLabelText("执行人、项目或画布"), {
    target: { value: "  项目A  " },
  });
  fireEvent.click(form.getByRole("button", { name: "筛选" }));
  await waitFor(() =>
    expect(readPlatformTaskUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        ...criteria,
        kind: "video",
        search: "项目A",
        page: 0,
        generation: 7,
      }),
      expect.anything(),
    ),
  );
  const url = new URL(String(push.mock.calls[0][0]), "http://localhost");
  expect(url.searchParams.has("search")).toBe(false);
  expect(url.searchParams.has("kind")).toBe(false);
  expect(form.queryByLabelText("对照区间")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "任务趋势" }), {
    button: 0,
  });
  expect(form.getByLabelText("趋势粒度")).toBeTruthy();
  expect(form.getByLabelText("趋势指标")).toBeTruthy();
  expect(form.queryByLabelText("拆解维度")).toBeNull();
  expect(form.queryByLabelText("拆解排序")).toBeNull();
  expect(form.queryByLabelText("任务类型")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "变化拆解" }), {
    button: 0,
  });
  expect(form.getByLabelText("拆解维度")).toBeTruthy();
  expect(form.getByLabelText("拆解排序")).toBeTruthy();
  expect(form.getByLabelText("拆解指标")).toBeTruthy();
  expect(form.queryByLabelText("趋势粒度")).toBeNull();
  expect(form.queryByLabelText("漏斗计数单位")).toBeNull();
  expect(form.queryByLabelText("观察窗（天）")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "创作到交付" }), {
    button: 0,
  });
  expect(form.getByLabelText("漏斗计数单位")).toBeTruthy();
  expect(form.getByLabelText("观察窗（天）")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "产物采用" }), {
    button: 0,
  });
  expect(form.queryByLabelText("漏斗计数单位")).toBeNull();
  expect(form.getByLabelText("观察窗（天）")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "创作产出" }), {
    button: 0,
  });
  expect(form.queryByLabelText("趋势粒度")).toBeNull();
  expect(form.queryByLabelText("拆解维度")).toBeNull();
});
