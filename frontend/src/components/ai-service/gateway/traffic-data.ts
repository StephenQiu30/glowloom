import { dayRange, type TrafficQuery } from "./navigation";

export type Position = Pick<
  API.listGatewayTrafficParams,
  "before" | "before_id" | "since" | "until"
>;
export function defaultWindow(f: TrafficQuery, usage: boolean) {
  return (
    f.window ??
    (f.request_id || f.grant_id || f.run_id ? "all" : usage ? "24h" : "1h")
  );
}
export function queryFor(
  filters: TrafficQuery,
  usage: boolean,
  limit: number,
  cursor: Position,
): API.listGatewayTrafficParams {
  const { day, window: windowFilter, ...filtersOnly } = filters;
  const period = windowFilter ?? defaultWindow(filters, usage);
  const pinned = Boolean(day || (cursor.since && cursor.until));
  return {
    ...filtersOnly,
    ...dayRange(day),
    ...cursor,
    window: pinned ? "range" : period === "all" ? undefined : period,
    limit,
  };
}
export function after(page?: API.GatewayTrafficPage): Position | undefined {
  const item = page?.items?.at(-1);
  if (!page?.has_more || !item?.id || !item.updated_at) return;
  return {
    before: item.updated_at,
    before_id: item.id,
    ...(page.summary
      ? { since: page.summary.since, until: page.summary.until }
      : {}),
  };
}
