"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  listAdminCreditAccountMovements,
  listAdminCreditMovements,
} from "@/api/aiGateway";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Loading, Panel, ReadState } from "@/components/insights/shared";
import { ListPagination } from "@/components/layout/list-pagination";
import { ContentState } from "@/components/layout/content-state";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { RequestError, getSessionGeneration } from "@/lib/request";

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

export function CreditMovementList({
  actorID,
  days,
  asOf,
  scopeID,
  personalAccount,
  kind,
  setKind,
}: {
  actorID: string;
  days: number;
  asOf: string;
  kind: string;
  setKind: (v: string) => void;
} & (
  | { personalAccount: true; scopeID: string }
  | { personalAccount?: false; scopeID?: string }
)) {
  const [cursors, setCursors] = useState([""]);
  const current = cursors.length,
    cursor = cursors[current - 1];
  const { data, error, mutate } = useSWR(
    [
      "credit-movements",
      Boolean(personalAccount),
      actorID,
      getSessionGeneration(),
      asOf,
      scopeID,
      days,
      kind,
      cursor,
    ],
    () => {
      const query = {
        days,
        as_of: asOf,
        kind: kind || undefined,
        cursor: cursor || undefined,
        limit: DEFAULT_PAGE_SIZE,
      };
      return personalAccount
        ? listAdminCreditAccountMovements({ ...query, scope_id: scopeID })
        : listAdminCreditMovements({ ...query, scope_id: scopeID });
    },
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
