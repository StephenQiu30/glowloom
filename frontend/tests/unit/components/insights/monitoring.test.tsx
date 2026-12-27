import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { logHref } from "@/app/admin/analytics/log-href";
import { activityScreen } from "@/lib/activity-screen";
import {
  sections,
  carry,
  compactMetric,
  readFilters,
  urlFor,
  valueText,
} from "@/app/admin/analytics/monitoring-config";
import { ConsumptionHeatmap } from "@/app/admin/analytics/monitoring-heatmap";
import { MonitoringTable } from "@/app/admin/analytics/monitoring-table";

afterEach(cleanup);
const actor = "2d0710e7-b67a-4eb5-aeff-0195cfc68802";
const endpoint = "GET /api/projects/:pid";

it("只保留页面白名单，不发送动态路径、查询或私密标识", () => {
  expect(activityScreen("/canvas/" + actor)).toBe("canvas");
  expect(activityScreen("/admin/users/" + actor)).toBe("admin");
  expect(activityScreen("/unknown/" + actor)).toBe("other");
  expect(activityScreen("/")).toBe("home");
});
it("一级入口限于六个主题，积分默认查询独立年历", () => {
  expect(Object.keys(sections)).toEqual([
    "users",
    "credits",
    "models",
    "pages",
    "api",
    "performance",
  ]);
  const q = readFilters(
    new URLSearchParams("dc_days=7&dc_actor=" + actor + "&dc_year=2024"),
    "credits",
  );
  expect(q).toMatchObject({
    domain: "credits",
    group: "calendar",
    actor,
    year: 2024,
  });
  expect(q).not.toHaveProperty("days");
  expect(urlFor("credits", q)).not.toContain("dc_days");
  expect(
    readFilters(new URLSearchParams("dc_group=screen"), "performance"),
  ).toMatchObject({ domain: "traffic", group: "screen", sort: "views" });
  expect(
    readFilters(new URLSearchParams("dc_group=events"), "models").domain,
  ).toBe("models");
});

it("按自然日复用个人中心年历，闰日可用键盘定位，进入单日明细前不显示其他图表", () => {
  const change = jest.fn();
  const report = {
    from: "2024-01-01",
    to: "2024-12-31",
    as_of: "2026-03-01T12:00:00Z",
    finance: true,
    cells: [
      { day: "2024-02-29", spent: "9007199254740993" },
      { day: "2024-03-07", spent: "20" },
    ],
  };
  const result = render(
    <ConsumptionHeatmap report={report} change={change} />,
    { wrapper: TooltipProvider },
  );
  const grid = screen.getByRole("group", { name: "每日积分消耗" });
  expect(grid.querySelectorAll("button")).toHaveLength(366);
  expect(result.container.textContent).toContain("9,007,199,254,741,013");
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    screen.getByRole("radio", { name: "每天", checked: true }),
  ).toBeTruthy();
  expect(result.container.querySelector('[data-slot="chart"]')).toBeNull();
  const start = grid.querySelectorAll("button")[59];
  const end = grid.querySelectorAll("button")[66];
  expect(start.getAttribute("aria-label")).toBe(
    "2月29日 · 9,007,199,254,740,993 积分",
  );
  expect(end.getAttribute("aria-label")).toBe("3月7日 · 20 积分");
  fireEvent.click(screen.getByRole("radio", { name: "每周" }));
  expect(start.getAttribute("aria-label")).toContain("2月26日–3月3日");
  fireEvent.click(start);
  fireEvent.click(screen.getByRole("radio", { name: "累计总量" }));
  expect(end.getAttribute("aria-label")).toContain("9,007,199,254,741,013");
  fireEvent.click(end);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "每天" }));
  fireEvent.keyDown(start, { key: "ArrowRight" });
  expect(document.activeElement).toBe(end);
  fireEvent.click(end);
  expect(change).toHaveBeenCalledWith({
    to: "2024-03-07",
    days: 1,
    group: "actor",
    year: undefined,
  });
  expect(screen.getAllByRole("combobox")).toHaveLength(1);
  fireEvent.change(screen.getByRole("combobox", { name: "积分消耗年份" }), {
    target: { value: "2025" },
  });
  expect(change).toHaveBeenLastCalledWith({ year: 2025 });
});

it("无财务授权仅能查看累计及每日分布，未来日期不触发明细", () => {
  const change = jest.fn();
  const report = {
    from: "2026-01-01",
    to: "2026-01-03",
    as_of: "2026-01-03T12:00:00Z",
    finance: false,
    cells: [],
  };
  render(<ConsumptionHeatmap report={report} change={change} />, {
    wrapper: TooltipProvider,
  });
  const grid = screen.getByRole("group", { name: "每日积分消耗" });
  expect(grid.querySelectorAll("button")).toHaveLength(3);
  expect(grid.querySelectorAll("[data-future]")).toHaveLength(362);
  fireEvent.click(grid.querySelectorAll("button")[0]);
  expect(change).not.toHaveBeenCalled();
});
it("接口排行进入对应用户，再按用户和接口定位明细", () => {
  const parse = (href: string) =>
    readFilters(new URL(href, "https://example.test").searchParams, "api");
  const initial = parse(urlFor("api", { days: 30, screen: "canvas" }));
  const table = render(
    <MonitoringTable
      section="api"
      report={{ rows: [{ key: endpoint, requests: 6 }] }}
      q={initial}
      change={jest.fn()}
    />,
  );
  const first = parse(
    screen.getByRole("link", { name: endpoint }).getAttribute("href")!,
  );
  expect(first).toMatchObject({
    screen: "canvas",
    endpoint,
    group: "actor",
    days: 30,
  });
  table.rerender(
    <MonitoringTable
      section="api"
      report={{ rows: [{ key: actor, name: "李明", requests: 5 }] }}
      q={first}
      change={jest.fn()}
    />,
  );
  const next = parse(
    within(screen.getByRole("table")).getByRole("link").getAttribute("href")!,
  );
  expect(next).toMatchObject({
    group: "events",
    domain: "http",
    actor,
    endpoint,
    days: 30,
    screen: "canvas",
  });
  expect(carry(next, "credits")).toMatchObject({ actor });
  expect(carry(next, "credits")).not.toHaveProperty("endpoint");
});
it("无样本不显示零值，积分年历不接受小时筛选", () => {
  expect(valueText("p95", undefined)).toBe("—");
  expect(valueText("cls", 0)).toBe("0.000");
  expect(valueText("http_success", 99.874)).toBe("99.9%");
  expect(
    readFilters(new URLSearchParams("dc_hour=0&dc_weekday=1"), "credits"),
  ).not.toHaveProperty("hour");
});

it("请求日志链接定位请求当时的窗口，不跳往已过期的日志", () => {
  const now = "2026-12-20T12:00:00Z";
  const at = "2026-12-18T12:00:00Z";
  const url = new URL(logHref(actor, at, now, "test")!, "https://example.test");
  expect(url.pathname).toBe("/admin/logs");
  expect(url.searchParams.get("lookup")).toBe(actor);
  expect(url.searchParams.get("from")).toBe("2026-12-18T11:50:00.000Z");
  expect(url.searchParams.get("environment")).toBe("test");
  expect(logHref(actor, "2026-12-11T12:00:00Z", now)).toBeNull();
});

it("模型分析无财务权限时不显示消耗列及排序", () => {
  const q = readFilters(new URLSearchParams(), "models");
  const report = {
    finance: false,
    rows: [{ key: "demo", spent: "1234", calls: 2 }],
  };
  const table = render(
    <MonitoringTable
      section="models"
      q={q}
      report={report}
      change={jest.fn()}
    />,
  );
  expect(screen.queryByText("消耗积分")).toBeNull();
  expect(screen.queryByText("1,234")).toBeNull();
  table.rerender(
    <MonitoringTable
      section="models"
      q={q}
      report={{ ...report, finance: true }}
      change={jest.fn()}
    />,
  );
  expect(screen.getByText("1,234")).toBeTruthy();
});

it("用户排行的请求数直达该用户的接口排行，保留时间范围", () => {
  const q = readFilters(new URLSearchParams("dc_days=30"), "users");
  render(
    <MonitoringTable
      section="users"
      report={{
        first_sample: "2026-12-01T00:00:00Z",
        rows: [{ name: "张莉", key: actor, requests: 5 }],
      }}
      q={q}
      change={jest.fn()}
    />,
  );
  const link = screen.getByRole("link", { name: "张莉 · 接口 · 5" });
  const u = new URL(link.getAttribute("href")!, "https://example.test");
  expect(u.searchParams.get("view")).toBe("api");
  expect(readFilters(u.searchParams, "api")).toMatchObject({
    actor,
    days: 30,
    group: "endpoint",
    domain: "http",
  });
});
it("长耗时在指标栏换算单位，在明细保留毫秒", () => {
  expect(compactMetric("model_p95", 125000)).toBe("2.08 分钟");
  expect(compactMetric("p50", 930)).toBe("930 ms");
  expect(valueText("model_p95", 125000)).toBe("125,000 ms");
});

it("指定用户和接口后，明细只保留逐次请求的差异字段", () => {
  const q = readFilters(
    new URLSearchParams({
      dc_group: "events",
      dc_actor: actor,
      dc_endpoint: endpoint,
    }),
    "api",
  );
  render(
    <MonitoringTable
      q={q}
      section="api"
      change={jest.fn()}
      report={{
        events: [
          {
            id: "one",
            kind: "http",
            endpoint,
            actor,
            at: "2026-12-16T04:00:00Z",
            status: 200,
            elapsed: 30,
          },
        ],
      }}
    />,
  );
  expect(
    screen.getAllByRole("columnheader").map((el) => el.textContent),
  ).toEqual(["发生时间", "状态码", "耗时", "请求编号"]);
  expect(screen.getByText("30 ms")).toBeTruthy();
});
