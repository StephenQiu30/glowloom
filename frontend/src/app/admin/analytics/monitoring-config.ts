import { screens } from "@/components/layout/routes";

export const sections = {
  users: "用户",
  credits: "积分",
  models: "模型",
  pages: "页面",
  api: "接口",
  performance: "性能",
};
export type Section = keyof typeof sections;
export type Filters = API.readMonitoringParams;
export type MetricKey = keyof typeof metrics;
export const metrics = {
  http_success: "HTTP 成功率",
  model_success: "终态成功率",
  visitors: "访问用户",
  new_users: "新增用户",
  users: "涉及用户",
  payers: "消耗用户",
  views: "页面浏览",
  requests: "接口请求",
  calls: "模型调用",
  attempts: "尝试次数",
  success: "成功",
  failed: "失败或释放",
  spent: "消耗积分",
  settlements: "结算笔数",
  server_errors: "5xx",
  client_errors: "4xx",
  limited: "429 限流",
  timeouts: "408 / 504",
  affected: "受影响用户",
  js_errors: "前端错误",
  p50: "接口 P50",
  p95: "接口 P95",
  p99: "接口 P99",
  lcp: "LCP · P75",
  inp: "INP · P75",
  cls: "CLS · P75",
  model_p95: "模型 P95",
  last: "最近活动",
};
export const groups = {
  actor: "用户",
  screen: "页面",
  endpoint: "接口",
  device: "设备",
  model: "模型",
  scope: "空间",
  project: "项目",
  events: "事件明细",
};
export type Group = keyof typeof groups;
export const fields: Record<
  Section,
  {
    domain: string;
    keys: MetricKey[];
    by: Group[];
    sort: string;
    columns: MetricKey[];
  }
> = {
  users: {
    domain: "all",
    keys: ["visitors", "new_users"],
    by: ["actor"],
    sort: "last",
    columns: ["views", "requests", "calls", "spent", "last"],
  },
  credits: {
    domain: "credits",
    keys: ["spent", "settlements", "payers"],
    by: ["actor", "model", "scope", "project", "events"],
    sort: "spent",
    columns: ["spent", "settlements", "last"],
  },
  models: {
    domain: "usage",
    keys: ["calls", "attempts", "model_success", "model_p95"],
    by: ["model", "actor", "scope", "project", "events"],
    sort: "calls",
    columns: ["calls", "attempts", "success", "failed", "model_p95", "spent"],
  },
  pages: {
    domain: "traffic",
    keys: ["views", "visitors", "requests", "js_errors"],
    by: ["screen", "device", "actor", "events"],
    sort: "views",
    columns: ["views", "visitors", "requests", "js_errors", "last"],
  },
  api: {
    domain: "http",
    keys: ["requests", "http_success", "client_errors", "server_errors"],
    by: ["endpoint", "actor", "screen", "events"],
    sort: "requests",
    columns: [
      "requests",
      "users",
      "http_success",
      "client_errors",
      "server_errors",
      "limited",
    ],
  },
  performance: {
    domain: "http",
    keys: ["p95", "p50", "p99"],
    by: ["endpoint", "screen"],
    sort: "p95",
    columns: ["requests", "p50", "p95", "p99", "timeouts", "affected"],
  },
};
export const filterLabels = {
  actor: "用户",
  screen: "页面",
  model: "模型",
  endpoint: "接口",
  scope: "空间",
  project: "项目",
  device: "设备",
  request: "请求",
};
export const groupLabel = (key: string, value: string) => {
  if (key === "screen")
    return (
      screens.find((s) => s.id === value)?.name ??
      (
        {
          project: "项目",
          works: "作品",
          admin: "管理后台",
          unattributed: "页面未知",
          other: "其他",
        } as Record<string, string>
      )[value] ??
      value
    );
  if (key === "device") return value === "desktop" ? "桌面端" : "移动端";
  return value;
};
export const dateTime = (time?: string) =>
  time
    ? new Date(time).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      })
    : "—";
export function valueText(key: MetricKey, value: string | number | undefined) {
  if (value == null) return "—";
  if (key === "last") return dateTime(String(value));
  if (key === "spent") return BigInt(value).toLocaleString("zh-CN");
  if (key === "http_success" || key === "model_success")
    return Number(value).toFixed(1) + "%";
  if (key === "cls") return Number(value).toFixed(3);
  if (/p\d+$|^(lcp|inp)$/.test(key))
    return (
      Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 }) +
      " ms"
    );
  return Number(value).toLocaleString("zh-CN");
}
export function compactMetric(
  key: MetricKey,
  value: string | number | undefined,
) {
  if (value != null && /p\d+$|^(lcp|inp)$/.test(key)) {
    const ms = Number(value);
    for (const [divisor, unit] of [
      [86400000, "天"],
      [3600000, "小时"],
      [60000, "分钟"],
      [1000, "秒"],
    ] as const) {
      if (ms >= divisor)
        return (
          (ms / divisor).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) +
          " " +
          unit
        );
    }
  }
  return valueText(key, value);
}
export function urlFor(section: Section, q: Filters = {}) {
  const params = new URLSearchParams({ view: section });
  for (const [k, v] of Object.entries(q))
    if (k !== "domain" && v != null && v !== "")
      params.set("dc_" + k, String(v));
  return "/admin/analytics?" + params.toString();
}
export function readFilters(
  params: URLSearchParams,
  section: Section,
): Filters {
  const spec = fields[section];
  const q: Filters = { days: 7 };
  for (const [k, v] of params) {
    if (!k.startsWith("dc_")) continue;
    const name = k.slice(3);
    if (
      !Object.hasOwn(filterLabels, name) &&
      !["days", "to", "year", "group", "sort", "search", "page"].includes(name)
    )
      continue;
    Object.assign(q, {
      [name]: ["page", "days", "year"].includes(name) ? Number(v) : v,
    });
  }
  if (section === "credits" && !q.to) {
    return {
      domain: "credits",
      group: "calendar",
      year: q.year,
      actor: q.actor,
      scope: q.scope,
      project: q.project,
      model: q.model,
    };
  }
  delete q.year;
  q.domain = spec.domain;
  q.group = spec.by.includes(q.group as Group) ? q.group : spec.by[0];
  if (section === "models" && q.group === "events") q.domain = "models";
  if (section === "performance" && q.group === "screen") {
    q.domain = "traffic";
    delete q.endpoint;
    q.sort ??= "views";
  }
  q.sort ??= spec.sort;
  return q;
}

export function carry(q: Filters, next: Section): Filters {
  const { actor, days, to } = q;
  if (next === "credits")
    return {
      actor,
      scope: q.scope,
      project: q.project,
      model: q.model,
      year: q.year,
    };
  const shared: Filters = { actor, days };
  if (next === "models")
    Object.assign(shared, {
      scope: q.scope,
      project: q.project,
      model: q.model,
      to,
    });
  if (["pages", "api", "performance"].includes(next)) shared.screen = q.screen;
  if (next === "api" || next === "performance") shared.endpoint = q.endpoint;
  return shared;
}
