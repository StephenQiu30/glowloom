"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Coins, RefreshCw, Sparkle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { billingSections } from "./billing-sections";
import { useCreditWallet } from "./use-credit-wallet";
import {
  formatCredits,
  payerLabel,
  walletMetrics,
  walletStatus,
} from "./wallet-presentation";

export function CreditWalletSummary({
  wallet,
  isLoading,
  error,
}: {
  wallet?: API.WalletView;
  isLoading: boolean;
  error: unknown;
}) {
  if (isLoading) {
    return (
      <div role="status" aria-label="正在读取积分" className="grid gap-2">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-7 w-24" />
      </div>
    );
  }
  if (!wallet?.enabled)
    return <p role="status">{walletStatus(wallet, false, error)}</p>;
  const secondary = [
    walletMetrics.held,
    walletMetrics.spent,
    ...(Number(wallet.restricted_credits) > 0
      ? [walletMetrics.restricted]
      : []),
  ];
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <p className="font-medium">{walletMetrics.available.label}</p>
        <p className="text-xs text-muted-foreground">
          {payerLabel(wallet.payer)}
        </p>
      </div>
      <p className="text-2xl font-semibold wrap-anywhere tabular-nums">
        {formatCredits(wallet.general_credits)}
      </p>
      <Separator />
      <dl className="grid gap-1.5">
        {secondary.map(({ key, label }) => (
          <div key={key} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-right wrap-anywhere tabular-nums">
              {formatCredits(wallet[key])}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function CreditPopover({
  navigation = false,
  showBalance = false,
  canvasScopeID,
  canNavigate = true,
}: {
  navigation?: boolean;
  showBalance?: boolean;
  canvasScopeID?: string;
  canNavigate?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const {
    data: wallet,
    isLoading,
    error,
    mutate,
  } = useCreditWallet(
    undefined,
    open || preview || showBalance,
    undefined,
    canvasScopeID,
  );
  const Icon = navigation || canvasScopeID ? Sparkle : Coins;
  const available = wallet?.enabled ? wallet.general_credits : undefined;
  return (
    <HoverCard
      openDelay={250}
      closeDelay={150}
      open={preview && !open}
      onOpenChange={(next) => setPreview(next && !open)}
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setPreview(false);
        }}
      >
        <HoverCardTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size={canvasScopeID || navigation ? "sm" : "default"}
              data-size={canvasScopeID || navigation ? "toolbar" : undefined}
              aria-label="积分余额"
              className={
                canvasScopeID
                  ? "canvas-toolbar-button tabular-nums"
                  : navigation
                    ? "product-credit-action tabular-nums max-md:h-11 max-md:w-11 max-md:px-0 md:min-w-[4.75rem] md:justify-center"
                    : "max-[359px]:hidden max-md:size-11 max-md:p-0"
              }
            >
              <Icon aria-hidden="true" data-icon="inline-start" />
              <span className="max-w-20 truncate max-md:hidden">
                {showBalance ? formatCredits(available) : "积分"}
              </span>
            </Button>
          </PopoverTrigger>
        </HoverCardTrigger>
        <HoverCardContent
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          className="w-72 max-w-[calc(100vw-32px)] p-4"
          aria-hidden="true"
        >
          <CreditWalletSummary
            wallet={wallet}
            isLoading={isLoading}
            error={error}
          />
        </HoverCardContent>
        <PopoverContent
          align="end"
          side="bottom"
          sideOffset={8}
          collisionPadding={16}
          className="max-w-[calc(100vw-32px)] gap-3 p-4"
          aria-label="积分余额"
        >
          <CreditWalletSummary
            wallet={wallet}
            isLoading={isLoading}
            error={error}
          />
          {error && !wallet?.enabled && (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => void mutate()}
            >
              <RefreshCw data-icon="inline-start" /> 重新加载
            </Button>
          )}
          <Separator />
          {canNavigate ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="secondary" size="sm">
                <Link
                  href={billingSections.overview.href}
                  onClick={() => setOpen(false)}
                >
                  积分总览 <ArrowRight data-icon="inline-end" />
                </Link>
              </Button>
              {wallet?.history_available && (
                <Button asChild variant="ghost" size="sm">
                  <Link
                    href={billingSections.transactions.href}
                    onClick={() => setOpen(false)}
                  >
                    积分流水
                  </Link>
                </Button>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              画布同步完成后可前往账单。
            </p>
          )}
        </PopoverContent>
      </Popover>
    </HoverCard>
  );
}
