"use client";

import { Typeset } from "@/components/ui/typeset";
import dynamic from "next/dynamic";
import { useState } from "react";
import useSWR from "swr";
import { getAdminCreditFlow } from "@/api/aiGateway";
import { CreditMovementList } from "./credit-movement-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
    loading: () => <Skeleton className="h-56 w-full rounded-xl" />,
  },
);
export function CreditFlow({
  actorID,
  days,
  selectedScope: scope,
}: {
  selectedScope?: API.CreditRecipient;
  actorID: string;
  days: number;
}) {
  const [kind, setKind] = useState("");
  const { data, error, mutate } = useSWR(
    ["credit-flow", actorID, getSessionGeneration(), days, scope?.scope_id],
    () => getAdminCreditFlow({ days, scope_id: scope?.scope_id }),
  );
  const total = (
    key: "promotional" | "frozen" | "other" | "spent" | "released",
  ) =>
    data?.days
      .reduce((sum, row) => sum + BigInt(row[key]), BigInt(0))
      .toLocaleString("zh-CN");
  return (
    <section className="grid min-w-0 gap-5" aria-label="积分流转">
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
          description="余额、消费和购买明细需要财务权限。"
        >
          <Typeset className="mb-3 font-medium">
            近 {days} 天已发放 {total("promotional")} 积分
          </Typeset>
          <Trend days={data.days} view="promotional" />
        </Panel>
      ) : (
        <>
          <div className="insights-metrics">
            <Metric label="当前可用积分" value={data.available} />
            <Metric label="当前占用积分" value={data.held} />
            <Metric label="期间实际消耗" value={total("spent")!} />
          </div>
          <Panel title={`近 ${days} 天积分流转`}>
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
          <Panel title="充值与购买积分">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <Typeset as="strong" className="text-lg tabular-nums">
                  {data.purchased}
                </Typeset>{" "}
                积分{" "}
                <Typeset as="span" className="text-muted-foreground">
                  · {data.purchase_entries} 笔
                </Typeset>
              </div>
              <Badge variant="secondary">自助充值待开放</Badge>
            </div>
            <Trend days={data.days} view="purchased" />
            {data.purchase_entries > 0 && (
              <Button
                size="sm"
                variant="ghost"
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
