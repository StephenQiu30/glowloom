"use client";
import { Typeset } from "@/components/ui/typeset";
import { Overview, bars } from "./overview";
import { Layers, ChartColumn, Network } from "lucide-react";
import { ExecutionLimit } from "./execution-limit";
import { Arrivals } from "./arrivals";
import { Activity } from "lucide-react";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { type ReactNode } from "react";
import { ValueList, Status, stamp, count, duration } from "./presentation";

const dependency: Record<string, string> = {
  redis: "共享额度 Redis",
  database: "执行库",
  authorization: "授权回调",
  control: "控制面",
  draining: "正在排空",
};
export function readyState(data: API.GatewayInspection) {
  const r = data.readiness;
  if (r?.ready) return "就绪";
  if (r?.failed?.includes("draining")) return "排空中";
  return r?.failed?.length
    ? r.failed.map((v) => dependency[v] ?? v).join("、") + " 异常"
    : r
      ? "未就绪"
      : "未确认";
}
function retryAt(c: API.GatewayCircuitState, reset?: number) {
  if (c.state === "half_open") return "等待试探结果";
  if (c.state !== "open" || !reset || !c.lastChange) return "";
  const at = Date.parse(c.lastChange) + reset;
  return Number.isFinite(at)
    ? "预计可试探 " + stamp(new Date(at).toISOString(), true)
    : "";
}
function errors(data: API.GatewayInspection) {
  return data.counts?.reduce(
    (n, row) => n + ((row.httpStatus ?? 0) >= 400 ? (row.count ?? 0) : 0),
    0,
  );
}
export function RuntimeSummary({
  data,
  stale,
  refresh,
}: {
  data: API.GatewayInspection;
  stale: boolean;
  refresh: () => Promise<API.GatewayInspection | undefined>;
}) {
  const samples = (data.dispatches ?? [])
    .map((d) => d.attempts?.at(-1)?.firstContentMs)
    .filter((v): v is number => v != null && v > 0)
    .sort((a, b) => a - b);
  const percentile = (q: number) =>
    duration(samples[Math.ceil(q * samples.length) - 1]);
  const p = data.protection;
  const completed = data.counts?.filter((r) => r.httpStatus != null);
  const total = completed?.reduce((n, r) => n + (r.count ?? 0), 0);
  const success = completed?.reduce(
    (n, r) =>
      n +
      ((r.httpStatus ?? 0) >= 200 && (r.httpStatus ?? 0) < 300
        ? (r.count ?? 0)
        : 0),
    0,
  );
  const arrivals = data.counts?.reduce((n, row) => n + (row.count ?? 0), 0);
  const limited = data.counts?.reduce(
    (n, row) => n + (row.outcome === "limited" ? (row.count ?? 0) : 0),
    0,
  );
  const evidence = (n?: number | null) =>
    data.journalAvailable === false ? "未采集" : count(n);
  const measured = (n?: number) =>
    data.journalAvailable === false ? undefined : n;
  const circuits = data.circuits ?? [];
  const isolated = data.circuits?.filter((c) => c.state === "open").length;
  return (
    <div>
      <Overview
        label="服务概览"
        panels={[
          [
            Network,
            "当前实例",
            stale ? "采样已中断" : readyState(data),
            bars(
              [
                ["熔断中", isolated, "bg-destructive"],
                [
                  "半开",
                  data.circuits?.filter((c) => c.state === "half_open").length,
                  "bg-chart-4",
                ],
              ],
              circuits.length,
            ),
          ],
          [
            Layers,
            "入口事件 · 5 分钟",
            evidence(arrivals),
            bars(
              [
                ["入口限流", measured(limited), "bg-chart-4"],
                ["HTTP 错误", measured(errors(data)), "bg-destructive"],
              ],
              arrivals ?? 0,
            ),
          ],
          [
            ChartColumn,
            "HTTP 2xx · 5 分钟",
            !total || measured(success) == null
              ? "—"
              : ((100 * (success ?? 0)) / total).toFixed(1) + "%",
            <dl
              key="admission"
              className="mt-4 grid grid-cols-[1fr_auto] gap-y-3 text-xs"
            >
              <dt className="text-muted-foreground">近 60 秒准入</dt>
              <dd>{evidence(data.admittedMinute)}</dd>
              <dt className="text-muted-foreground">待确认结算</dt>
              <dd>{evidence(data.pending)}</dd>
            </dl>,
          ],
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 border-b py-1">
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {data.readiness?.checks?.map((c) => (
            <span key={c.dependency} className={c.ok ? "" : "text-destructive"}>
              {dependency[c.dependency ?? ""] ?? c.dependency} ·{" "}
              {c.ok ? duration(c.durationMs) : "失败"}
            </span>
          ))}
        </div>
        {!stale && p?.executionLimit && p.callerLimit ? (
          <ExecutionLimit
            key={p.executionLimit}
            current={p.executionLimit}
            ceiling={p.callerLimit}
            refresh={refresh}
          />
        ) : (
          <Typeset as="span" variant="caption">
            执行限额未确认
          </Typeset>
        )}
      </div>
      {samples.length > 0 && data.journalAvailable !== false && (
        <Typeset variant="caption" className="py-2">
          近 5 分钟最近 {data.dispatches?.length} 次派发 · 首内容{" "}
          {samples.length} 个样本 · P50 {percentile(0.5)} · P95{" "}
          {percentile(0.95)}
        </Typeset>
      )}
      {data.circuits
        ?.filter((c) => c.state === "open" || c.state === "half_open")
        .map((c) => (
          <div
            key={c.target}
            className="flex flex-wrap items-center gap-3 border-b py-2 text-xs"
          >
            <Status value={c.state} />
            <Typeset as="code" title={c.target}>
              {c.target?.slice(0, 12)}
            </Typeset>
            <Typeset as="span">
              失败 {count(c.failures)} · 已拦截 {count(c.rejects)}
            </Typeset>
            <span>{retryAt(c, p?.resetMs)}</span>
          </div>
        ))}
      {data.journalAvailable === false ? (
        <Typeset variant="body" role="alert" className="py-2 text-destructive">
          入口与派发记录暂不可用，无法统计请求和待回报数量。
        </Typeset>
      ) : null}
      {stale ? (
        <Typeset variant="body" role="alert" className="py-2 text-destructive">
          最近一次采样失败，下方数据可能已过期。
        </Typeset>
      ) : null}
    </div>
  );
}
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t pt-4">
      <Typeset as="h3" className="font-medium">
        {title}
      </Typeset>
      {children}
    </section>
  );
}
export function DiagnosticsPanel({
  data,
  actorID,
}: {
  data: API.GatewayInspection;
  actorID: string;
}) {
  const p = data.protection;
  return (
    <PageToolPanel label="查看实例与入口证据" icon={Activity}>
      <div className="space-y-5">
        <ValueList
          items={[
            ["实例", data.instance],
            ["依赖", readyState(data)],
            ["采样", stamp(data.observedAt, true)],
            ["窗口开始", stamp(data.since, true)],
            [
              "待回报",
              data.journalAvailable === false ? "未采集" : count(data.pending),
            ],
          ]}
        />
        <Group title="依赖探活">
          <ValueList
            items={[
              ["检查", stamp(data.readiness?.checkedAt, true)],
              ["采样有效至", stamp(data.readiness?.validUntil, true)],
              [
                "探针",
                p?.probeVersion
                  ? "NestJS Terminus " + p.probeVersion
                  : "未确认",
              ],
              ...(data.readiness?.checks ?? []).map(
                (c) =>
                  [
                    dependency[c.dependency ?? ""] ?? "依赖",
                    (c.ok ? "可用" : "失败") + " · " + duration(c.durationMs),
                  ] as [string, string],
              ),
            ]}
          />
          <Typeset variant="caption">
            这是采样时的实例状态。探针检查关键依赖，不触发生成。实例就绪不代表每个上游都可用。
          </Typeset>
        </Group>
        <Group title="最近入口事件">
          <Arrivals actorID={actorID} data={data} />
        </Group>
        <Group title="流量保护">
          <Typeset variant="caption">
            已认证的调用方按操作分组，在各实例间共享 Redis 额度。首个请求起计 60
            秒，窗口内可突发至上限。超限返回 429，计数服务失联返回
            503。熔断与半开试探只作用于当前进程。
          </Typeset>
          <ValueList
            items={[
              [
                "入口限流",
                p?.limiterVersion
                  ? "@fastify/rate-limit " + p.limiterVersion
                  : "未确认",
              ],
              [
                "上游熔断",
                p?.breakerVersion ? "Opossum " + p.breakerVersion : "未确认",
              ],
              [
                "部署上限",
                p?.callerLimit != null
                  ? count(p.callerLimit) + " 次/分"
                  : "未确认",
              ],
              ["熔断采样窗", duration(p?.windowMs)],
              ["最低样本", count(p?.minimumSamples)],
              [
                "错误阈值",
                p?.errorPercent != null ? p.errorPercent + "%" : "—",
              ],
              ["试探等待", duration(p?.resetMs)],
            ]}
          />
        </Group>
        <Group title="本机上游连接">
          {data.circuits?.length ? (
            <ul className="divide-y">
              {data.circuits.map((c) => (
                <li key={c.target} className="space-y-1 py-2">
                  <div className="flex items-center justify-between gap-1">
                    <Typeset as="code" className="text-xs wrap-anywhere">
                      {c.target}
                    </Typeset>
                    <Status value={c.state} />
                  </div>
                  <Typeset variant="caption">
                    成功 {count(c.successes)} · 失败 {count(c.failures)} ·
                    熔断拒绝 {count(c.rejects)}
                  </Typeset>
                  {c.lastChange ? (
                    <Typeset className="text-xs">
                      状态变更于 {stamp(c.lastChange, true)}
                    </Typeset>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <Typeset variant="muted">尚无可展示的连接样本。</Typeset>
          )}
        </Group>
      </div>
    </PageToolPanel>
  );
}
