"use client";

import { Typeset } from "@/components/ui/typeset";
import { Overview, bars } from "./overview";
import { useState } from "react";
import useSWR from "swr";
import {
  Activity,
  Box,
  Route,
  Server,
  Clock3,
  Waypoints,
  ArrowRightLeft,
  ChevronRight,
  Pause,
  Play,
  RefreshCw,
} from "lucide-react";
import { listGatewayTraffic } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { DEFAULT_PAGE_SIZE, type PageSize } from "@/lib/pagination";
import { toast } from "@/components/feedback/notification";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import {
  ChoiceFilter,
  QueryBar,
  TextFilter,
} from "@/components/governance/query-controls";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { DataTable } from "@/components/layout/data-table";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { IconAction } from "@/components/ui/icon-action";
import {
  trafficHref,
  type GatewaySearch,
  type TrafficQuery,
  validField,
} from "./navigation";
import { after, defaultWindow, queryFor, type Position } from "./traffic-data";
import { activeFilters, AdvancedFilters } from "./traffic-filter";
import {
  ModelName,
  Retry,
  Status,
  stamp,
  strategy,
  short,
  count,
  duration,
  label,
} from "./presentation";
import {
  RequestDetails,
  RequestTrail,
  caller,
  reason,
  money,
  elapsed,
} from "./request-trail";

function Totals({
  data: s,
  usage,
}: {
  data: API.GatewayTrafficSummary;
  usage: boolean;
}) {
  const total = s.requests ?? 0;
  if (usage)
    return (
      <Overview
        label="用量概览"
        panels={[
          [
            Activity,
            "已结算 / 总单",
            count(s.settled) + " / " + count(total),
            bars(
              [
                ["已结算", s.settled, "bg-chart-2"],
                ["待核对", s.uncertain, "bg-destructive"],
              ],
              total,
            ),
          ],
          [
            Waypoints,
            "已扣积分",
            count(s.charged_credits),
            bars(
              [
                ["结算销售", s.sale_micros, "bg-chart-2"],
                ["记录采购", s.purchase_micros, "bg-chart-1"],
              ],
              Math.max(s.sale_micros ?? 0, s.purchase_micros ?? 0),
              money,
            ),
          ],
          [
            Clock3,
            "平均完单耗时",
            duration(s.avg_ms),
            bars(
              [
                ["已释放", s.released, "bg-chart-4"],
                ["成本待定", s.provisional, "bg-destructive"],
              ],
              total,
            ),
          ],
        ]}
      />
    );
  return (
    <Overview
      label="请求概览"
      panels={[
        [
          Activity,
          "请求总量",
          count(s.requests),
          bars(
            [
              ["已结算", s.settled, "bg-chart-2"],
              ["已释放", s.released, "bg-chart-4"],
              ["待核对", s.uncertain, "bg-destructive"],
            ],
            total,
          ),
        ],
        [
          Clock3,
          "首内容耗时 · P50",
          duration(s.p50_ms),
          <>
            {bars(
              [
                ["P50", s.p50_ms, "bg-chart-2"],
                ["P95", s.p95_ms, "bg-chart-1"],
              ],
              s.p95_ms ?? 0,
              true,
            )}
            <Typeset variant="caption" className="mt-3">
              首内容样本 {count(s.ttft_samples)} 条
            </Typeset>
          </>,
        ],
        [
          Waypoints,
          "切换后交付 / 切换",
          count(s.recovered) + " / " + count(s.switched),
          <>
            {bars(
              [
                ["多次尝试", s.rerouted, "bg-chart-4"],
                ["记录失败", s.failed, "bg-destructive"],
              ],
              total,
            )}
            <Typeset variant="caption" className="mt-3">
              上游限流 {count(s.limited_attempts)} 次
            </Typeset>
          </>,
        ],
      ]}
    />
  );
}
function RouteMetrics({ summary: s }: { summary: API.GatewayTrafficSummary }) {
  return (
    <Collapsible className="border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="aria-expanded:[&>svg]:rotate-90"
          >
            请求指标
            <ChevronRight aria-hidden />
          </Button>
        </CollapsibleTrigger>
        <dl className="flex flex-wrap gap-x-6 gap-y-2">
          {(
            [
              ["请求", s.requests],
              ["线路或账号切换", s.switched],
              ["记录失败", s.failed],
              ["待核对", s.uncertain],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="flex flex-col-reverse">
              <Typeset as="dt" variant="caption">
                {key}
              </Typeset>
              <Typeset as="dd" className="text-lg font-semibold tabular-nums">
                {count(value)}
              </Typeset>
            </div>
          ))}
        </dl>
      </div>
      <CollapsibleContent className="pt-3">
        <Totals data={s} usage={false} />
      </CollapsibleContent>
    </Collapsible>
  );
}
export function GatewayTraffic({
  actorID,
  usage,
  query,
}: {
  actorID: string;
  usage: boolean;
  query: GatewaySearch;
}) {
  const [filters, setFilters] = useState<TrafficQuery>(query.filters);
  const [ignored, setIgnored] = useState(query.ignored);
  const [paused, setPaused] = useState(false);
  const [selected, setSelected] = useState<API.GatewayTrafficRow>();
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [positions, setPositions] = useState<Position[]>([{}]);
  const { ref, compact } = useCompactTable(890);
  const first = positions.length === 1;
  const live = first && !paused && !selected && !filters.day;
  const params = queryFor(filters, usage, pageSize, positions.at(-1) ?? {});
  const key = ["gateway-traffic", actorID, getSessionGeneration(), params];
  const { data, error, isValidating, isLoading, mutate } = useSWR(
    key,
    () => listGatewayTraffic(params),
    {
      refreshInterval: live ? (usage ? 15000 : 4000) : 0,
      revalidateOnFocus: live,
    },
  );
  const rows = data?.items ?? [];
  const top = selected ?? rows[0];
  const extra = activeFilters(filters);
  function apply(next: TrafficQuery) {
    const safe: TrafficQuery = {};
    for (const [key, value] of Object.entries(next)) {
      if (!value) continue;
      const field = key as keyof TrafficQuery;
      if (!validField(field, value)) {
        toast.error("筛选内容无效，请核对模型名、日期或标识。");
        return;
      }
      safe[field] = value;
    }
    setSelected(undefined);
    setFilters(safe);
    setIgnored(false);
    setPositions([{}]);
    window.history.replaceState(null, "", trafficHref(safe, usage));
  }
  function turn(page: number) {
    if (page < positions.length) {
      setPositions(positions.slice(0, page));
      return;
    }
    const next = after(data);
    if (next && page === positions.length + 1)
      setPositions([...positions, next]);
  }
  const refresh = () => void mutate();
  const reset = () => apply({});
  const activity = usage ? "用量与对账" : "路由与请求";
  return (
    <div ref={ref} className="admin-page @container">
      <Typeset as="h1" className="sr-only">
        {activity}
      </Typeset>
      <PageActionToolbar
        label={activity + "工具栏"}
        filters={
          <QueryBar
            label="筛选请求"
            search={{
              label: "搜索请求 ID 或精确模型标识",
              value: filters.request_id ?? filters.model,
              placeholder: "请求 ID 或模型标识",
              onApply: (value) =>
                apply({
                  ...filters,
                  request_id: validField("request_id", value)
                    ? value
                    : undefined,
                  model: validField("request_id", value) ? undefined : value,
                }),
            }}
            onReset={Object.keys(filters).length || ignored ? reset : undefined}
          >
            <ChoiceFilter
              label="统计窗口"
              title={usage ? "近 24 小时" : "近 1 小时"}
              compact
              value={filters.day ? "day" : defaultWindow(filters, usage)}
              defaultValue={usage ? "24h" : "1h"}
              options={[
                ["5m", "近 5 分钟"],
                ["1h", "近 1 小时"],
                ["24h", "近 24 小时"],
                ["all", "全部历史"],
                ...(filters.day ? [["day", filters.day] as const] : []),
              ]}
              onChange={(v) => {
                if (v !== "day")
                  apply({ ...filters, day: undefined, window: v });
              }}
            />
            <TextFilter
              label="按日查看（北京时间）"
              title="日期"
              type="date"
              value={filters.day}
              onApply={(v) => apply({ ...filters, day: v, window: undefined })}
              validate={(v) =>
                !v || validField("day", v) ? undefined : "日期无效"
              }
            />
            <ChoiceFilter
              label="请求来源"
              title="来源"
              compact
              options={[
                ["", "全部来源"],
                ["agent_gateway", "Agent 网关"],
                ["agent", "Agent"],
                ["sdk", "SDK 与登记应用"],
              ]}
              value={filters.origin}
              onChange={(v) => apply({ ...filters, origin: v })}
            />
            <ChoiceFilter
              label="请求状态"
              title="状态"
              compact
              options={[
                ["", "全部状态"],
                ...[
                  "sending",
                  "pending",
                  "received",
                  "settled",
                  "released",
                  "failed",
                  "unknown",
                ].map((v) => [v, label(v)] as const),
              ]}
              value={filters.state}
              onChange={(v) => apply({ ...filters, state: v })}
            />
          </QueryBar>
        }
      >
        <ButtonGroup aria-label="请求操作">
          <AdvancedFilters filters={filters} onApply={apply} />
          {!compact ? (
            <IconAction
              variant="outline"
              label={usage ? "查看同条件的路由" : "查看同条件的账务"}
              icon={ArrowRightLeft}
              href={trafficHref(filters, !usage)}
            />
          ) : null}
          {!filters.day ? (
            <IconAction
              variant="outline"
              label={live ? "暂停实时刷新" : "跟随最新请求"}
              icon={live ? Pause : Play}
              aria-pressed={live}
              onClick={() => {
                if (!first) setPositions([{}]);
                setPaused(live);
                if (!live && first) refresh();
              }}
            />
          ) : null}
          <IconAction
            variant="outline"
            label="刷新请求"
            icon={RefreshCw}
            onClick={refresh}
            disabled={isValidating}
          />
        </ButtonGroup>
      </PageActionToolbar>
      {ignored ? (
        <Typeset variant="muted" role="status">
          链接中有无法识别的筛选条件，已忽略。请核对当前范围。
        </Typeset>
      ) : null}
      {extra.length || !first || paused || filters.day ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {extra.map((v) => (
            <span key={v}>{v}</span>
          ))}
          {filters.day ? (
            <Typeset as="span">{filters.day} · 北京时间</Typeset>
          ) : !live ? (
            <Typeset as="span">已暂停跟随</Typeset>
          ) : null}
          {extra.length ? (
            <Button variant="link" size="sm" onClick={reset}>
              清除筛选
            </Button>
          ) : null}
        </div>
      ) : null}
      {error && !data ? (
        <Retry title="请求记录读取失败" action={refresh} />
      ) : (
        <>
          {error ? (
            <Typeset variant="body" role="alert" className="text-destructive">
              刷新失败，当前显示上次成功读取的记录。
            </Typeset>
          ) : null}
          {data && first && !rows.length && !error ? (
            <section className="flex min-h-72 flex-col items-center justify-center gap-3 rounded-xl border bg-card p-6 text-center">
              <div
                className="flex items-center gap-2 text-muted-foreground"
                aria-hidden
              >
                {usage ? (
                  <Activity className="size-8" />
                ) : (
                  <div className="flex items-center">
                    <Box className="size-12 rounded-xl border p-3" />
                    <span className="h-px w-10 bg-border" />
                    <div className="flex flex-col items-center gap-1 rounded-xl border border-foreground/60 bg-background px-5 py-3 text-foreground ring-4 ring-muted">
                      <Route className="size-6" />
                      <Typeset variant="label">AI 网关</Typeset>
                    </div>
                    <span className="h-px w-10 bg-border" />
                    <Server className="size-12 rounded-xl border border-dashed p-3" />
                  </div>
                )}
              </div>
              <Typeset as="h2" className="font-medium">
                {extra.length
                  ? "没有符合条件的请求"
                  : (filters.day ??
                      {
                        "5m": "近 5 分钟",
                        "1h": "近 1 小时",
                        "24h": "近 24 小时",
                        all: "",
                      }[defaultWindow(filters, usage)] ??
                      "") + "暂无请求"}
              </Typeset>
              {live && (
                <Typeset variant="muted">
                  正在自动刷新，新请求会显示在这里
                </Typeset>
              )}
              <div className="flex gap-2">
                {!filters.day &&
                  ["5m", "1h"].includes(defaultWindow(filters, usage)) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => apply({ ...filters, window: "24h" })}
                    >
                      查看近 24 小时
                    </Button>
                  )}
                {(filters.day || defaultWindow(filters, usage) !== "all") && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      apply({ ...filters, day: undefined, window: "all" })
                    }
                  >
                    查看全部历史
                  </Button>
                )}
              </div>
            </section>
          ) : (
            <>
              {data?.summary && (usage || !top) ? (
                <Totals data={data.summary} usage={usage} />
              ) : null}
              {!usage && top ? (
                <RequestTrail
                  actorID={actorID}
                  item={top}
                  live={live && !error}
                  open={() => setSelected(top)}
                >
                  {data?.summary && <RouteMetrics summary={data.summary} />}
                </RequestTrail>
              ) : null}
              <DataTable
                fixed={compact}
                label={activity}
                getRowId={(r) => r.id ?? ""}
                data={rows}
                loading={isLoading}
                emptyTitle={
                  Object.keys(filters).length
                    ? "没有符合条件的请求"
                    : "当前时间窗暂无请求"
                }
                columnVisibility={{
                  time: !compact,
                  source: !compact,
                  attempts: !usage && !compact,
                  duration: !usage && !compact,
                  credits: usage,
                  tokens: usage && !compact,
                  sale: usage && !compact,
                }}
                columns={[
                  {
                    id: "time",
                    header: "更新（北京时间）",
                    cell: ({ row: { original: r } }) => (
                      <div className="space-y-1 tabular-nums">
                        <Typeset>{stamp(r.updated_at, true)}</Typeset>
                        <Typeset variant="caption">{short(r.id)}</Typeset>
                      </div>
                    ),
                  },
                  {
                    id: "source",
                    header: "来源 / 主体",
                    cell: ({ row: { original: r } }) => (
                      <div className="max-w-40">
                        <Typeset className="truncate" title={caller(r)}>
                          {caller(r)}
                        </Typeset>
                        <Typeset variant="caption">{short(r.actor_id)}</Typeset>
                      </div>
                    ),
                  },
                  {
                    id: "model",
                    header: "请求模型",
                    cell: ({ row: { original: r } }) => (
                      <div className="max-w-56">
                        <ModelName
                          code={r.model_code}
                          caption={
                            compact
                              ? caller(r) + " · " + stamp(r.updated_at)
                              : [
                                  r.routing_group,
                                  r.stream ? "流式" : "非流式",
                                  r.strategy ? strategy(r.strategy) : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                          }
                        />
                      </div>
                    ),
                  },
                  {
                    id: "attempts",
                    header: "最后尝试",
                    cell: ({ row: { original: r } }) => {
                      const a = r.attempts?.at(-1);
                      return (
                        <div className="max-w-44">
                          <Typeset className="truncate">
                            {a?.channel_name ?? "—"}
                          </Typeset>
                          <Typeset variant="caption" className="truncate">
                            {r.attempts?.length ?? 0} 次 · {reason(a)}
                          </Typeset>
                        </div>
                      );
                    },
                  },
                  {
                    id: "tokens",
                    header: "输入 / 输出",
                    cell: ({ row: { original: r } }) => {
                      const a = r.attempts?.at(-1);
                      return (
                        count(a?.input_tokens) + " / " + count(a?.output_tokens)
                      );
                    },
                  },
                  {
                    id: "duration",
                    header: "完单耗时",
                    cell: ({ row: { original: r } }) =>
                      ["settled", "released", "failed"].includes(r.state ?? "")
                        ? elapsed(r.created_at, r.updated_at)
                        : "—",
                  },
                  {
                    id: "sale",
                    header: "销售 / 末次采购",
                    cell: ({ row: { original: r } }) =>
                      money(r.sale_micros) +
                      " / " +
                      money(r.attempts?.at(-1)?.purchase_micros),
                  },
                  {
                    id: "credits",
                    header: "扣除积分",
                    meta: {
                      align: "right",
                      headClassName: compact ? "w-20" : undefined,
                    },
                    cell: ({ row: { original: r } }) =>
                      count(r.charged_credits),
                  },
                  {
                    id: "state",
                    header: "状态",
                    meta: { headClassName: compact ? "w-20" : undefined },
                    cell: ({ row: { original: r } }) => (
                      <Status value={r.state} />
                    ),
                  },
                  {
                    id: "actions",
                    header: "详情",
                    meta: {
                      align: "right",
                      headClassName: compact ? "w-14" : undefined,
                    },
                    cell: ({ row: { original: r } }) => (
                      <IconAction
                        label={"查看请求 " + short(r.id)}
                        icon={ChevronRight}
                        onClick={() => setSelected(r)}
                      />
                    ),
                  },
                ]}
              />
              <ListPagination
                label="请求分页"
                mode="cursor"
                current={positions.length}
                itemCount={rows.length}
                pageSize={pageSize}
                pending={isLoading}
                hasNextPage={!!after(data)}
                compact={compact}
                onPageChange={turn}
                onPageSizeChange={(size) => {
                  setPositions([{}]);
                  setPageSize(size);
                }}
              />
            </>
          )}
        </>
      )}
      {selected ? (
        <RequestDetails
          actorID={actorID}
          item={selected}
          close={() => setSelected(undefined)}
        />
      ) : null}
    </div>
  );
}
