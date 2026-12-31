import { Typeset } from "@/components/ui/typeset";
import { MetricValue } from "@/components/motion";
import Link from "next/link";
import { ArrowRight, BadgeCheck, CreditCard, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { ContentState } from "@/components/layout/content-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { BillingBalanceChart, balanceColors } from "./billing-balance-chart";
import { billingSections, type BillingSection } from "./billing-sections";
import { BillingTransactions } from "./billing-transactions";
import {
  formatCredits,
  payerLabel,
  memberLimit,
  walletMetrics,
  walletStatus,
} from "./wallet-presentation";

function BillingOverview({
  wallet,
  loading,
  status,
  retry,
}: {
  wallet?: API.WalletView;
  loading: boolean;
  status: string;
  retry?: ReactNode;
}) {
  const member = wallet?.member;
  const segments = [
    walletMetrics.available,
    walletMetrics.restricted,
    walletMetrics.held,
  ].map(({ key, label }) => ({ key, label, value: wallet?.[key] }));
  return (
    <>
      <div className="grid min-w-0 gap-(--layout-gap) lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>
              <Typeset as="h2">
                {member
                  ? wallet.history_available
                    ? "团队可用积分"
                    : "我可用的积分"
                  : walletMetrics.available.label}
              </Typeset>
            </CardTitle>
            <CardDescription role="status">
              {wallet ? payerLabel(wallet.payer) : status}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-4">
            <div className="flex min-w-0 items-baseline gap-2">
              {loading ? (
                <Skeleton className="h-10 w-24" />
              ) : (
                <span
                  className="text-4xl font-semibold wrap-anywhere tabular-nums"
                  aria-label={
                    wallet?.general_credits == null
                      ? "可用积分暂不可查询"
                      : undefined
                  }
                >
                  <MetricValue value={formatCredits(wallet?.general_credits)} />
                </span>
              )}
              {wallet?.general_credits != null && (
                <Typeset as="span" className="text-muted-foreground">
                  积分
                </Typeset>
              )}
            </div>
            <Separator />
            <dl className="grid grid-cols-2 gap-4">
              {[walletMetrics.held, walletMetrics.spent].map(
                ({ key, label }) => (
                  <div key={key} className="flex min-w-0 flex-col gap-1">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd
                      className="font-medium wrap-anywhere tabular-nums"
                      aria-label={
                        !loading && wallet?.[key] == null
                          ? `${label}暂不可查询`
                          : undefined
                      }
                    >
                      {loading ? (
                        <Skeleton className="h-5 w-12" />
                      ) : (
                        formatCredits(wallet?.[key])
                      )}
                    </dd>
                  </div>
                ),
              )}
            </dl>
            {retry && <div>{retry}</div>}
          </CardContent>
        </Card>
        {member ? (
          <Card>
            <CardHeader>
              <CardTitle>我的团队用量</CardTitle>
              <CardDescription>
                {member.paused ? "已暂停消费" : "累计用量不会自动重置"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-2 gap-4">
                {[
                  ...(wallet.history_available
                    ? [
                        ["我可用的积分", formatCredits(member.available)],
                        ["我的预占", formatCredits(member.held)],
                      ]
                    : []),
                  ["累计已用", formatCredits(member.spent)],
                  ["累计上限", memberLimit(member)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-sm text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>
                <Typeset as="h2">余额构成</Typeset>
              </CardTitle>
              <CardDescription>按积分用途及占用状态</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-1 flex-wrap items-center gap-4">
              {wallet && <BillingBalanceChart segments={segments} />}
              <dl className="flex min-w-0 flex-1 flex-col gap-3">
                {segments.map(({ key, label, value }) => (
                  <div
                    key={key}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3"
                  >
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: balanceColors[key] }}
                        aria-hidden="true"
                      />
                      {label}
                    </dt>
                    <dd className="font-medium tabular-nums">
                      {loading ? (
                        <Skeleton className="h-4 w-10" />
                      ) : (
                        formatCredits(value)
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        )}
      </div>
      {wallet?.history_available && (
        <BillingTransactions wallet={wallet} preview />
      )}
    </>
  );
}

function BillingAvailability({
  section,
}: {
  section: "membership" | "recharge";
}) {
  const membership = section === "membership";
  return (
    <Card>
      <CardContent>
        <ContentState
          icon={membership ? BadgeCheck : CreditCard}
          title={membership ? "会员计划暂未开放" : "在线充值暂未开放"}
          actions={
            <>
              <Button asChild variant="secondary" size="sm">
                <Link href={billingSections.overview.href}>返回积分总览</Link>
              </Button>
              <Button asChild variant="ghost" size="sm">
                <Link href={billingSections.transactions.href}>
                  查看积分流水 <ArrowRight data-icon="inline-end" />
                </Link>
              </Button>
            </>
          }
        />
      </CardContent>
    </Card>
  );
}

export function BillingView({
  section = "overview",
  wallet,
  walletLoading = false,
  walletError,
  onNext,
  onPrevious,
  onRetry,
  page,
  sizeControl,
}: {
  section?: BillingSection;
  wallet?: API.WalletView;
  walletLoading?: boolean;
  walletError?: unknown;
  onNext?: () => void;
  onPrevious?: () => void;
  onRetry?: () => void;
  page?: number;
  sizeControl?: ReactNode;
}) {
  const activeWallet = wallet?.enabled ? wallet : undefined;
  const status = walletStatus(wallet, walletLoading, walletError);
  const retry = Boolean(walletError) && onRetry && (
    <Button type="button" onClick={onRetry} variant="outline" size="sm">
      <RefreshCw data-icon="inline-start" /> 重新加载
    </Button>
  );
  return (
    <PageLayout screen="billing">
      <section className="flex min-w-0 flex-col gap-(--layout-gap)">
        <PageHeader title={billingSections[section].title} hideTitle />
        {section === "overview" ? (
          <BillingOverview
            wallet={activeWallet}
            loading={walletLoading}
            status={status}
            retry={retry}
          />
        ) : section === "transactions" ? (
          activeWallet?.history_available ? (
            <BillingTransactions
              wallet={activeWallet}
              page={page}
              sizeControl={sizeControl}
              onPrevious={onPrevious}
              onNext={onNext}
            />
          ) : (
            <ContentState
              title={activeWallet ? "团队流水仅向所有者和管理员开放" : status}
              state={
                walletLoading ? "loading" : walletError ? "error" : "empty"
              }
              actions={retry}
            />
          )
        ) : (
          <BillingAvailability section={section} />
        )}
      </section>
    </PageLayout>
  );
}
