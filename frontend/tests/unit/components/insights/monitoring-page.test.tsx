import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  mockFn,
  resetTestMocks,
  restoreGlobals,
  stubGlobal,
} from "../../../test-mocks";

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
  restoreGlobals();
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

async function choose(label: string, name: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: label }), {
    key: "ArrowDown",
  });
  fireEvent.click(await screen.findByRole("menuitemradio", { name }));
  await waitFor(() =>
    expect(screen.queryByRole("menuitemradio", { name })).toBeNull(),
  );
}

function latestQuery() {
  return new URL(String(push.mock.calls.at(-1)?.[0]), "http://localhost")
    .searchParams;
}

it("监测用统一的搜索、时间与维度入口，排序跟随列表列名，切换维度清除旧关键词与分页", async () => {
  params = new URLSearchParams(
    "view=models&dc_page=3&dc_search=old&dc_sort=spent",
  );
  readMonitoring.mockResolvedValueOnce({
    finance: true,
    rows: [{ key: "one", name: "测试模型", calls: 1 }],
  });
  render(<DataCenter />);
  const table = await screen.findByRole("table");
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(
    within(table)
      .getByRole("columnheader", { name: "消耗积分" })
      .getAttribute("aria-sort"),
  ).toBe("descending");
  fireEvent.click(within(table).getByRole("button", { name: "模型调用降序" }));
  expect(latestQuery().get("dc_sort")).toBe("calls");
  expect(latestQuery().has("dc_page")).toBe(false);
  await choose("统计范围", "近 30 天");
  expect(latestQuery().get("dc_days")).toBe("30");
  fireEvent.click(screen.getByRole("button", { name: "搜索模型" }));
  const search = screen.getByRole("searchbox");
  expect(search).toHaveProperty("value", "old");
  fireEvent.change(search, { target: { value: "  模型 A  " } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(latestQuery().get("dc_search")).toBe("模型 A");
  await choose("分析维度", "用户");
  expect(latestQuery().get("dc_group")).toBe("actor");
  for (const key of ["dc_search", "dc_sort", "dc_page"])
    expect(latestQuery().has(key)).toBe(false);
});

it("专题只展示日期、对照和各字段入口，每次应用只更新对应条件并保留快照", async () => {
  params = new URLSearchParams("panel=business&page=2");
  readDataCenter.mockResolvedValueOnce({
    generation: 7,
    criteria: {
      from: "2026-12-21",
      to: "2026-12-27",
      compare: "previous",
      model: "model-a",
    },
  });
  render(<DataCenter />);
  const filters = within(
    await screen.findByRole("group", { name: "数据筛选" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "数据筛选" })).toBeNull();
  expect(filters.queryByRole("button", { name: "更多筛选" })).toBeNull();
  expect(filters.queryByRole("textbox")).toBeNull();
  fireEvent.click(filters.getByRole("button", { name: "统计日期" }));
  expect(screen.getByLabelText("起始日期")).toHaveProperty(
    "value",
    "2026-12-21",
  );
  fireEvent.change(screen.getByLabelText("截止日期"), {
    target: { value: "2026-12-26" },
  });
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  expect(Object.fromEntries(latestQuery())).toMatchObject({
    panel: "business",
    from: "2026-12-21",
    to: "2026-12-26",
    compare: "previous",
    generation: "7",
    model: "model-a",
  });
  expect(latestQuery().has("page")).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      filters.getByRole("button", { name: "统计日期" }),
    ),
  );
  await choose("对照区间", "相同星期");
  await waitFor(() =>
    expect(push.mock.calls.map(([url]) => String(url))).toEqual([
      expect.any(String),
      expect.stringContaining("compare=weekday"),
    ]),
  );
  fireEvent.click(filters.getByRole("button", { name: "来源入口" }));
  fireEvent.change(screen.getByRole("textbox", { name: "来源入口" }), {
    target: { value: "canvas" },
  });
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  expect(latestQuery().get("origin")).toBe("canvas");
  expect(push).toHaveBeenCalledTimes(3);
  fireEvent.click(filters.getByRole("button", { name: "重置筛选" }));
  expect(latestQuery().has("model")).toBe(false);
  expect(latestQuery().get("generation")).toBe("7");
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
  await screen.findByRole("group", { name: "数据筛选" });
  await choose("任务类型", "生视频");
  fireEvent.click(screen.getByRole("button", { name: "执行人、项目或画布" }));
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "  项目A  " } });
  fireEvent.keyDown(search, { key: "Enter" });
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
  const shortcuts = screen.getByRole("group", { name: "数据筛选快捷操作" });
  fireEvent.click(within(shortcuts).getByRole("button", { name: "重置筛选" }));
  await waitFor(() =>
    expect(readPlatformTaskUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: undefined,
        search: undefined,
        page: 0,
        generation: 7,
      }),
      expect.anything(),
    ),
  );
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "执行人、项目或画布" }),
  );
  expect(push).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("对照区间")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "任务趋势" }), {
    button: 0,
  });
  expect(
    within(screen.getByRole("group", { name: "趋势设置" })).getByLabelText(
      "趋势粒度",
    ),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "数据筛选" })).queryByLabelText(
      "趋势粒度",
    ),
  ).toBeNull();
  expect(screen.getByLabelText("趋势指标")).toBeTruthy();
  expect(screen.queryByLabelText("拆解维度")).toBeNull();
  expect(screen.queryByLabelText("拆解排序")).toBeNull();
  expect(screen.queryByLabelText("任务类型")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "变化拆解" }), {
    button: 0,
  });
  expect(screen.getByLabelText("拆解维度")).toBeTruthy();
  expect(screen.getByLabelText("拆解排序")).toBeTruthy();
  expect(screen.getByLabelText("拆解指标")).toBeTruthy();
  expect(screen.queryByLabelText("趋势粒度")).toBeNull();
  expect(screen.queryByLabelText("漏斗计数单位")).toBeNull();
  expect(screen.queryByLabelText("观察窗（天）")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "创作到交付" }), {
    button: 0,
  });
  expect(screen.getByLabelText("漏斗计数单位")).toBeTruthy();
  expect(screen.getByLabelText("观察窗（天）")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "产物采用" }), {
    button: 0,
  });
  expect(screen.queryByLabelText("漏斗计数单位")).toBeNull();
  expect(screen.getByLabelText("观察窗（天）")).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "创作产出" }), {
    button: 0,
  });
  expect(screen.queryByLabelText("趋势粒度")).toBeNull();
  expect(screen.queryByLabelText("拆解维度")).toBeNull();
});

it("窄屏监测保留排序指标和详情中的接口下钻链接", async () => {
  stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: mockFn(),
    removeEventListener: mockFn(),
  }));
  readMonitoring.mockResolvedValueOnce({
    from: "2026-01-01",
    to: "2026-01-07",
    first_sample: "2026-01-01T00:00:00Z",
    total: { visitors: 1 },
    rows: [
      {
        key: "actor",
        name: "李明",
        last: "2026-01-07T13:00:00Z",
        requests: 3,
        views: 1,
      },
    ],
  });
  render(<DataCenter />);
  const table = within(await screen.findByRole("table"));
  expect(table.getAllByRole("columnheader")).toHaveLength(3);
  const name = "查看 李明 的指标";
  fireEvent.click(table.getByRole("button", { name }));
  const details = within(await screen.findByRole("dialog", { name }));
  expect(
    details.getByRole("link", { name: "李明 · 接口 · 3" }).getAttribute("href"),
  ).toContain("dc_actor=actor");
});
