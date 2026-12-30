import { beijingInstant } from "@/lib/beijing-time";
export const gatewayLabels = {
  requests: "请求",
  services: "服务",
  groups: "路由组",
  channels: "供应商",
  models: "模型",
  usage: "用量",
} as const;
export type GatewayView = keyof typeof gatewayLabels;
export const gatewayLinks = Object.entries(gatewayLabels).map(
  ([id, label]) => ({ id, label, href: "/admin/ai-gateway/" + id }),
);
export function gatewayView(
  route: string[] | undefined,
): GatewayView | undefined {
  if (!route?.length) return "requests";
  if (route.length === 1 && route[0] === "health") return "services";
  return route.length === 1 && Object.hasOwn(gatewayLabels, route[0])
    ? (route[0] as GatewayView)
    : undefined;
}
export type TrafficQuery = Pick<
  API.listGatewayTrafficParams,
  | "request_id"
  | "model"
  | "origin"
  | "state"
  | "grant_id"
  | "actor_id"
  | "project_id"
  | "run_id"
  | "scope_id"
  | "channel_id"
> & { day?: string; window?: string };
export type GatewaySearch = {
  filters: TrafficQuery;
  ignored: boolean;
  panel?: "consumers" | "policies";
  service?: string;
};
export type SearchValues = Record<string, string | string[] | undefined>;
export const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const fieldMap: Record<string, keyof TrafficQuery> = {
  window: "window",
  id: "request_id",
  request_id: "request_id",
  request: "request_id",
  model: "model",
  model_code: "model",
  origin: "origin",
  state: "state",
  status: "state",
  channel_id: "channel_id",
  channel: "channel_id",
  actor_id: "actor_id",
  run_id: "run_id",
  scope_id: "scope_id",
  grant_id: "grant_id",
  project_id: "project_id",
  date: "day",
  day: "day",
};

export function validField(field: keyof TrafficQuery, raw: string) {
  if (!raw) return false;
  if (field === "window") return ["5m", "1h", "24h", "all"].includes(raw);
  if (field === "day") {
    const d = new Date(raw + "T00:00:00Z");
    return (
      /^\d{4}-\d{2}-\d{2}$/.test(raw) &&
      Number.isFinite(d.getTime()) &&
      d.toISOString().startsWith(raw)
    );
  }
  if (field === "model")
    return (
      !/^(sk-|bearer|api[-_]?key|https?:)/i.test(raw) &&
      /^[\p{L}\p{N}._\-/:@+]{1,128}$/u.test(raw)
    );
  if (field === "origin" || field === "state")
    return /^[a-z][a-z0-9_-]{0,40}$/.test(raw);
  return (
    uuidPattern.test(raw) && raw !== "00000000-0000-0000-0000-000000000000"
  );
}
export function gatewaySearch(values: SearchValues): GatewaySearch {
  const result: GatewaySearch = { filters: {}, ignored: false };
  for (const [key, value] of Object.entries(values)) {
    if (!value) continue;
    if (key === "panel" && (value === "consumers" || value === "policies")) {
      result.panel = value;
      continue;
    }
    if (
      key === "service" &&
      typeof value === "string" &&
      uuidPattern.test(value)
    ) {
      result.service = value;
      continue;
    }
    const field = Object.hasOwn(fieldMap, key) ? fieldMap[key] : undefined;
    if (
      !field ||
      result.filters[field] ||
      typeof value !== "string" ||
      !validField(field, value)
    ) {
      result.ignored = true;
      continue;
    }
    result.filters[field] = value;
  }
  return result;
}
export function trafficHref(filters: TrafficQuery = {}, usage = false) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters))
    if (value && validField(key as keyof TrafficQuery, value))
      params.set(key, value);
  return (
    "/admin/ai-gateway/" +
    (usage ? "usage" : "requests") +
    (params.size ? "?" + params.toString() : "")
  );
}
export function dayRange(day?: string) {
  if (!day || !validField("day", day)) return {};
  const since = beijingInstant(day + "T00:00");
  if (!since) return {};
  return { since, until: new Date(Date.parse(since) + 86400000).toISOString() };
}
