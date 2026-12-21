"use client";

import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { DataTable } from "@/components/layout/data-table";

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
import { Loading, Panel, ReadState } from "@/components/insights/shared";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import { ContentState } from "@/components/layout/content-state";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { RequestError, getSessionGeneration } from "@/lib/request";

const stages = {
  promotional: "后台发放",
  other: "其他入账",
  purchase: "购买积分入账",
  freeze: "占用",
  settle: "消耗",
  correction: "扣费更正",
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
  const { cursor, current, changePage, reset } = useCursorPage();
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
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
      pageSize,
    ],
    () => {
      const query = {
        days,
        as_of: asOf,
        kind: kind || undefined,
        cursor: cursor || undefined,
        limit: pageSize,
      };
      return personalAccount
        ? listAdminCreditAccountMovements({ ...query, scope_id: scopeID })
        : listAdminCreditMovements({ ...query, scope_id: scopeID });
    },
  );
  return (
    <Panel title="积分流水">
      <PageActionToolbar
        local
        filters={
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
        }
      />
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
        <DataTable
          label="积分流水"
          data={data.items}
          getRowId={(row) => String((row.lot_id ? "lot" : "gateway") + row.id)}
          columns={[
            {
              id: "time",
              header: "北京时间",
              meta: { cellClassName: "whitespace-nowrap" },
              cell: ({ row: { original: row } }) =>
                dateFormat.format(new Date(row.created_at)),
            },
            {
              id: "recipient",
              header: "受款空间",
              cell: ({ row: { original: row } }) => row.recipient,
            },
            {
              id: "stage",
              header: "流转阶段",
              cell: ({ row: { original: row } }) => (
                <>
                  <Badge variant="secondary">
                    {stages[row.kind as keyof typeof stages] ?? row.kind}
                  </Badge>
                </>
              ),
            },
            {
              id: "amount",
              header: "积分",
              meta: {
                headClassName: "text-right",
                cellClassName: "tabular-nums",
              },
              cell: ({ row: { original: row } }) => row.amount,
            },
            {
              id: "evidence",
              header: "原始凭据",
              cell: ({ row: { original: row } }) => (
                <>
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
                </>
              ),
            },
          ]}
        />
      )}
      {data && !error && (
        <ListPagination
          mode="cursor"
          label="积分流水分页"
          current={current}
          pageSize={pageSize}
          itemCount={data.items.length}
          hasNextPage={Boolean(data.next)}
          onPageChange={(page) => changePage(page, data.next)}
          onPageSizeChange={(size) => {
            setPageSize(size);
            reset();
          }}
        />
      )}
    </Panel>
  );
}
