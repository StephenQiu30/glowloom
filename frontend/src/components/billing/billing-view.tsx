import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import {
  ArrowRight,
  Sparkles,
  BadgeCheck,
  CreditCard,
  RefreshCw,
} from "lucide-react";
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

import { Skeleton } from "@/components/ui/skeleton";
import { BillingBalanceChart, balanceColors } from "./billing-balance-chart";
import { billingSections, type BillingSection } from "./billing-sections";
import { WalletExportButton } from "./wallet-export-button";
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
    <Card
      className={
        wallet?.history_available
          ? "grid min-w-0 grow gap-0 py-0 lg:grid-cols-[minmax(21rem,2fr)_3fr]"
          : "min-w-0 grow py-0"
      }
    >
      <div className="flex min-w-0 flex-col gap-5 bg-linear-to-br from-chart-2/10 via-card to-card py-5">
        <CardContent className="space-y-6 sm:p-3 sm:px-7 lg:space-y-8">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <Typeset
                as="h2"
                variant="label"
                className="flex items-center gap-2"
              >
                <Sparkles aria-hidden className="size-4 text-chart-2" />
                {member
                  ? wallet.history_available
                    ? "团队可用积分"
                    : "我可用的积分"
                  : walletMetrics.available.label}
              </Typeset>
              {loading ? (
                <Skeleton className="h-10 w-24" />
              ) : (
                <Typeset
                  as="div"
                  className="text-4xl font-semibold tracking-tight wrap-anywhere tabular-nums sm:text-5xl"
                  aria-label={
                    wallet?.general_credits == null
                      ? "可用积分暂不可查询"
                      : undefined
                  }
                >
                  {formatCredits(wallet?.general_credits)}
                </Typeset>
              )}
              <Typeset variant="caption" role="status">
                {wallet ? payerLabel(wallet.payer) : status}
              </Typeset>
              {retry}
            </div>
            {!member && wallet && <BillingBalanceChart segments={segments} />}
          </div>
          <div className="min-w-0 border-t pt-4">
            {!member && (
              <Typeset as="h2" className="sr-only">
                余额构成
              </Typeset>
            )}
            <dl className="grid gap-4 lg:gap-6">
              {[
                ...(member ? [] : [walletMetrics.restricted]),
                walletMetrics.held,
                walletMetrics.spent,
              ].map(({ key, label }) => (
                <div
                  key={key}
                  className={
                    key === "redeemed_today"
                      ? "flex items-center justify-between gap-3 border-t pt-4"
                      : "flex items-center justify-between gap-3"
                  }
                >
                  <Typeset
                    as="dt"
                    variant="muted"
                    className="flex items-center gap-2"
                  >
                    {!member && key !== "redeemed_today" && (
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: balanceColors[key] }}
                      />
                    )}
                    {label}
                  </Typeset>
                  <Typeset
                    as="dd"
                    className="text-lg font-semibold wrap-anywhere tabular-nums"
                    aria-label={
                      !loading && wallet?.[key] == null
                        ? label + "暂不可查询"
                        : undefined
                    }
                  >
                    {loading ? (
                      <Skeleton className="h-6 w-12" />
                    ) : (
                      formatCredits(wallet?.[key])
                    )}
                  </Typeset>
                </div>
              ))}
            </dl>
          </div>
        </CardContent>
        {!member && wallet?.history_available && (
          <div className="hidden space-y-2 px-7 lg:block">
            <Typeset as="h2" variant="label">
              预占会重复扣费吗？
            </Typeset>
            <Typeset variant="muted" className="leading-relaxed">
              冻结的积分只是暂时预留。结算时只扣实际用量，剩余部分会解除预占。核对消费时，看流水中的「实扣」即可。
            </Typeset>
          </div>
        )}
        {member && (
          <div className="space-y-3 border-t pt-5">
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
          </div>
        )}
        {wallet?.history_available && (
          <div className="mt-auto px-4 sm:px-7">
            <WalletExportButton />
          </div>
        )}
      </div>
      {wallet?.history_available && (
        <BillingTransactions wallet={wallet} preview />
      )}
    </Card>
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
    <PageLayout
      screen="billing"
      className={section === "overview" ? "flex flex-col" : undefined}
    >
      <section className="flex min-w-0 grow flex-col gap-(--layout-gap)">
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
