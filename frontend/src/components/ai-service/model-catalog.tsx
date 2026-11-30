"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Eye } from "lucide-react";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { providerLabel } from "@/components/providers/provider-label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  modelPreset,
  type AiServiceConfiguration,
} from "@/lib/ai-service-admin";
import { AiServiceAction } from "./admin-action";
import { capabilityLabel, priceSummary } from "./admin-fields";
import { AiServiceTable } from "./admin-table";

const categories = [
  ["all", "全部能力"],
  ["image", "图片"],
  ["video", "视频"],
  ["audio", "音频"],
  ["text", "文本"],
] as const;

export function ModelCatalog({
  configuration,
  toolbarActions,
}: {
  configuration: AiServiceConfiguration;
  toolbarActions: ReactNode;
}) {
  const [category, setCategory] = useState("all");
  const activeCredentials = new Set(
    configuration.credentials
      .filter(({ state }) => state === "active")
      .map(({ id }) => id),
  );
  const models = new Map(
    configuration.models.map((row) => [row.model.id, row]),
  );
  const providerNames = new Map(
    configuration.model_presets?.map(({ adapter, provider }) => [
      adapter,
      provider,
    ]),
  );
  const accounts = new Map<string, Set<string>>();
  for (const {
    route,
    provider_key,
    pending_onboarding,
  } of configuration.routes) {
    if (pending_onboarding) continue;
    const provider = provider_key || "custom";
    const ids = accounts.get(provider) ?? new Set<string>();
    ids.add(route.supplier);
    accounts.set(provider, ids);
  }

  const rows = configuration.routes.flatMap((row) => {
    const { route, provider_key, pending_onboarding } = row;
    const product = models.get(route.model_id);
    if (!product || product.draft || pending_onboarding) return [];

    const { model } = product;
    const capability = model.capability ?? "text.generate";
    if (category !== "all" && !capability.startsWith(`${category}.`)) return [];

    const preset = modelPreset(
      configuration.model_presets,
      model,
      provider_key,
      route.upstream_model,
    );
    const name =
      preset && model.name === preset.upstream ? preset.name : model.name;
    const provider = provider_key || "custom";
    const supplier = providerNames.get(provider) ?? providerLabel(provider);
    const channel =
      (accounts.get(provider)?.size ?? 0) > 1
        ? `${supplier} · ${route.group}`
        : supplier;
    const available =
      product.enabled && row.enabled && activeCredentials.has(route.credential);
    const status = available ? "可用" : "不可用";

    return [
      {
        id:
          route.id ??
          JSON.stringify([model.id, route.credential, route.upstream_model]),
        label: name,
        terms: [model.name, route.upstream_model, channel, route.group],
        status,
        cells: [
          <span key="name" className="flex items-center gap-2 font-medium">
            <ProviderLogo adapterKey={provider_key} iconOnly />
            {name}
          </span>,
          <span key="sku" className="text-muted-foreground">
            {route.upstream_model}
          </span>,
          capabilityLabel(capability),
          <Link
            key="channel"
            href={`/providers?provider=${encodeURIComponent(provider)}#channel-${route.supplier}`}
            className="text-primary underline-offset-4 hover:underline"
          >
            {channel}
          </Link>,
          priceSummary(model.price, model.protocol),
          <Badge key="status" variant={available ? "secondary" : "outline"}>
            {status}
          </Badge>,
          <AiServiceAction
            key="detail"
            label={available ? "配置售价" : "查看型号"}
            icon={Eye}
            href={`/models/${model.id}`}
          />,
        ],
      },
    ];
  });

  return (
    <AiServiceTable
      externalFilterKey={category}
      filters={
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger aria-label="模型能力">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>模型能力</SelectLabel>
              {categories.map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      }
      toolbarActions={toolbarActions}
      label="已接入模型"
      columns={[
        "模型",
        "供应商模型 ID",
        "能力",
        "API Key 渠道",
        "销售价",
        "状态",
        "操作",
      ]}
      empty="暂无已接入模型"
      rows={rows}
    />
  );
}
