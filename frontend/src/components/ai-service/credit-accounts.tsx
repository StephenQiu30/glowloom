"use client";
import { Typeset } from "@/components/ui/typeset";
import { CreditPeriod, DEFAULT_CREDIT_DAYS } from "./credit-period";
import { QueryBar } from "@/components/governance/query-controls";
import { DataTable } from "@/components/layout/data-table";

import { useId, useState, type ReactNode } from "react";
import useSWR from "swr";
import { useIsMobile } from "@/hooks/use-mobile";
import { Eye } from "lucide-react";
import { listAdminCreditAccounts } from "@/api/aiGateway";
import { formatCredits } from "@/components/billing/wallet-presentation";
import { Loading, ReadState } from "@/components/insights/shared";
import { ListPagination } from "@/components/layout/list-pagination";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { DEFAULT_PAGE_SIZE, paginationRange } from "@/lib/pagination";
import { getSessionGeneration, RequestError } from "@/lib/request";
import { CreditMovementList } from "./credit-movement-list";

type AccountFilter = { query: string; days: number };
const generatedLogin = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function accountState(account: API.CreditAccount) {
  if (account.deleted) return "已注销";
  if (account.status === "disabled") return "已停用";
  return account.scope_id ? "启用" : "未开通";
}

export function CreditAccounts({
  actorID,
  revision,
  actions,
}: {
  actorID: string;
  revision: number;
  actions: ReactNode;
}) {
  const mobile = useIsMobile();
  const [details, setDetails] = useState<{
    scopeID: string;
    label: string;
    asOf: string;
  }>();
  const triggerID = useId();
  const [filter, setFilter] = useState<AccountFilter>({
    query: "",
    days: DEFAULT_CREDIT_DAYS,
  });
  const { days, query } = filter;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const { data, error, mutate } = useSWR(
    [
      "platform-credit-accounts",
      actorID,
      getSessionGeneration(),
      revision,
      days,
      query,
      page,
      pageSize,
    ],
    () =>
      listAdminCreditAccounts({
        days,
        q: query || undefined,
        page,
        limit: pageSize,
      }),
    { shouldRetryOnError: false },
  );

  if (data && !error) {
    const actual = paginationRange(data.total, page, pageSize).page;
    if (actual !== page) setPage(actual);
  }

  const denied =
    error instanceof RequestError && [401, 403].includes(error.status);

  return (
    <>
      <PageActionToolbar
        label="积分管理操作"
        filters={
          !denied && (
            <CreditAccountFilters
              filter={filter}
              onApply={(next) => {
                setFilter(next);
                setPage(1);
              }}
            />
          )
        }
      >
        {actions}
      </PageActionToolbar>
      <div className="grid min-w-0 gap-3">
        {denied ? (
          <ReadState error="forbidden" retry={() => void mutate()} />
        ) : error ? (
          <ReadState error="unavailable" retry={() => void mutate()} />
        ) : !data ? (
          <Loading />
        ) : (
          <>
            <DataTable
              label="用户积分账户"
              fixed={mobile}
              columnVisibility={{
                status: !mobile,
                held: !mobile,
                spent: !mobile,
              }}
              emptyTitle="暂无匹配的用户积分账户"
              data={data.items}
              getRowId={(account) => String(account.user_id)}
              columns={[
                {
                  id: "user",
                  header: "用户",
                  meta: { cellClassName: "py-3 whitespace-normal" },
                  cell: ({ row: { original: account } }) => (
                    <>
                      <Typeset
                        as="div"
                        className="font-medium wrap-anywhere"
                        title={account.login || account.label}
                      >
                        {account.label}
                      </Typeset>
                      {account.login &&
                        account.login !== account.label &&
                        !generatedLogin.test(account.login) && (
                          <Typeset
                            as="div"
                            variant="caption"
                            className="max-md:truncate md:wrap-anywhere"
                            title={account.login}
                          >
                            {account.login}
                          </Typeset>
                        )}
                      {mobile && (
                        <Badge variant="outline">{accountState(account)}</Badge>
                      )}
                    </>
                  ),
                },
                {
                  id: "status",
                  header: "状态",
                  cell: ({ row: { original: account } }) => (
                    <Badge variant="outline">{accountState(account)}</Badge>
                  ),
                },
                {
                  id: "available",
                  header: "可用积分",
                  meta: {
                    align: "right",
                    cellClassName:
                      "tabular-nums max-md:wrap-anywhere max-md:whitespace-normal",
                  },
                  cell: ({ row: { original: account } }) => (
                    <>
                      {formatCredits(
                        account.scope_id ? account.available : undefined,
                      )}
                      {mobile && account.scope_id && (
                        <div className="text-xs text-muted-foreground">
                          <Typeset as="div">
                            预占 {formatCredits(account.held)}
                          </Typeset>
                          <Typeset as="div">
                            {days} 天消耗 {formatCredits(account.spent)}
                          </Typeset>
                        </div>
                      )}
                    </>
                  ),
                },
                {
                  id: "held",
                  header: "预占积分",
                  meta: { align: "right" },
                  cell: ({ row: { original: account } }) =>
                    formatCredits(account.scope_id ? account.held : undefined),
                },
                {
                  id: "spent",
                  header: `近 ${days} 天消耗`,
                  meta: {
                    align: "right",
                  },
                  cell: ({ row: { original: account } }) =>
                    formatCredits(account.scope_id ? account.spent : undefined),
                },
                {
                  id: "actions",
                  header: "操作",
                  meta: {
                    align: "right",
                    headClassName: "max-md:w-14",
                  },
                  cell: ({ row: { original: account } }) =>
                    account.scope_id && (
                      <Button
                        id={`${triggerID}-${account.scope_id}`}
                        variant="ghost"
                        size="icon"
                        title="查看积分流水"
                        aria-label={`查看 ${account.label} 的积分流水`}
                        onClick={() => {
                          if (account.scope_id)
                            setDetails({
                              scopeID: account.scope_id,
                              label: account.label,
                              asOf: data.as_of,
                            });
                        }}
                      >
                        <Eye />
                      </Button>
                    ),
                },
              ]}
            />
            {details && (
              <CreditAccountDetails
                actorID={actorID}
                {...details}
                days={days}
                onClose={() => setDetails(undefined)}
                restoreFocus={() =>
                  document
                    .getElementById(`${triggerID}-${details.scopeID}`)
                    ?.focus()
                }
              />
            )}
            <ListPagination
              label="用户积分账户分页"
              total={data.total}
              current={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPage(1);
                setPageSize(size);
              }}
            />
          </>
        )}
      </div>
    </>
  );
}

function CreditAccountFilters({
  filter,
  onApply,
}: {
  filter: AccountFilter;
  onApply: (filter: AccountFilter) => void;
}) {
  const { query, days } = filter;
  return (
    <QueryBar
      label="积分账户筛选"
      search={{
        label: "搜索用户积分账户",
        placeholder: "姓名、邮箱或用户编号",
        value: query,
        maxLength: 100,
        onApply: (query) => onApply({ ...filter, query }),
      }}
      calendar={
        <CreditPeriod
          label="积分消耗时段"
          days={days}
          onChange={(days) => onApply({ ...filter, days })}
        />
      }
      onReset={
        query || days !== DEFAULT_CREDIT_DAYS
          ? () => onApply({ query: "", days: DEFAULT_CREDIT_DAYS })
          : undefined
      }
    />
  );
}

function CreditAccountDetails({
  actorID,
  label,
  scopeID,
  days,
  asOf,
  onClose,
  restoreFocus,
}: {
  actorID: string;
  label: string;
  scopeID: string;
  days: number;
  asOf: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [kind, setKind] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{label}的积分流水</DialogTitle>
          <DialogDescription>
            个人空间 · 近 {days} 天 · 北京时间
          </DialogDescription>
        </DialogHeader>
        <CreditMovementList
          key={`${asOf}/${days}/${kind}`}
          personalAccount
          actorID={actorID}
          days={days}
          asOf={asOf}
          scopeID={scopeID}
          kind={kind}
          setKind={setKind}
        />
      </DialogContent>
    </Dialog>
  );
}
