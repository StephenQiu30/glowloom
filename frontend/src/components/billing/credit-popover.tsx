"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, RefreshCw, Sparkle } from "lucide-react";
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
  spendableCredits,
  memberLimit,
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
    return (
      <Typeset role="status">{walletStatus(wallet, false, error)}</Typeset>
    );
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
        <Typeset className="font-medium">
          {wallet.member ? "我可用的积分" : walletMetrics.available.label}
        </Typeset>
        <Typeset variant="caption">{payerLabel(wallet.payer)}</Typeset>
      </div>
      <Typeset className="text-2xl font-semibold wrap-anywhere tabular-nums">
        {formatCredits(spendableCredits(wallet))}
      </Typeset>
      <Separator />
      <dl className="grid gap-1.5">
        {wallet.member ? (
          <>
            <div className="flex justify-between gap-3">
              <dt>累计已用</dt>
              <dd>{formatCredits(wallet.member.spent)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>我的预占</dt>
              <dd>{formatCredits(wallet.member.held)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>累计上限</dt>
              <dd>{memberLimit(wallet.member)}</dd>
            </div>
            {wallet.member.paused && (
              <Typeset as="div" className="text-muted-foreground">
                已暂停消费
              </Typeset>
            )}
          </>
        ) : (
          secondary.map(({ key, label }) => (
            <div key={key} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 text-right wrap-anywhere tabular-nums">
                {formatCredits(wallet[key])}
              </dd>
            </div>
          ))
        )}
      </dl>
    </div>
  );
}

export function CreditPopover({
  canvasScopeID,
  canNavigate = true,
}: {
  canvasScopeID: string;
  canNavigate?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const {
    data: wallet,
    isLoading,
    error,
    mutate,
  } = useCreditWallet(undefined, true, undefined, canvasScopeID);
  const available = wallet?.enabled ? spendableCredits(wallet) : undefined;
  const billingLink = (previewOnly = false) => (
    <div className="flex flex-col gap-3">
      <Separator />
      <div className="flex justify-end">
        <Button asChild variant="secondary" size="sm">
          <Link
            href={billingSections.overview.href}
            tabIndex={previewOnly ? -1 : undefined}
            onClick={() => {
              setOpen(false);
              setPreview(false);
            }}
          >
            积分与账单 <ArrowRight data-icon="inline-end" />
          </Link>
        </Button>
      </div>
    </div>
  );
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
              size="sm"
              data-size="toolbar"
              aria-label="积分余额"
              className="canvas-toolbar-button tabular-nums"
            >
              <Sparkle aria-hidden="true" data-icon="inline-start" />
              <Typeset as="span" className="max-w-20 truncate max-md:hidden">
                {formatCredits(available)}
              </Typeset>
            </Button>
          </PopoverTrigger>
        </HoverCardTrigger>
        <HoverCardContent
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          className="grid w-72 max-w-[calc(100vw-32px)] gap-3 p-4"
          aria-hidden="true"
        >
          <CreditWalletSummary
            wallet={wallet}
            isLoading={isLoading}
            error={error}
          />
          {canNavigate && billingLink(true)}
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
          {canNavigate ? (
            billingLink()
          ) : (
            <div className="flex flex-col gap-3">
              <Separator />
              <Typeset variant="caption">画布同步完成后可前往账单。</Typeset>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </HoverCard>
  );
}
