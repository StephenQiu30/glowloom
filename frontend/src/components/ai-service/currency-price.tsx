"use client";

import { Typeset } from "@/components/ui/typeset";
import { DollarSign, JapaneseYen } from "lucide-react";
import type { TariffSpec } from "./gateway-admin";

export function CurrencyIcon({ currency }: { currency?: string }) {
  const isUSD = (currency ?? "").toUpperCase() === "USD";
  return isUSD ? (
    <DollarSign
      aria-label="USD"
      className="inline-block size-3.5 shrink-0 align-text-bottom text-muted-foreground"
    />
  ) : (
    <JapaneseYen
      aria-label="CNY"
      className="inline-block size-3.5 shrink-0 align-text-bottom text-muted-foreground"
    />
  );
}

function formatNumber(raw?: string): string {
  if (!raw) return "";
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return "";
  return Number(n.toFixed(4)).toString();
}

export function CurrencyAmount({
  currency,
  amount,
}: {
  currency?: string;
  amount: string;
}) {
  return (
    <span className="inline-flex items-center gap-0.5 tabular-nums">
      <CurrencyIcon currency={currency} />
      <span>{amount}</span>
    </span>
  );
}

export function TariffPriceDisplay({
  mode,
  tariff,
  fallback = "待定价",
}: {
  mode?: API.PricingMode;
  tariff?: TariffSpec;
  fallback?: string;
}) {
  if (mode === "free") {
    return <Typeset as="span">免费</Typeset>;
  }
  if (mode === "passthrough") {
    return <Typeset as="span">上游实费透传</Typeset>;
  }
  if (!tariff?.kind) {
    return <span>{fallback}</span>;
  }

  const currency = tariff.currency || "CNY";

  if (tariff.kind === "token") {
    const inp = formatNumber(tariff.input_per_million);
    const out = formatNumber(tariff.output_per_million);
    const hasIn = Number(inp) > 0;
    const hasOut = Number(out) > 0;
    if (!hasIn && !hasOut) {
      return <span>{fallback}</span>;
    }
    if (!hasOut) {
      return (
        <span className="inline-flex flex-wrap items-center gap-1 tabular-nums">
          <CurrencyAmount currency={currency} amount={inp} />
          <Typeset as="span">/ 1M Token</Typeset>
        </span>
      );
    }
    return (
      <span className="inline-flex flex-wrap items-center gap-1 tabular-nums">
        <Typeset as="span">输入</Typeset>
        <CurrencyAmount currency={currency} amount={inp || "0"} />
        <span className="text-muted-foreground/60">/</span>
        <Typeset as="span">输出</Typeset>
        <CurrencyAmount currency={currency} amount={out} />
        <Typeset as="span">(1M)</Typeset>
      </span>
    );
  }

  const firstOption = tariff.option_prices
    ? Object.values(tariff.option_prices).find((v) => Number(v) > 0)
    : undefined;
  const unit =
    formatNumber(tariff.base_unit_price) || formatNumber(firstOption);
  if (!unit || Number(unit) <= 0) {
    return <span>{fallback}</span>;
  }
  const unitLabel =
    tariff.kind === "per_image"
      ? "张"
      : tariff.kind === "per_second"
        ? "秒"
        : "次";

  return (
    <span className="inline-flex items-center gap-1 tabular-nums">
      <CurrencyAmount currency={currency} amount={unit} />
      <span>/ {unitLabel}</span>
    </span>
  );
}
