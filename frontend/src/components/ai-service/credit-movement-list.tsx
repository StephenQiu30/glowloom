"use client";

import { Typeset } from "@/components/ui/typeset";
import { ChoiceFilter } from "@/components/governance/query-controls";
import { DataTable } from "@/components/layout/data-table";

import { useState } from "react";
import { ReceiptText } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import useSWR from "swr";
import {
  listAdminCreditAccountMovements,
  listAdminCreditMovements,
} from "@/api/aiGateway";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Panel, ReadState } from "@/components/insights/shared";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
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
  const mobile = useIsMobile();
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
  const stageFilter = (
    <ChoiceFilter
      label="筛选积分阶段"
      title={mobile ? "阶段" : "流转阶段"}
      compact
      value={kind}
      onChange={(value) => {
        reset();
        setKind(value);
      }}
      options={[["", "全部阶段"], ...Object.entries(stages)]}
    />
  );
  const content = (
    <div className="grid min-w-0 gap-3">
      {error ? stageFilter : null}
      {error ? (
        <ReadState
          error={
            error instanceof RequestError && [401, 403].includes(error.status)
              ? "forbidden"
              : "unavailable"
          }
          retry={() => void mutate()}
        />
      ) : (
        <DataTable
          label="积分流水"
          columnVisibility={{ recipient: !mobile }}
          loading={!data}
          data={data?.items ?? []}
          wrapCells
          emptyTitle="所选时段暂无匹配流水"
          getRowId={(row) => String((row.lot_id ? "lot" : "gateway") + row.id)}
          columns={[
            {
              id: "time",
              header: "北京时间",
              meta: { cellClassName: "tabular-nums wrap-normal" },
              cell: ({ row: { original: row } }) => (
                <>
                  <time dateTime={row.created_at}>
                    {dateFormat.format(new Date(row.created_at))}
                  </time>
                  {mobile && !personalAccount && (
                    <Typeset
                      as="div"
                      variant="caption"
                      className="wrap-anywhere"
                    >
                      {row.recipient}
                    </Typeset>
                  )}
                </>
              ),
            },
            {
              id: "recipient",
              header: "受款空间",
              cell: ({ row: { original: row } }) => row.recipient,
            },
            {
              id: "stage",
              header: "流转阶段",
              meta: { headerControl: stageFilter },
              cell: ({ row: { original: row } }) => (
                <>
                  <Badge
                    variant="secondary"
                    className="max-md:whitespace-normal"
                  >
                    {stages[row.kind as keyof typeof stages] ?? row.kind}
                  </Badge>
                </>
              ),
            },
            {
              id: "amount",
              header: "积分",
              meta: {
                align: "right",
                cellClassName: "tabular-nums whitespace-nowrap",
              },
              cell: ({ row: { original: row } }) => row.amount,
            },
            {
              id: "evidence",
              header: mobile ? "凭据" : "原始凭据",
              meta: { align: "right" },
              cell: ({ row: { original: row } }) => (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      size={mobile ? "icon" : "sm"}
                      variant="ghost"
                      aria-label={mobile ? `查看原始凭据 ${row.id}` : undefined}
                    >
                      {mobile ? (
                        <ReceiptText />
                      ) : row.order_id ? (
                        "发放单"
                      ) : row.request_id ? (
                        "任务"
                      ) : row.lot_id ? (
                        "购买批次"
                      ) : (
                        "入账记录"
                      )}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    aria-label="原始凭据"
                    collisionPadding={8}
                    className="max-w-[calc(100vw-2rem)]"
                  >
                    <dl className="grid gap-1 text-xs wrap-anywhere">
                      <dt>受款空间</dt>
                      <dd>{row.recipient}</dd>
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
                  </PopoverContent>
                </Popover>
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
    </div>
  );
  return personalAccount ? content : <Panel title="积分流水">{content}</Panel>;
}
