"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Route,
} from "lucide-react";
import {
  getGatewayDirectory,
  inspectGateway,
  listGatewayTraffic,
  previewGatewayPolicy,
} from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  binding,
  count,
  Facts,
  short,
  stamp,
  strategy,
  Status,
  Retry,
} from "./presentation";
import { currentSettings, validatePolicy, commandFor } from "./route-settings";
import { trafficHref } from "./navigation";
import { RequestDetails, reason, attemptLabel } from "./request-trail";

type PoolMember = API.GatewayMember &
  API.GatewayReviewedMember & {
    firstChoice: boolean;
    entry?: API.GatewayRouteEntry;
  };
function pool(directory: API.GatewayDirectory, decision?: API.GatewayDecision) {
  const members = currentSettings(directory).members.map((m) => ({
    ...m,
    ...directory.reviewed?.find((r) => r.member_id === m.member_id),
    firstChoice: !!m.member_id && decision?.order?.[0] === m.member_id,
    entry: decision?.entries?.find((e) => e.member === m.member_id),
  }));
  const lines = new Map<string, PoolMember[]>();
  for (const member of members) {
    const key = member.channel_id || "unknown";
    const line = lines.get(key) ?? [];
    line.push(member);
    lines.set(key, line);
  }
  return lines;
}

function Line({
  members,
  attempts,
}: {
  members: PoolMember[];
  attempts?: API.GatewayEgress[];
}) {
  const first = members[0];
  const open = members.filter(
    (m) => m.entry?.binding === "circuit_open",
  ).length;
  return (
    <Collapsible defaultOpen className="group rounded-lg border">
      <CollapsibleTrigger className="group flex w-full cursor-pointer list-none flex-wrap items-center gap-3 bg-muted/40 px-4 py-3">
        <ChevronDown className="size-4 -rotate-90 group-data-[state=open]:rotate-0" />
        <Typeset as="strong" className="font-medium wrap-anywhere">
          {first.channel_name ||
            (first.channel_id ? short(first.channel_id) : "未匹配线路")}
        </Typeset>
        <Typeset as="span" variant="caption">
          {members.length} 个成员
        </Typeset>
        {open > 0 && <Badge variant="destructive">{open} 个成员熔断中</Badge>}
        <Typeset as="span" className="ml-auto text-xs">
          出站{" "}
          {count(
            first.channel_id
              ? attempts?.filter((a) => a.channel_id === first.channel_id)
                  .length
              : undefined,
          )}{" "}
          次
        </Typeset>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="divide-y">
          {members.map((m) => {
            const e = m.entry;
            const percent = e?.share == null ? null : e.share * 100;
            const state = !m.eligible
              ? "核验失效"
              : !e
                ? "未试算"
                : e.status === "standby"
                  ? "备用"
                  : e.status === "excluded"
                    ? "排除"
                    : e.status === "selected" || m.firstChoice
                      ? "首选"
                      : "候选";
            return (
              <div
                key={m.member_id}
                className="grid grid-cols-2 items-center gap-3 px-4 py-3 tabular-nums lg:grid-cols-[1.5fr_1fr_1fr_1fr_1.4fr_0.7fr]"
              >
                <div className="col-span-2 min-w-0 wrap-anywhere lg:col-span-1">
                  {m.credential_name || short(m.credential_id ?? m.member_id)}{" "}
                  <Badge variant="outline">{state}</Badge>
                  <Typeset as="div" variant="caption" className="mt-1">
                    {m.upstream_id} · 优先级 {m.priority} · 权重 {m.preference}
                  </Typeset>
                </div>
                <div>
                  <Typeset as="small" className="block text-muted-foreground">
                    空闲并发
                  </Typeset>
                  {count(e?.freeSlots)} / {count(m.max_concurrency)}
                </div>
                <div>
                  <Typeset as="small" className="block text-muted-foreground">
                    分钟剩余
                  </Typeset>
                  {count(e?.remainingRequests)} / {count(m.rpm_limit)}
                </div>
                <div
                  className={
                    e?.binding === "circuit_open" ? "text-destructive" : ""
                  }
                >
                  {binding[e?.binding ?? ""] ?? "—"}
                  <Typeset as="small" className="block text-muted-foreground">
                    额度组 {short(e?.group)}
                  </Typeset>
                </div>
                <div>
                  <Typeset as="span" variant="caption">
                    预计份额{" "}
                  </Typeset>
                  {percent == null ? "—" : percent.toFixed(1) + "%"}
                  {percent != null && (
                    <Progress
                      aria-label="预计份额"
                      aria-valuenow={percent}
                      value={percent}
                      className="mt-2"
                    />
                  )}
                </div>
                <div className="lg:text-right">
                  <Typeset as="small" className="block text-muted-foreground">
                    出站
                  </Typeset>
                  {count(
                    attempts?.filter((a) => a.member_release_id === m.member_id)
                      .length,
                  )}{" "}
                  次
                </div>
              </div>
            );
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ServiceRouting({
  actorID,
  id,
}: {
  actorID: string;
  id: string;
}) {
  const [selected, setSelected] = useState<API.GatewayTrafficRow>();
  const scope = [actorID, getSessionGeneration(), id];
  const directory = useSWR(["routing-directory", ...scope], () =>
    getGatewayDirectory({ id }),
  );
  const data = directory.error ? undefined : directory.data;
  const service = data?.service;
  const settings = data && currentSettings(data);
  const issue = settings && validatePolicy(settings, data?.reviewed ?? []);
  const command =
    settings && service?.enabled && !issue && service.capability === "chat"
      ? commandFor(settings, service)
      : null;
  const preview = useSWR(
    command ? ["routing-preview", ...scope, command] : null,
    () => previewGatewayPolicy(command!),
    { revalidateOnFocus: false },
  );
  const traffic = useSWR(
    service?.code ? ["routing-traffic", ...scope, service.code] : null,
    () =>
      listGatewayTraffic({ model: service?.code, window: "1h", limit: 100 }),
  );
  const runtime = useSWR(["routing-runtime", ...scope], () =>
    inspectGateway({}),
  );
  const queries = [directory, preview, traffic, runtime];
  function refresh() {
    for (const q of queries) void q.mutate();
  }
  const decision = !command || preview.error ? undefined : preview.data;
  const lines = pool(data ?? {}, decision);
  const rows =
    traffic.error || !traffic.data
      ? undefined
      : (traffic.data.items ?? []).filter((r) => r.model_id === id);
  const attempts = rows?.flatMap((r) => r.attempts ?? []);
  const summary = traffic.error ? undefined : traffic.data?.summary;
  const switches = rows?.filter((r) => (r.attempts?.length ?? 0) > 1);
  const p = runtime.error ? undefined : runtime.data?.protection;
  return (
    <div className="admin-page">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/admin/ai-gateway/groups">
            <ArrowLeft />
            路由组列表
          </Link>
        </Button>
        <Typeset
          as="h1"
          className="mr-auto text-lg font-semibold wrap-anywhere"
        >
          {service?.code}
        </Typeset>
        <Button
          variant="outline"
          size="sm"
          disabled={queries.some((q) => q.isValidating)}
          onClick={refresh}
        >
          <RefreshCw />
          刷新
        </Button>
        {service?.primary_member_id && service.capability === "chat" && (
          <Button size="sm" asChild>
            <Link
              href={"/admin/ai-gateway/services?panel=policies&service=" + id}
            >
              <Route />
              配置策略
            </Link>
          </Button>
        )}
      </div>
      {queries.some((q) => q.error) && (
        <Retry title="部分数据读取失败，缺失项显示为 —" action={refresh} />
      )}
      {directory.isLoading && <Typeset>正在读取路由组成员…</Typeset>}
      {service && (
        <div className="space-y-5 text-sm">
          <Facts
            items={[
              ["负载均衡", strategy(service.strategy)],
              ["最大尝试", count(service.max_attempts)],
              ["近 1 小时请求", count(summary?.requests)],
              ["多次尝试", count(summary?.rerouted)],
              ["待核对", count(summary?.uncertain)],
            ]}
          />
          <section className="space-y-3">
            <Typeset as="h2" className="text-base font-medium">
              路由组成员{" "}
              <Typeset as="span" variant="caption" className="font-normal">
                {" "}
                · {lines.size - Number(lines.has("unknown"))} 条线路
                {lines.has("unknown") ? " · 含未匹配成员" : ""} ·{" "}
                {count(settings?.members.length)} 个成员
              </Typeset>
            </Typeset>
            <Typeset variant="caption">
              {!service.enabled
                ? "服务已停用"
                : issue ||
                  (preview.isLoading
                    ? "正在试算…"
                    : decision
                      ? "分配试算 " +
                        stamp(decision.observedAt) +
                        " · 同组共用额度"
                      : "暂无分配试算")}{" "}
              · 近 1 小时取最近 {count(rows?.length)} 条请求，出站含重试
            </Typeset>
            {Array.from(lines, ([key, members]) => (
              <Line key={key} members={members} attempts={attempts} />
            ))}
            <Typeset variant="caption">
              实例熔断策略 ·{" "}
              {p?.windowMs != null &&
              p.resetMs != null &&
              p.minimumSamples != null &&
              p.errorPercent != null ? (
                <>
                  {p.windowMs / 1000} 秒窗口 · 最少 {p.minimumSamples} 次样本 ·
                  错误阈值 {p.errorPercent}% · {p.resetMs / 1000} 秒后允许探测
                </>
              ) : (
                "暂无数据"
              )}
            </Typeset>
          </section>
          <section>
            <div className="flex items-center justify-between border-b pb-2">
              <Typeset as="h2" className="text-base font-medium">
                故障切换与重试
              </Typeset>
              <Button size="sm" variant="ghost" asChild>
                <Link href={trafficHref({ model: service.code, window: "1h" })}>
                  全部请求
                  <ChevronRight />
                </Link>
              </Button>
            </div>
            {!switches?.length && (
              <Typeset className="py-4 text-muted-foreground">
                {rows ? "样本内无多次尝试" : "暂无请求样本"}
              </Typeset>
            )}
            {switches?.slice(0, 5).map((r) => (
              <Button
                variant="ghost"
                type="button"
                key={r.id}
                className="h-auto w-full flex-wrap justify-start gap-3 rounded-none border-b px-0 py-3 text-left whitespace-normal hover:bg-muted/50"
                onClick={() => setSelected(r)}
              >
                <Typeset as="span" className="text-muted-foreground">
                  {stamp(r.created_at)} · {short(r.id)}
                </Typeset>
                <Badge variant="outline">{attemptLabel(r)}</Badge>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {r.attempts
                    ?.map((a) =>
                      [
                        a.channel_name,
                        data?.reviewed?.find(
                          (m) => m.member_id === a.member_release_id,
                        )?.credential_name || short(a.credential_id),
                        reason(a),
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    )
                    .join(" → ")}
                </span>
                <Status value={r.state} />
                <ChevronRight className="size-4" />
              </Button>
            ))}
          </section>
        </div>
      )}
      {selected && (
        <RequestDetails
          actorID={actorID}
          item={selected}
          close={() => setSelected(undefined)}
        />
      )}
    </div>
  );
}
