"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ExternalLink, Eye } from "lucide-react";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import type { GatewayPreset } from "@/lib/ai-service-admin";
import {
  capabilityLabel,
  mediaTariffSummary,
  money,
  SetupSelectField,
} from "./admin-fields";
import { AiServiceTable } from "./admin-table";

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
  presets,
  toolbarActions,
}: {
  presets: GatewayPreset[];
  toolbarActions: ReactNode;
}) {
  const [provider, setProvider] = useState("all");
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
        <SetupSelectField
          label="供应商"
          options={[["all", "全部供应商"], ...names]}
          value={provider}
          onValueChange={setProvider}
        />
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
              <span key="supplier" className="flex items-center gap-2">
                <ProviderLogo adapterKey={preset.adapter} iconOnly />
                {preset.provider}
              </span>,
              <span key="service" className="font-medium">
                {preset.name}
              </span>,
              <span key="id" className="text-muted-foreground">
                {preset.upstream}
              </span>,
              capabilityLabel(preset.capability),
              rates.length > 1 ? "查看费率" : (rates[0] ?? "—"),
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
                <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>{preset.name}</DialogTitle>
                    <DialogDescription className="wrap-anywhere">
                      {preset.provider} · {preset.upstream}
                    </DialogDescription>
                  </DialogHeader>
                  <div className="flex flex-col gap-2 text-sm">
                    <h3 className="font-medium">官方费率</h3>
                    {rates.length ? (
                      <ul className="flex flex-col gap-1 text-muted-foreground">
                        {rates.map((rate, index) => (
                          <li key={`${index}:${rate}`}>{rate}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-muted-foreground">暂无官方费率</p>
                    )}
                    {preset.official_price_observed_on && (
                      <p className="text-muted-foreground">
                        核对日期 {preset.official_price_observed_on}
                      </p>
                    )}
                    {source && (
                      <Button asChild variant="link" className="w-fit px-0">
                        <a href={source} target="_blank" rel="noreferrer">
                          供应商价目
                          <ExternalLink data-icon="inline-end" />
                        </a>
                      </Button>
                    )}
                  </div>
                  <Button asChild variant="secondary" className="w-fit">
                    <Link
                      href={`/providers?provider=${encodeURIComponent(preset.adapter)}`}
                    >
                      前往接入渠道
                    </Link>
                  </Button>
                </DialogContent>
              </Dialog>,
            ],
          };
        })}
    />
  );
}
