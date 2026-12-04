"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import useSWR from "swr";
import { getAdminCreditFlow } from "@/api/aiGateway";
import { CreditMovementList } from "./credit-movement-list";
import { CreditRecipientPicker } from "./credit-recipient-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Loading,
  Metric,
  Panel,
  ReadState,
} from "@/components/insights/shared";
import { RequestError, getSessionGeneration } from "@/lib/request";

const Trend = dynamic(
  () => import("./credit-flow-chart").then((m) => m.default),
  {
    loading: () => <Skeleton className="h-56" />,
  },
);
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
}: {
  actorID: string;
  onError: (cause: unknown) => void;
  revision: number;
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
          <CreditMovementList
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
