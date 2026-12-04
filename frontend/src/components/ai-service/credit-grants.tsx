"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { ClipboardCheck, Copy } from "lucide-react";
import {
  listAdminCreditOrders,
  issuePendingAiCreditGrant,
  withdrawAiCreditGrant,
} from "@/api/aiGateway";
import useSWR from "swr";
import { Badge } from "@/components/ui/badge";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { DataTable } from "@/components/layout/data-table";
import { SelectionBar } from "@/components/governance/admin-layout";
import { toast } from "@/components/feedback/notification";
import { ListPagination } from "@/components/layout/list-pagination";
import { Loading, ReadState, Panel } from "@/components/insights/shared";
import { DEFAULT_PAGE_SIZE, paginationRange } from "@/lib/pagination";
import { RequestError, getSessionGeneration } from "@/lib/request";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { AiServiceAction } from "./admin-action";
import type { RunMutation } from "./admin-fields";

const OrderChart = dynamic(() =>
  import("./credit-flow-chart").then((m) => m.CreditOrderChart),
);

const orderStates = {
  pending: "待发放",
  issued: "已入账",
  rejected: "已拒绝",
  withdrawn: "已撤回",
} satisfies Record<API.CreditGrantOrder["state"], string>;

export function CreditGrants({
  actorID,
  onError,
  revision,
  busy,
  run,
}: {
  actorID: string;
  onError: (cause: unknown) => void;
  revision: number;
  busy: boolean;
  run: RunMutation;
}) {
  const [state, setState] = useState("");
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [selected, setSelected] = useState<API.CreditGrantOrder[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const { data, error, mutate } = useSWR(
    [
      "credit-orders",
      actorID,
      getSessionGeneration(),
      revision,
      state,
      query,
      page,
      pageSize,
    ],
    () =>
      listAdminCreditOrders({
        state: state || undefined,
        q: query || undefined,
        page,
        limit: pageSize,
      }),
    { onError },
  );
  const [orderID, setOrderID] = useState<string>();
  const order = error
    ? undefined
    : data?.items.find((row) => row.id === orderID);
  if (orderID && (error || (data && !order))) setOrderID(undefined);
  if (data && !error) {
    const bounded = paginationRange(data.total, page, pageSize).page;
    if (bounded !== page) setPage(bounded);
  }
  const visibleSelection = error
    ? []
    : (data?.items || []).filter((row) =>
        selected.some((item) => item.id === row.id),
      );
  const pending = order?.state === "pending";

  async function issue() {
    if (!order || !pending) return;
    const ok = await run(
      () => issuePendingAiCreditGrant({ id: order.id }),
      "赠送积分已到账。",
    );
    if (ok) setOrderID(undefined);
  }

  async function withdraw() {
    if (!order || order.state !== "pending" || order.proposer_id !== actorID)
      return;
    if (
      await run(() => withdrawAiCreditGrant({ id: order.id }), "赠送单已撤回。")
    )
      setOrderID(undefined);
  }

  return (
    <>
      {data && !error && (
        <Panel title="赠送单状态" description="按当前搜索范围统计全部发放单。">
          <OrderChart
            states={Object.entries(orderStates).map(([key, label]) => ({
              label,
              count:
                data.states.find((group) => group.state === key)?.count ?? 0,
            }))}
          />
        </Panel>
      )}
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setQuery(draft.trim());
        }}
      >
        <Input
          ref={search}
          aria-label="搜索发放单"
          placeholder="受款空间、发放单号或凭据"
          maxLength={120}
          value={draft}
          className="max-w-xs"
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button type="submit" variant="outline">
          查询
        </Button>
        <NativeSelect
          aria-label="发放单状态"
          value={state}
          onChange={(e) => {
            setState(e.target.value);
            setPage(1);
          }}
        >
          <NativeSelectOption value="">全部状态</NativeSelectOption>
          {Object.entries(orderStates).map(([k, label]) => (
            <NativeSelectOption value={k} key={k}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </form>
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
      ) : (
        <>
          {visibleSelection.length > 0 && (
            <SelectionBar
              count={visibleSelection.length}
              onClear={() => setSelected([])}
            >
              <AiServiceAction
                label="复制所选条目"
                icon={Copy}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      visibleSelection.map((row) => row.key).join("\n"),
                    );
                    toast.success("已复制业务凭据");
                  } catch {
                    toast.error("无法访问剪贴板");
                  }
                }}
              />
            </SelectionBar>
          )}
          <DataTable
            label="积分赠送单"
            data={data.items}
            emptyTitle="暂无匹配的积分赠送单"
            selection={{
              selected: visibleSelection,
              onChange: setSelected,
              getLabel: (row) => row.key,
              pageLabel: "选择本页赠送单",
              disabled: busy,
            }}
            columns={[
              { accessorKey: "recipient_label", header: "受款空间" },
              {
                accessorKey: "credits",
                header: "积分",
                cell: ({ row }) => row.original.credits.toLocaleString("zh-CN"),
              },
              { accessorKey: "key", header: "业务凭据" },
              {
                accessorKey: "state",
                header: "状态",
                cell: ({ row }) => (
                  <Badge variant="secondary">
                    {orderStates[row.original.state]}
                  </Badge>
                ),
              },
              {
                id: "actions",
                header: "操作",
                cell: ({ row }) => (
                  <AiServiceAction
                    icon={ClipboardCheck}
                    label={
                      row.original.state === "pending"
                        ? "处理赠送单"
                        : "查看赠送单"
                    }
                    disabled={busy}
                    onClick={(e) => {
                      trigger.current = e.currentTarget;
                      setOrderID(row.original.id);
                    }}
                  />
                ),
              },
            ]}
          />
          <ListPagination
            label="发放单分页"
            current={page}
            pageSize={pageSize}
            total={data.total}
            onPageChange={setPage}
            onPageSizeChange={(value) => {
              setSize(value);
              setPage(1);
            }}
          />
        </>
      )}
      <Dialog
        open={Boolean(order)}
        onOpenChange={(open) => {
          if (!open && !busy) setOrderID(undefined);
        }}
      >
        {order && (
          <DialogContent
            className="max-h-[90dvh] overflow-y-auto"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              (trigger.current?.isConnected
                ? trigger.current
                : search.current
              )?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {pending ? "处理积分赠送单" : "积分赠送单"}
              </DialogTitle>
              <DialogDescription>
                {orderStates[order.state]} · {order.credits} 通用积分
              </DialogDescription>
            </DialogHeader>
            <dl className="grid gap-3 text-sm [&_dd]:break-all [&_dt]:text-muted-foreground">
              <div>
                <dt>受款空间</dt>
                <dd>
                  {order.recipient_label} ·{" "}
                  {order.recipient_kind === "team" ? "团队" : "个人"}
                </dd>
                <dd>{order.scope_id}</dd>
              </div>
              <div>
                <dt>业务凭据</dt>
                <dd>{order.key}</dd>
              </div>
              <div>
                <dt>赠送原因</dt>
                <dd>{order.reason}</dd>
              </div>
              <div>
                <dt>发放单号</dt>
                <dd>{order.id}</dd>
              </div>
              <div>
                <dt>提交人 ID</dt>
                <dd>{order.proposer_id}</dd>
              </div>
              <div>
                <dt>提交时间</dt>
                <dd>
                  {new Date(order.created_at).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}
                </dd>
              </div>
              {order.decided_at && (
                <div>
                  <dt>处理时间</dt>
                  <dd>
                    {new Date(order.decided_at).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })}
                  </dd>
                </div>
              )}
              {order.decided_by && (
                <div>
                  <dt>经办人 ID</dt>
                  <dd>{order.decided_by}</dd>
                </div>
              )}
              {order.event_id && (
                <div>
                  <dt>钱包流水号</dt>
                  <dd>{order.event_id}</dd>
                </div>
              )}
            </dl>
            {pending && (
              <DialogFooter>
                {order.proposer_id === actorID && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void withdraw()}
                  >
                    撤回赠送单
                  </Button>
                )}
                <Button disabled={busy} onClick={() => void issue()}>
                  确认发放 {order.credits} 积分
                </Button>
              </DialogFooter>
            )}
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
