"use client";
import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  ListTree,
  RefreshCw,
  Route,
  Users,
} from "lucide-react";
import { inspectGateway, listGatewayServices } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ChoiceFilter, QueryBar } from "@/components/governance/query-controls";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useListPage } from "@/components/layout/use-list-page";
import { DataTable } from "@/components/layout/data-table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ButtonGroup } from "@/components/ui/button-group";
import { IconAction } from "@/components/ui/icon-action";
import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetContent,
  SheetDescription,
} from "@/components/ui/sheet";
import { ServiceRouting } from "./service-routing";
import { GatewayConsumers } from "./consumers";
import { reason } from "./request-trail";
import { GatewayPolicyEditor } from "./policy";
import { DiagnosticsPanel, RuntimeSummary, readyState } from "./diagnostics";
import { type GatewaySearch, trafficHref } from "./navigation";
import {
  ValueList,
  stamp,
  short,
  ModelName,
  modelNames,
  count,
  strategy,
  Retry,
} from "./presentation";

const states = {
  disabled: "已停用",
  unconfigured: "待配置",
  unknown: "待核验",
  empty: "无可用成员",
  partial: "部分可用",
  backup: "仅备用可用",
  ready: "配置有效",
  external: "独立执行链路",
} as const;
export function configuration(s: API.GatewayService): keyof typeof states {
  if (!s.enabled) return "disabled";
  if (!s.primary_member_id) return "unconfigured";
  if (s.capability !== "chat") return "external";
  if (s.eligible_members == null || s.members == null) return "unknown";
  if (!s.eligible_members) return "empty";
  if (
    s.available_priority != null &&
    s.preferred_priority != null &&
    s.available_priority > s.preferred_priority
  )
    return "backup";
  return s.eligible_members < s.members ? "partial" : "ready";
}
export function recentOutcome(s: API.GatewayService) {
  if (!s.primary_member_id) return "—";
  if (!s.sample_at) return "暂无样本";
  if (!s.sample_fresh) return "样本已过期";
  return observedOutcome(s);
}
function observedOutcome(s: API.GatewayService) {
  if (!s.sample_result) return "—";
  if (s.sample_result === "receipt") return "已获回执";
  if (s.sample_result === "delivery_failed") return "交付失败";
  return reason({ failure_code: s.sample_failure, state: s.sample_result });
}
function lines(s: API.GatewayService) {
  return s.members == null
    ? "—"
    : count(s.eligible_members) + " / " + count(s.members);
}
function policy(s: API.GatewayService) {
  return s.capability === "chat" && s.primary_member_id
    ? s.configured
      ? strategy(s.strategy)
      : "默认单路"
    : "—";
}
function shortcut(s: API.GatewayService) {
  return "/admin/ai-gateway/services?panel=policies&service=" + s.model_id;
}
function ServiceDetails({
  service: s,
  runtime,
}: {
  service: API.GatewayService;
  runtime?: API.GatewayInspection;
}) {
  const state = configuration(s);
  const guidance: Record<keyof typeof states, string> = {
    disabled: "检查模型开关和停用原因。现有请求仍按原单核对。",
    unconfigured: "请先完成模型、线路与价格配置。",
    unknown: "请检查当前成员配置和核验记录。",
    empty: "核对凭据、可用模型、核价有效期和额度组。检查通过前不分配新请求。",
    partial: "部分成员的核验已失效，检查变更的凭据和额度配置，并预览剩余线路。",
    backup:
      "首选优先级没有有效成员。新请求仅能尝试已批准的备用线路，请核对首选账号的状态与核验有效期。",
    ready:
      "配置核验通过。实时额度、冷却和入口保护仍可能影响请求，请试算分配或查看实际请求。",
    external: "查看任务及用量记录。此能力未接入文本号池策略。",
  };
  return (
    <div className="space-y-5">
      <ValueList
        items={[
          ["模型", s.name],
          ["逻辑标识", s.code],
          ["能力", modelNames[s.capability ?? ""] ?? s.capability],
          ["服务 ID", short(s.model_id)],
          ["驱动", s.driver],
          ["配置", states[state]],
          ["采样时间", stamp(s.sampled_at, true)],
        ]}
      />
      <p className="text-sm text-muted-foreground">{guidance[state]}</p>
      <section className="space-y-3 border-t pt-4">
        <h3 className="font-medium">最近一次执行</h3>
        <ValueList
          items={[
            ["近 5 分钟", recentOutcome(s)],
            ["最近一次结果", observedOutcome(s)],
            ["记录时间", stamp(s.sample_at, true)],
            ["最近核验", stamp(s.latest_verification, true)],
            ["有效成员最早到期", stamp(s.earliest_expiry, true)],
            [
              "首选 / 可用优先级",
              s.preferred_priority == null
                ? "—"
                : count(s.preferred_priority) +
                  " / " +
                  count(s.available_priority),
            ],
          ]}
        />
        <p className="text-xs text-muted-foreground">
          样本取自当前服务最近一次已记录的结果，超过 5
          分钟标为过期。目录核验只确认接入范围。
        </p>
        {s.sample_request ? (
          <Button asChild variant="link" className="h-auto p-0">
            <Link href={trafficHref({ request_id: s.sample_request })}>
              核对样本 {short(s.sample_request)}
              <ArrowUpRight />
            </Link>
          </Button>
        ) : null}
      </section>
      <section className="space-y-3 border-t pt-4">
        <h3 className="font-medium">接入与影响</h3>
        <ValueList
          items={[
            ["当前实例", runtime ? readyState(runtime) : "采样不可用"],
            ["未过期授权", count(s.active_grants)],
            ["有效成员 / 总数", lines(s)],
            ["配置并发上限", count(s.slots)],
            ["配置每分钟请求", count(s.rpm)],
            ["策略", policy(s)],
            ["进行中业务单", count(s.active)],
            ["待核对", count(s.uncertain)],
            ["5 分钟新单", count(s.recent_requests)],
            ["其中已结算", count(s.settled)],
            ["窗口内最近一单", stamp(s.last_request, true)],
          ]}
        />
        <p className="text-xs text-muted-foreground">
          上限按额度组去重。业务单和执行槽位分开计数，实时排队数据暂未采集。
        </p>
      </section>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <Link href={trafficHref({ model: s.code })}>
            查看请求
            <ArrowUpRight />
          </Link>
        </Button>
        {s.primary_member_id && s.capability === "chat" ? (
          <Button asChild>
            <Link href={shortcut(s)}>查看策略</Link>
          </Button>
        ) : (
          <Button asChild>
            <Link href="/admin/ai-gateway/models">管理模型</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

export function GatewayServices({
  actorID,
  health,
  query,
}: {
  actorID: string;
  health: boolean;
  query: GatewaySearch;
}) {
  const gen = getSessionGeneration();
  const services = useSWR(
    ["gateway-services", actorID, gen],
    () => listGatewayServices(),
    { refreshInterval: health ? 10000 : 0 },
  );
  const inspection = useSWR(
    health ? ["gateway-inspect", actorID, gen] : null,
    () => inspectGateway({}),
    { refreshInterval: 10000 },
  );
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | undefined>(
    !health && query.panel === "policies" ? query.service : undefined,
  );
  const { ref, compact } = useCompactTable(850);
  const all = services.data ?? [];
  const filtered = all.filter(
    (s) =>
      (!status || configuration(s) === status) &&
      [s.code, s.name, s.capability, modelNames[s.capability ?? ""]].some((v) =>
        v?.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  const { rows, pagination, resetPage } = useListPage(filtered);
  const focused = all.find((s) => s.model_id === selected);
  const refresh = () => {
    void services.mutate();
    if (health) void inspection.mutate();
  };
  if (!health && query.panel === "consumers")
    return (
      <GatewayConsumers
        actorID={actorID}
        services={all}
        service={query.service}
        loadError={Boolean(services.error)}
        retry={refresh}
      />
    );
  if (!health && query.service && !query.panel)
    return (
      <ServiceRouting
        key={query.service}
        actorID={actorID}
        id={query.service}
      />
    );
  return (
    <div className="admin-page" ref={ref}>
      <h1 className="sr-only">{health ? "运行与诊断" : "服务与调用方"}</h1>
      <PageActionToolbar
        label="AI 服务工具栏"
        filters={
          <QueryBar
            label="筛选服务"
            search={{
              label: "搜索模型名称、标识或能力",
              value: search,
              onApply: (v) => {
                setSearch(v);
                resetPage();
              },
            }}
            onReset={
              search || status
                ? () => {
                    setSearch("");
                    setStatus("");
                    resetPage();
                  }
                : undefined
            }
          >
            <ChoiceFilter
              label="配置状态"
              options={[
                ["", "全部配置"],
                ...(Object.entries(states) as [string, string][]),
              ]}
              value={status}
              onChange={(v) => {
                setStatus(v);
                resetPage();
              }}
            />
          </QueryBar>
        }
      >
        <ButtonGroup aria-label="服务操作">
          {!health ? (
            <IconAction
              label="管理调用方"
              href="/admin/ai-gateway/services?panel=consumers"
              variant="outline"
              icon={Users}
            />
          ) : null}
          {health && inspection.data ? (
            <DiagnosticsPanel actorID={actorID} data={inspection.data} />
          ) : null}
          <IconAction
            label="刷新服务"
            icon={RefreshCw}
            variant="outline"
            onClick={refresh}
            disabled={services.isValidating || inspection.isValidating}
          />
        </ButtonGroup>
      </PageActionToolbar>
      {health && inspection.data ? (
        <RuntimeSummary
          data={inspection.data}
          stale={Boolean(inspection.error)}
        />
      ) : health && inspection.error ? (
        <Retry
          title="无法读取网关实时状态，仍可查看服务目录"
          action={refresh}
        />
      ) : null}
      {services.error && !services.data ? (
        <Retry title="服务目录加载失败" action={refresh} />
      ) : (
        <>
          {services.error ? (
            <p className="text-sm text-destructive" role="alert">
              服务目录更新失败，当前显示上次的记录。
            </p>
          ) : null}
          {selected && !focused && services.data ? (
            <p className="text-sm text-muted-foreground" role="status">
              所选服务已不在目录中。
            </p>
          ) : null}
          <DataTable
            fixed={compact}
            label={health ? "服务运行情况" : "已配置的服务"}
            data={rows}
            loading={services.isLoading}
            emptyTitle={
              search || status ? "没有符合条件的服务" : "暂未配置服务"
            }
            getRowId={(s) => s.model_id ?? ""}
            columnVisibility={{
              members: !compact,
              traffic: !compact,
              detail: !compact,
              outcome: health && !compact,
              extra: !compact,
            }}
            columns={[
              {
                id: "model",
                header: "服务模型",
                cell: ({ row: { original: s } }) => (
                  <div className="max-w-64">
                    <ModelName
                      code={s.code}
                      caption={
                        compact
                          ? [
                              states[configuration(s)],
                              health ? recentOutcome(s) : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : [
                              modelNames[s.capability ?? ""] ?? s.capability,
                              s.name === s.code ? null : s.name,
                            ]
                              .filter(Boolean)
                              .join(" · ")
                      }
                    />
                    {s.primary_member_id && s.capability === "chat" && (
                      <Link
                        className="inline-flex items-center gap-1 text-xs underline-offset-4 hover:underline"
                        href={
                          "/admin/ai-gateway/services?service=" + s.model_id
                        }
                      >
                        线路与号池 <ArrowUpRight className="size-3" />
                      </Link>
                    )}
                  </div>
                ),
              },
              {
                id: "detail",
                header: "配置状态",
                cell: ({ row: { original: s } }) => (
                  <Badge
                    variant={
                      configuration(s) === "empty" ? "destructive" : "outline"
                    }
                  >
                    {states[configuration(s)]}
                  </Badge>
                ),
              },
              {
                id: "outcome",
                header: "最近结果",
                cell: ({ row: { original: s } }) => recentOutcome(s),
              },
              {
                id: "members",
                header: "有效成员 / 总数",
                cell: ({ row: { original: s } }) => lines(s),
              },
              {
                id: "traffic",
                header: health ? "新单 · 5 分钟" : "生效策略",
                cell: ({ row: { original: s } }) =>
                  health ? count(s.recent_requests) : policy(s),
              },
              {
                id: "extra",
                header: health ? "进行中" : "并发上限",
                cell: ({ row: { original: s } }) =>
                  count(health ? s.active : s.slots),
              },
              {
                id: "active",
                header: health ? "待核对" : "授权数",
                meta: {
                  align: "right",
                  headClassName: compact ? "w-16" : undefined,
                },
                cell: ({ row: { original: s } }) =>
                  count(health ? s.uncertain : s.active_grants),
              },
              {
                id: "actions",
                header: "操作",
                meta: {
                  align: "right",
                  headClassName: compact
                    ? health
                      ? "w-14"
                      : "w-24"
                    : undefined,
                },
                cell: ({ row: { original: s } }) => (
                  <div className="flex justify-end">
                    {health ? (
                      <IconAction
                        icon={Activity}
                        label={"诊断 " + s.code}
                        onClick={() => setSelected(s.model_id)}
                      />
                    ) : (
                      <>
                        {s.primary_member_id && s.capability === "chat" ? (
                          <>
                            <IconAction
                              label={"管理 " + s.code + " 的调用方"}
                              href={
                                "/admin/ai-gateway/services?panel=consumers&service=" +
                                s.model_id
                              }
                              icon={Users}
                            />
                            <IconAction
                              label={"配置 " + s.code + " 的路由策略"}
                              icon={Route}
                              onClick={() => setSelected(s.model_id)}
                            />
                          </>
                        ) : (
                          <IconAction
                            label="前往模型管理"
                            href="/admin/ai-gateway/models"
                            icon={ArrowUpRight}
                          />
                        )}
                      </>
                    )}
                    {!compact ? (
                      <IconAction
                        icon={ListTree}
                        label={"查看 " + s.code + " 的请求"}
                        href={trafficHref({ model: s.code })}
                      />
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
          <ListPagination label="服务分页" {...pagination} compact={compact} />
        </>
      )}
      {selected && focused ? (
        <Sheet
          open
          onOpenChange={(v) => {
            if (!v) setSelected(undefined);
          }}
        >
          <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>{health ? "服务诊断" : "号池与路由策略"}</SheetTitle>
              <SheetDescription className="wrap-anywhere">
                {focused.code} · {short(focused.model_id)}
              </SheetDescription>
            </SheetHeader>
            <div className="min-w-0 px-4 pb-6">
              {health ? (
                <ServiceDetails
                  service={focused}
                  runtime={inspection.error ? undefined : inspection.data}
                />
              ) : (
                <GatewayPolicyEditor
                  key={focused.model_id}
                  actorID={actorID}
                  serviceID={selected}
                  onSave={() => void services.mutate()}
                />
              )}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}
