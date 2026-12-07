import { expect, it, afterEach, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { mockFn, mockedFunction, resetTestMocks } from "../../../test-mocks";

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ push: mockFn() }),
  useSearchParams: () => new URLSearchParams(),
}));

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

jest.doMock("@/components/insights/report-charts", () => ({
  ReportBars: ({ rows }: { rows: { label: string }[] }) => (
    <div role="img" aria-label={rows.map((r) => r.label).join("、")} />
  ),
  TrendChart: () => <div role="img" aria-label="趋势图" />,
  OutputTrendChart: () => <div role="img" aria-label="有效产出折线图" />,
}));

jest.doMock("@/components/ai-service/credit-flow", () => ({
  CreditFlow: () => <div data-testid="credit-flow-stub">积分流转面板</div>,
}));
jest.doMock("@/components/ai-service/credit-flow-chart", () => ({
  CreditOrderChart: () => <div role="img" aria-label="赠送单状态图" />,
}));

const { Adoption, Catalog, Finance, Funnel, Growth } =
  require("@/app/admin/analytics/report-tables") as typeof import("@/app/admin/analytics/report-tables");
const { CreditsAnalyticsPanel, buildPlatformCreditCalendar } =
  require("@/app/admin/analytics/credits-panel") as typeof import("@/app/admin/analytics/credits-panel");
const { ApiCallsAnalyticsPanel } =
  require("@/app/admin/analytics/api-calls-panel") as typeof import("@/app/admin/analytics/api-calls-panel");
const { TasksAnalyticsPanel } =
  require("@/app/admin/analytics/tasks-panel") as typeof import("@/app/admin/analytics/tasks-panel");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  cleanup();
  resetTestMocks();
});

const href = (changes: Record<string, string | number | undefined>) =>
  "/admin/analytics?" +
  new URLSearchParams(
    Object.entries(changes)
      .filter((entry) => entry[1] != null)
      .map(([key, value]) => [key, String(value)]),
  ).toString();

it("按用户显示已成熟、回访和待成熟样本，链接保留同期群", () => {
  render(
    <Growth
      r={{
        cohorts: [{ week: "2026-05-04", mature: 10, returned: 2, immature: 3 }],
      }}
      href={href}
    />,
  );
  const row = screen.getByText("2026-05-04").closest("tr")!;
  expect(within(row).getByText("20.0%")).toBeTruthy();
  expect(
    within(row).getByRole("link", { name: "2" }).getAttribute("href"),
  ).toContain("metric=d7-returned");
  expect(
    within(row).getByRole("link", { name: "3" }).getAttribute("href"),
  ).toContain("group=2026-05-04");
});
it("区分观察中的产物、真实流失和可核查的手工路径", () => {
  render(
    <>
      <Funnel
        href={href}
        r={{
          criteria: { unit: "project", window: 7 },
          funnel: [
            {
              name: "获得可用产物",
              entered: 6,
              completed: 3,
              lost: 1,
              pending: 2,
              manual: 2,
            },
          ],
        }}
      />
      <Adoption
        href={href}
        r={{ adoption: { eligible: 3, adopted: 1, observing: 2 } }}
      />
    </>,
  );
  expect(screen.getByText("33.3%")).toBeTruthy();
  expect(
    screen
      .getAllByRole("link", { name: "1" })
      .map((link) => link.getAttribute("href"))
      .join(" "),
  ).toContain("metric=adoption-used");
});
it("采购按原币分列，缺少授权时不渲染财务数据", () => {
  const report = {
    authority: { finance: true },
    costs: [
      {
        currency: "USD",
        micros: "9007199254740993",
        verified: 2,
        pending: 1,
        outputs: 3,
      },
    ],
  };
  const view = render(<Finance href={href} r={report} />);
  expect(screen.getByText("9,007,199,254.740993")).toBeTruthy();
  expect(screen.getByText("待核对", { selector: "td" })).toBeTruthy();
  view.rerender(
    <Finance href={href} r={{ ...report, authority: { finance: false } }} />,
  );
  expect(screen.queryByText("USD")).toBeNull();
});

it("任务执行默认展示有效产出，Skill 使用单表查询，撤销财务权限后返回产出", async () => {
  const report: API.DataCenterReport = {
    authority: { finance: true },
    execution: {
      outputs: [{ key: "image", current: 7, previous: 0 }],
      output_trend: [
        { day: "2026-12-01", image: 7, video: 0, text: 0, audio: 0 },
      ],
      skill_calls: [{ key: "storyboard", current: 3, previous: 1 }],
      skill_total: { current: 3, previous: 1 },
    },
    outcomes: { success: { current: 8, previous: 2 } },
    models: [{ key: "model-a", label: "示例模型" }],
    costs: [{ currency: "USD", micros: "3000000", verified: 1, outputs: 2 }],
  };
  const toolbar = (
    <div role="group" aria-label="数据中心工具栏">
      <button>数据筛选</button>
    </div>
  );
  const view = render(
    <TasksAnalyticsPanel report={report} href={href} toolbar={toolbar} />,
  );
  const tabs = screen.getByRole("tablist", { name: "任务执行分析" });
  expect(tabs.getAttribute("data-variant")).toBe("pill");
  const row = tabs.closest(".product-page-bar");
  expect(row).toBeTruthy();
  expect(
    screen
      .getByRole("group", { name: "数据中心工具栏" })
      .closest(".product-page-bar"),
  ).toBe(row);
  const select = (name: string) => {
    fireEvent.mouseDown(within(tabs).getByRole("tab", { name }), { button: 0 });
    expect(
      within(tabs).getByRole("tab", { name, selected: true }),
    ).toBeTruthy();
  };

  expect(
    within(tabs).getByRole("tab", { name: "创作产出", selected: true }),
  ).toBeTruthy();
  expect(
    await screen.findByRole("img", { name: "有效产出折线图" }),
  ).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "视频" })).toBeTruthy();
  expect(screen.getAllByRole("table")).toHaveLength(1);
  select("Skill 调用");
  expect(screen.getByRole("cell", { name: "storyboard" })).toBeTruthy();
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(await screen.findByRole("img", { name: "趋势图" })).toBeTruthy();
  select("任务状态");
  expect(
    screen.getByRole("columnheader", { name: "受理批次的状态" }),
  ).toBeTruthy();
  select("模型表现");
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(
    screen.getByRole("link", { name: "示例模型" }).getAttribute("href"),
  ).toContain("group=model-a");
  select("采购成本");
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.getByRole("cell", { name: "USD" })).toBeTruthy();

  view.rerender(
    <TasksAnalyticsPanel
      report={{ ...report, authority: { finance: false } }}
      href={href}
    />,
  );
  expect(within(tabs).queryByRole("tab", { name: "采购成本" })).toBeNull();
  expect(screen.queryByRole("cell", { name: "USD" })).toBeNull();
  expect(
    within(tabs).getByRole("tab", { name: "创作产出", selected: true }),
  ).toBeTruthy();
});

it("积分分析工具正确计算全年充值与消耗日历网格", () => {
  const calendar = buildPlatformCreditCalendar({
    finance: true,
    as_of: "2026-03-05T12:00:00Z",
    today: "2026-03-05",
    year: 2026,
    first_year: 2025,
    total_spent: "150",
    total_granted: "200",
    total_purchased: "9007199254740993.12345",
    peak_day: "2026-03-02",
    peak_day_spent: "100",
    active_days: 2,
    total_events: 5,
    days: [
      {
        day: "2026-03-01",
        spent: "50",
        frozen: "0",
        released: "0",
        granted: "200",
        purchased: "9007199254740993.12345",
        events: 2,
      },
      {
        day: "2026-03-02",
        spent: "100",
        frozen: "0",
        released: "0",
        granted: "0",
        purchased: "0",
        events: 3,
      },
    ],
    hourly_matrix: [],
  });
  expect(calendar.days.length).toBe(64);
  expect(calendar.peak).toBe(BigInt(100));
  expect(calendar.days[59]?.purchasedUnits).toBe(
    BigInt("900719925474099312345"),
  );
});

it("积分分析集中展示充值与消耗日历、流转分析和赠送单图表", async () => {
  mockedFunction(request).mockImplementation(async (url) => {
    if (url === "/api/ai/admin/credits/orders")
      return { items: [], states: [{ state: "issued", count: 3 }], total: 3 };
    if (url === "/api/ai/admin/credits/heatmap") {
      return {
        finance: false,
        as_of: "2026-12-04T07:00:00Z",
        today: "2026-12-04",
        year: 2026,
        first_year: 2026,
        total_spent: "240",
        total_granted: "500",
        total_purchased: "1200",
        peak_day: "2026-12-03",
        peak_day_spent: "180",
        active_days: 2,
        total_events: 6,
        days: [
          {
            day: "2026-12-03",
            spent: "180",
            frozen: "20",
            released: "10",
            granted: "500",
            purchased: "1200",
            events: 4,
          },
        ],
        hourly_matrix: [],
      };
    }
    throw new Error(`Unexpected url ${url}`);
  });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <CreditsAnalyticsPanel actorID="actor-1" />
    </SWRConfig>,
  );
  await screen.findByText("全平台积分充值与消耗");
  expect(screen.queryByText("时段分布")).toBeNull();
  expect(screen.getByText("1,200")).toBeTruthy();
  expect(screen.getByText("500")).toBeTruthy();
  expect(
    screen.getByRole("group", { name: "全平台每日积分充值与消耗分布" }),
  ).toBeTruthy();
  expect(screen.getByTestId("credit-flow-stub")).toBeTruthy();
  expect(await screen.findByRole("img", { name: "赠送单状态图" })).toBeTruthy();

  const { fireEvent } = await import("@testing-library/react");
  expect(screen.getByRole("tab", { name: "消耗" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "充值" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "每周" }));
  expect(
    screen.getByRole("group", { name: "全平台每日积分充值与消耗分布" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "累计总量" }));
  expect(
    screen.getByRole("group", { name: "全平台每日积分充值与消耗分布" }),
  ).toBeTruthy();
  const rechargeTab = screen.getByRole("tab", { name: "充值" });
  fireEvent.mouseDown(rechargeTab);
  fireEvent.click(rechargeTab);
  expect(
    screen.getByRole("group", { name: "全平台每日积分充值与消耗分布" }),
  ).toBeTruthy();
});

it("业务对象目录分列展示业务域与对象，支持详细链接和默认20条分页", async () => {
  const { fireEvent } = await import("@testing-library/react");
  const catalog = Array.from({ length: 25 }, (_, i) => ({
    kind: `obj_${i + 1}`,
    domain: i % 2 === 0 ? "创作与执行" : "通知与治理",
    name: `对象名称 ${i + 1}`,
    source: `table_${i + 1}`,
    owner: i % 2 === 0 ? "AI 网关" : "治理",
    count: i === 24 ? 0 : i + 1,
    rule: "规则说明",
    key_field: "id",
    time_field: "created_at",
    history_from: "2026-01-01",
    available: i !== 23,
    finance: false,
  }));
  render(<Catalog r={{ authority: { details: true }, catalog }} href={href} />);
  expect(screen.getByRole("columnheader", { name: "业务域" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "对象" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "详细" })).toBeTruthy();
  expect(screen.getAllByText("创作与执行").length).toBeGreaterThan(0);
  expect(screen.getByText("对象名称 20")).toBeTruthy();
  expect(screen.queryByText("对象名称 21")).toBeNull();
  expect(screen.getAllByRole("link", { name: "详细" })).toHaveLength(20);
  expect(screen.getByText("第 1 / 2 页")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getByText("对象名称 21")).toBeTruthy();
  expect(screen.queryByText("对象名称 20")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "指标口径" }), {
    button: 0,
  });
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.getByRole("columnheader", { name: "统计口径" })).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "业务对象" }), {
    button: 0,
  });
  expect(screen.getByText("对象名称 21")).toBeTruthy();

  const pageSizeSelect = screen.getByRole("combobox", {
    name: "业务对象目录每页数量",
  });
  fireEvent.click(pageSizeSelect);
  fireEvent.click(screen.getByRole("option", { name: "50 条" }));
  expect(screen.getByText("对象名称 1")).toBeTruthy();
  expect(screen.getByText("对象名称 25")).toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "按责任方筛选" }));
  fireEvent.click(screen.getByRole("option", { name: "治理" }));
  expect(screen.queryByText("对象名称 1")).toBeNull();
  expect(screen.getByText("对象名称 2")).toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "按接入与记录筛选" }));
  fireEvent.click(screen.getByRole("option", { name: "未接入" }));
  expect(screen.getByText("对象名称 24")).toBeTruthy();
  expect(screen.queryByText("对象名称 2")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  expect(screen.getByText("对象名称 1")).toBeTruthy();
  expect(screen.getByText("对象名称 25")).toBeTruthy();
});

it("接口调用分析面板展示指标、排行榜并优雅处理无权限状态", async () => {
  mockedFunction(request).mockResolvedValueOnce({
    role: "platform",
    environment: "local",
    from: "2026-12-03T15:00:00Z",
    to: "2026-12-04T15:00:00Z",
    retained_from: "2026-11-27T15:00:00Z",
    interval_seconds: 3600,
    summary: {
      total_calls: 120,
      ok_calls: 114,
      error_calls: 4,
      timeout_calls: 2,
      warn_calls: 0,
      active_services: 3,
      avg_duration_ms: 48.2,
      p95_duration_ms: 190.4,
    },
    timeline: [
      {
        start: "2026-12-04T14:00:00Z",
        total: 120,
        ok: 114,
        error: 4,
        timeout: 2,
        avg_duration_ms: 48.2,
        p95_duration_ms: 190.4,
      },
    ],
    services: [
      {
        service: "backend",
        calls: 90,
        ok_calls: 88,
        error_calls: 2,
        timeout_calls: 0,
        avg_duration_ms: 35,
        p95_duration_ms: 110,
      },
    ],
    endpoints: [
      {
        service: "backend",
        operation: "http.request",
        location: "GET /api/projects",
        calls: 65,
        ok_calls: 65,
        error_calls: 0,
        timeout_calls: 0,
        avg_duration_ms: 28,
        p95_duration_ms: 72,
        last_seen_at: "2026-12-04T14:50:00Z",
      },
    ],
    status_codes: [{ bucket: "2xx", outcome: "ok", calls: 88 }],
  });
  mockedFunction(request).mockResolvedValueOnce({
    cursor: "history-page-2",
    sources: [{ service: "backend", status: "disabled" }],
    events: [
      {
        seq: 1,
        occurred_at: "2026-12-04T14:50:00Z",
        service: "backend",
        operation: "http.request",
        location: "POST /api/tasks",
        outcome: "ok",
        status_code: 201,
        duration_ms: 28,
        request_id: "request-1",
      },
    ],
  });
  mockedFunction(request).mockResolvedValueOnce({
    sources: [],
    events: [
      {
        seq: 2,
        occurred_at: "2026-12-04T14:45:00Z",
        service: "backend",
        operation: "http.request",
        location: "GET /api/session",
        outcome: "ok",
        status_code: 200,
        duration_ms: 10,
        request_id: "request-2",
      },
    ],
  });
  const view = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ApiCallsAnalyticsPanel actorID="actor-1" />
    </SWRConfig>,
  );
  await screen.findByText("调用量与异常时间趋势");
  expect(screen.getByText("120")).toBeTruthy();
  expect(screen.getByText("95.0%")).toBeTruthy();
  const ranking = screen.getByRole("table", { name: "接口调用排行" });
  expect(within(ranking).getByText("GET /api/projects")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "响应耗时趋势" })).toBeTruthy();
  expect(screen.queryByRole("table", { name: "请求流水" })).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);

  const tabs = screen.getByRole("tablist", { name: "接口调用数据" });
  const switchTable = (name: string) =>
    fireEvent.mouseDown(within(tabs).getByRole("tab", { name }), { button: 0 });
  switchTable("请求流水");
  const history = await screen.findByRole("table", { name: "请求流水" });
  expect(screen.queryByRole("table", { name: "接口调用排行" })).toBeNull();
  expect(within(history).getByText("POST /api/tasks")).toBeTruthy();
  expect(within(history).getByText("request-1")).toBeTruthy();
  expect(screen.getByText(/当前环境未开启持久化日志采集/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("request-2");
  switchTable("接口排行");
  switchTable("请求流水");
  expect(await screen.findByText("request-2")).toBeTruthy();
  expect(screen.getByText("第 2 页")).toBeTruthy();

  mockedFunction(request).mockRejectedValueOnce(
    new RequestError("forbidden", 403),
  );
  view.rerender(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ApiCallsAnalyticsPanel actorID="actor-2" />
    </SWRConfig>,
  );
  await waitFor(() =>
    expect(screen.getByText("缺少接口与服务监控授权")).toBeTruthy(),
  );
});
