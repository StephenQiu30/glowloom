"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { getAdminCreditFlow, listAdminCreditMovements } from "@/api/aiGateway";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";

import { CreditRecipientPicker } from "./credit-recipient-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Loading,
  Metric,
  Panel,
  ReadState,
} from "@/components/insights/shared";
import { ListPagination } from "@/components/layout/list-pagination";
import { ContentState } from "@/components/layout/content-state";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { RequestError, getSessionGeneration } from "@/lib/request";

const Trend = dynamic(
  () => import("./credit-flow-chart").then((m) => m.default),
  {
    loading: () => <Skeleton className="h-56" />,
  },
);
const stages = {
  promotional: "后台发放",
  other: "其他入账",
  purchase: "购买积分入账",
  freeze: "占用",
  settle: "消耗",
  release: "释放",
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function CreditFlow({
  actorID,
  onError,
  revision,
  hideHeatmapLink = false,
}: {
  actorID: string;
  onError: (cause: unknown) => void;
  revision: number;
  hideHeatmapLink?: boolean;
}) {
  const [days, setDays] = useState(30);
  const [scope, setScope] = useState<API.CreditRecipient>();
  const [filterScope, setFilterScope] = useState(false);
  const [kind, setKind] = useState("");
  const { data, error, mutate } = useSWR(
    [
      "credit-flow",
      actorID,
      getSessionGeneration(),
      revision,
      days,
      scope?.scope_id,
    ],
    () => getAdminCreditFlow({ days, scope_id: scope?.scope_id }),
    { onError },
  );
  const total = (
    key: "promotional" | "frozen" | "other" | "spent" | "released",
  ) =>
    data?.days
      .reduce((sum, row) => sum + BigInt(row[key]), BigInt(0))
      .toLocaleString("zh-CN");
  return (
    <section className="grid min-w-0 gap-5" aria-label="积分流转">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">积分流转</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-expanded={filterScope}
            onClick={() => setFilterScope((v) => !v)}
          >
            {scope?.label || "全部空间"}
          </Button>
          <ToggleGroup
            aria-label="积分统计时段"
            type="single"
            value={String(days)}
            onValueChange={(v) => {
              if (v) setDays(Number(v));
            }}
          >
            {[7, 30, 90].map((n) => (
              <ToggleGroupItem key={n} value={String(n)}>
                近 {n} 天
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {!hideHeatmapLink && (
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/analytics?view=credits">积分热力图与分析</Link>
            </Button>
          )}
        </div>
      </div>
      {filterScope && (
        <div className="grid max-w-sm gap-2">
          <CreditRecipientPicker
            value={scope}
            disabled={false}
            onSelect={(v) => {
              setScope(v);
              if (v) setFilterScope(false);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setScope(undefined);
              setFilterScope(false);
            }}
          >
            查看全部空间
          </Button>
        </div>
      )}
      {error ? (
        <ReadState
          error={
            error instanceof RequestError && [401, 403].includes(error.status)
              ? "forbidden"
              : "unavailable"
          }
          retry={() => void mutate()}
        />
      ) : !data ? (
        <Loading />
      ) : !data.finance ? (
        <Panel
          title="发放趋势"
          description="当前权限可查看后台发放。余额、消费及购买明细需取得所选范围的财务权限。"
        >
          <p className="mb-3 font-medium">
            期间已发放 {total("promotional")} 积分
          </p>
          <Trend days={data.days} view="promotional" />
        </Panel>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            账本截至 {dateFormat.format(new Date(data.as_of))}（北京时间）
          </p>
          <div className="insights-metrics">
            <Metric label="当前可用积分" value={data.available} />
            <Metric label="当前占用积分" value={data.held} />
            <Metric label="期间实际消耗" value={total("spent")!} />
          </div>
          <Panel
            title="积分流转趋势"
            description="按北京时间统计。任务先占用额度，结算时扣除实际消耗，剩余额度释放回可用余额。"
          >
            <Trend days={data.days} />
            <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
              {(
                [
                  ["promotional", "后台发放"],
                  ["other", "其他入账"],
                  ["frozen", "占用"],
                  ["spent", "消耗"],
                  ["released", "释放"],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-medium tabular-nums">{total(key)}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          <Panel
            title="充值与购买积分"
            description="已入账数量来自权益账本的购买批次。"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <strong className="text-lg tabular-nums">
                  {data.purchased}
                </strong>{" "}
                积分{" "}
                <span className="text-muted-foreground">
                  · {data.purchase_entries} 笔
                </span>
              </div>
              <Badge variant="secondary">自助充值待开放</Badge>
            </div>
            <Trend days={data.days} view="purchased" />
            {data.purchase_entries > 0 && (
              <Button
                size="sm"
                variant="link"
                onClick={() => setKind("purchase")}
              >
                查看购买流水
              </Button>
            )}
          </Panel>
          <MovementList
            key={[days, kind, data.as_of, scope?.scope_id].join("/")}
            actorID={actorID}
            days={days}
            asOf={data.as_of}
            scopeID={scope?.scope_id}
            kind={kind}
            setKind={setKind}
          />
        </>
      )}
    </section>
  );
}

function MovementList({
  actorID,
  days,
  asOf,
  scopeID,
  kind,
  setKind,
}: {
  actorID: string;
  days: number;
  asOf: string;
  scopeID?: string;
  kind: string;
  setKind: (v: string) => void;
}) {
  const [cursors, setCursors] = useState([""]);
  const current = cursors.length,
    cursor = cursors[current - 1];
  const { data, error, mutate } = useSWR(
    [
      "credit-movements",
      actorID,
      getSessionGeneration(),
      asOf,
      scopeID,
      days,
      kind,
      cursor,
    ],
    () =>
      listAdminCreditMovements({
        days,
        as_of: asOf,
        scope_id: scopeID,
        kind: kind || undefined,
        cursor: cursor || undefined,
        limit: DEFAULT_PAGE_SIZE,
      }),
  );
  return (
    <Panel title="积分流水">
      <NativeSelect
        aria-label="筛选积分阶段"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
      >
        <NativeSelectOption value="">全部阶段</NativeSelectOption>
        {Object.entries(stages).map(([key, label]) => (
          <NativeSelectOption key={key} value={key}>
            {label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {error ? (
        <ReadState error="unavailable" retry={() => void mutate()} />
      ) : !data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <ContentState title="所选时段暂无匹配流水" className="min-h-32" />
      ) : (
        <>
          <Table aria-label="积分流水" className="mt-3">
            <TableHeader>
              <TableRow>
                {["北京时间", "受款空间", "流转阶段", "积分", "原始凭据"].map(
                  (c) => (
                    <TableHead key={c}>{c}</TableHead>
                  ),
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((row) => (
                <TableRow key={(row.lot_id ? "lot" : "gateway") + row.id}>
                  <TableCell className="whitespace-nowrap">
                    {dateFormat.format(new Date(row.created_at))}
                  </TableCell>
                  <TableCell>{row.recipient}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">
                      {stages[row.kind as keyof typeof stages] ?? row.kind}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{row.amount}</TableCell>
                  <TableCell>
                    <Collapsible>
                      <CollapsibleTrigger asChild>
                        <Button size="sm" variant="link">
                          {row.order_id
                            ? "发放单"
                            : row.request_id
                              ? "任务"
                              : row.lot_id
                                ? "购买批次"
                                : "入账记录"}
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <dl className="grid gap-1 py-2 text-xs">
                          <dt>流水号</dt>
                          <dd>{row.id}</dd>
                          {(row.order_id || row.request_id || row.lot_id) && (
                            <>
                              <dt>关联编号</dt>
                              <dd>
                                {row.order_id ?? row.request_id ?? row.lot_id}
                              </dd>
                            </>
                          )}
                          <dt>空间编号</dt>
                          <dd>{row.scope_id}</dd>
                        </dl>
                      </CollapsibleContent>
                    </Collapsible>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
      {data && !error && (
        <ListPagination
          mode="cursor"
          label="积分流水分页"
          current={current}
          pageSize={DEFAULT_PAGE_SIZE}
          itemCount={data.items.length}
          hasNextPage={Boolean(data.next)}
          onPageChange={(n) => {
            if (n < current) setCursors((c) => c.slice(0, -1));
            else if (data.next) setCursors((c) => [...c, data.next!]);
          }}
        />
      )}
    </Panel>
  );
}
