"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { ExternalLink, Eye } from "lucide-react";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogContent,
} from "@/components/ui/dialog";

import {
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/controls/workspace-select";
import type {
  AiServiceConfiguration,
  GatewayPreset,
} from "@/lib/ai-service-admin";
import { capabilityLabel, mediaTariffSummary, money } from "./admin-fields";
import { AiServiceTable } from "./admin-table";
import { setupProviders } from "./onboarding-catalog";

function officialRates(preset: GatewayPreset) {
  if (preset.rates.length) return preset.rates;
  if (!preset.currency) return [];
  if (preset.media_tariff)
    return [mediaTariffSummary(preset.media_tariff, preset.currency)];
  if (preset.token_price) {
    const { input, output } = preset.token_price;
    return [
      `输入 ${money(input, preset.currency)} · 输出 ${money(output, preset.currency)} / 百万 Token`,
    ];
  }
  if (preset.request_micros !== null) {
    const unit = preset.price_unit === "per_image" ? "张" : "次";
    return [`${money(preset.request_micros, preset.currency)} / ${unit}`];
  }
  return [];
}

export function SupplierCatalog({
  configuration,
  scope,
  toolbarActions,
  onOnboard,
}: {
  configuration: AiServiceConfiguration;
  scope?: string;
  toolbarActions: ReactNode;
  onOnboard: (preset: GatewayPreset) => void;
}) {
  const [provider, setProvider] = useState("all");
  const presetToOpen = useRef<string | undefined>(undefined);
  const presets = configuration.model_presets ?? [];
  const onboardable = new Set(
    setupProviders(configuration, scope).flatMap(({ models }) =>
      models.flatMap(({ preset }) => (preset ? [preset.key] : [])),
    ),
  );
  const names = new Map(
    presets.map(({ adapter, provider }) => [adapter, provider]),
  );

  return (
    <AiServiceTable
      label="供应商服务"
      columns={["供应商", "服务", "供应商模型 ID", "能力", "官方费率", "操作"]}
      empty="暂无供应商服务"
      externalFilterKey={provider}
      filters={
        <Select value={provider} onValueChange={setProvider}>
          <SelectTrigger aria-label="供应商">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">全部供应商</SelectItem>
              {[...names].map(([key, name]) => (
                <SelectItem value={key} key={key}>
                  {name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      }
      toolbarActions={toolbarActions}
      rows={presets
        .filter(({ adapter }) => provider === "all" || adapter === provider)
        .map((preset) => {
          const rates = officialRates(preset);
          const source = preset.price_source_url?.startsWith("https://")
            ? preset.price_source_url
            : undefined;
          return {
            id: preset.key,
            label: preset.name,
            terms: [preset.provider, preset.upstream],
            cells: [
              <ItemTitle key="supplier">
                <ProviderLogo adapterKey={preset.adapter} iconOnly />
                {preset.provider}
              </ItemTitle>,
              <ItemTitle key="service">{preset.name}</ItemTitle>,
              <ItemDescription
                key="id"
                className="line-clamp-none wrap-anywhere"
              >
                {preset.upstream}
              </ItemDescription>,
              capabilityLabel(preset.capability),
              rates.length > 1 ? (
                <div
                  key="rates"
                  className="grid gap-1 wrap-anywhere whitespace-normal"
                >
                  {rates.map((rate, index) => (
                    <span key={index}>{rate}</span>
                  ))}
                </div>
              ) : (
                (rates[0] ?? "—")
              ),
              <Dialog key="details">
                <DialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`查看 ${preset.name}`}
                  >
                    <Eye />
                  </Button>
                </DialogTrigger>
                <DialogContent
                  className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
                  onCloseAutoFocus={() => {
                    if (presetToOpen.current !== preset.key) return;
                    presetToOpen.current = undefined;
                    queueMicrotask(() => onOnboard(preset));
                  }}
                >
                  <DialogHeader>
                    <DialogTitle>{preset.name}</DialogTitle>
                    <DialogDescription className="wrap-anywhere">
                      {preset.provider} · {preset.upstream}
                    </DialogDescription>
                  </DialogHeader>
                  <ItemContent>
                    <ItemTitle role="heading" aria-level={3}>
                      官方费率
                    </ItemTitle>
                    {rates.length ? (
                      <ItemGroup aria-label="官方费率" className="gap-1">
                        {rates.map((rate, index) => (
                          <ItemContent key={`${index}:${rate}`} role="listitem">
                            <ItemDescription className="line-clamp-none">
                              {rate}
                            </ItemDescription>
                          </ItemContent>
                        ))}
                      </ItemGroup>
                    ) : (
                      <ItemDescription>暂无官方费率</ItemDescription>
                    )}
                    {preset.official_price_observed_on && (
                      <ItemDescription>
                        核对日期 {preset.official_price_observed_on}
                      </ItemDescription>
                    )}
                    {source && (
                      <Button asChild variant="link" className="w-fit px-0">
                        <a href={source} target="_blank" rel="noreferrer">
                          供应商价目
                          <ExternalLink data-icon="inline-end" />
                        </a>
                      </Button>
                    )}
                  </ItemContent>
                  {onboardable.has(preset.key) ? (
                    <DialogClose asChild>
                      <Button
                        variant="secondary"
                        className="w-fit"
                        onClick={() => {
                          presetToOpen.current = preset.key;
                        }}
                      >
                        接入此预设
                      </Button>
                    </DialogClose>
                  ) : (
                    <Button asChild variant="secondary" className="w-fit">
                      <Link
                        href={`/admin/providers?provider=${encodeURIComponent(preset.adapter)}`}
                      >
                        前往接入渠道
                      </Link>
                    </Button>
                  )}
                </DialogContent>
              </Dialog>,
            ],
          };
        })}
    />
  );
}
