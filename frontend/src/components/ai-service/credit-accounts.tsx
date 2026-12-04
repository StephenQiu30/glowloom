"use client";
import { DataTable } from "@/components/layout/data-table";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import useSWR from "swr";
import { ArrowRight } from "lucide-react";
import { listAdminCreditAccounts } from "@/api/aiGateway";
import { formatCredits } from "@/components/billing/wallet-presentation";
import { Loading, Panel, ReadState } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { ListPagination } from "@/components/layout/list-pagination";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DEFAULT_PAGE_SIZE, paginationRange } from "@/lib/pagination";
import { getSessionGeneration, RequestError } from "@/lib/request";
import { CreditMovementList } from "./credit-movement-list";

const periods = [7, 30, 90];
const defaultPeriod = 30;
type AccountFilter = { query: string; days: number };
const cutoffFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  dateStyle: "short",
  timeStyle: "short",
});

export function CreditAccounts({
  actorID,
  revision,
  actions,
}: {
  actorID: string;
  revision: number;
  actions: ReactNode;
}) {
  const [filter, setFilter] = useState<AccountFilter>({
    query: "",
    days: defaultPeriod,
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
      <PageActionToolbar label="积分管理操作">
        {!denied && (
          <PageToolPanel
            label="筛选用户积分"
            active={Boolean(query) || days !== defaultPeriod}
            inlineWithoutHeader={false}
          >
            {(close) => (
              <CreditAccountFilters
                filter={filter}
                onApply={(next) => {
                  setFilter(next);
                  setPage(1);
                  close();
                }}
              />
            )}
          </PageToolPanel>
        )}
        {actions}
      </PageActionToolbar>
      <Panel
        title="用户积分账户"
        description={
          data && !error
            ? `全部用户 · 截至 ${cutoffFormat.format(new Date(data.as_of))}（北京时间）`
            : undefined
        }
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin/analytics?view=credits">
              积分分析 <ArrowRight data-icon="inline-end" />
            </Link>
          </Button>
        }
      >
        <div className="grid min-w-0 gap-3">
          {denied ? (
            <ReadState error="forbidden" retry={() => void mutate()} />
          ) : error ? (
            <ReadState error="unavailable" retry={() => void mutate()} />
          ) : !data ? (
            <Loading />
          ) : (
            <>
              {data.items.length === 0 ? (
                <ContentState
                  title="暂无匹配的用户积分账户"
                  className="min-h-32"
                />
              ) : (
                <DataTable
                  label="用户积分账户"
                  data={data.items}
                  getRowId={(account) => String(account.user_id)}
                  columns={[
                    {
                      id: "user",
                      header: "用户",
                      meta: { cellClassName: "py-3 whitespace-normal" },
                      cell: ({ row: { original: account } }) => (
                        <>
                          <div className="font-medium wrap-anywhere">
                            {account.label}
                          </div>
                          {account.login && (
                            <div className="text-xs wrap-anywhere text-muted-foreground">
                              {account.login}
                            </div>
                          )}
                        </>
                      ),
                    },
                    {
                      id: "status",
                      header: "状态",
                      cell: ({ row: { original: account } }) => (
                        <Badge variant="outline">
                          {account.deleted
                            ? "已注销"
                            : account.status === "disabled"
                              ? "已停用"
                              : account.scope_id
                                ? "启用"
                                : "未开通"}
                        </Badge>
                      ),
                    },
                    {
                      id: "available",
                      header: "可用积分",
                      meta: {
                        align: "right",
                      },
                      cell: ({ row: { original: account } }) =>
                        formatCredits(
                          account.scope_id ? account.available : undefined,
                        ),
                    },
                    {
                      id: "held",
                      header: "预占积分",
                      meta: {
                        align: "right",
                      },
                      cell: ({ row: { original: account } }) =>
                        formatCredits(
                          account.scope_id ? account.held : undefined,
                        ),
                    },
                    {
                      id: "spent",
                      header: () => <>近 {days} 天实际消耗</>,
                      meta: {
                        align: "right",
                      },
                      cell: ({ row: { original: account } }) =>
                        formatCredits(
                          account.scope_id ? account.spent : undefined,
                        ),
                    },
                    {
                      id: "actions",
                      header: "操作",
                      meta: {
                        align: "right",
                      },
                      cell: ({ row: { original: account } }) =>
                        account.scope_id && (
                          <CreditAccountDetails
                            actorID={actorID}
                            account={account}
                            scopeID={account.scope_id}
                            days={days}
                            asOf={data.as_of}
                          />
                        ),
                    },
                  ]}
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
      </Panel>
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
  const [query, setQuery] = useState(filter.query);
  const [days, setDays] = useState(filter.days);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ query: query.trim(), days });
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="credit-account-search">
            搜索用户积分账户
          </FieldLabel>
          <Input
            id="credit-account-search"
            placeholder="姓名、邮箱或用户编号"
            maxLength={100}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel asChild>
            <span id="credit-account-period">积分消耗时段</span>
          </FieldLabel>
          <ToggleGroup
            type="single"
            value={String(days)}
            aria-labelledby="credit-account-period"
            onValueChange={(value) => {
              if (value) setDays(Number(value));
            }}
          >
            {periods.map((value) => (
              <ToggleGroupItem key={value} value={String(value)}>
                近 {value} 天
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
        <Button type="submit" className="self-end">
          查询
        </Button>
      </FieldGroup>
    </form>
  );
}

function CreditAccountDetails({
  actorID,
  account,
  scopeID,
  days,
  asOf,
}: {
  actorID: string;
  account: API.CreditAccount;
  scopeID: string;
  days: number;
  asOf: string;
}) {
  const [kind, setKind] = useState("");
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setKind("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`查看 ${account.label} 的积分流水`}
        >
          查看流水
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{account.label}的积分流水</DialogTitle>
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
