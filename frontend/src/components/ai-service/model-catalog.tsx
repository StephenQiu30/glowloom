"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Eye, LayoutGrid, List, Search } from "lucide-react";
import { ContentState } from "@/components/layout/content-state";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { providerLabel } from "@/components/providers/provider-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  ItemActions,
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
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Toolbar } from "@/components/ui/toolbar";
import {
  modelPreset,
  type AiServiceConfiguration,
} from "@/lib/ai-service-admin";
import { AiServiceAction } from "./admin-action";
import {
  capabilityLabel,
  modelCapabilityCategories,
  priceSummary,
} from "./admin-fields";
import { AiServiceTable } from "./admin-table";

export function ModelCatalog({
  configuration,
  toolbarActions,
}: {
  configuration: AiServiceConfiguration;
  toolbarActions: ReactNode;
}) {
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [availability, setAvailability] = useState("all");
  const [view, setView] = useState("list");
  const keyword = query.trim().toLowerCase();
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
    const accountName = configuration.supplier_accounts?.find(
      (a) => a.id === route.supplier,
    )?.name;
    const channel =
      accountName ??
      ((accounts.get(provider)?.size ?? 0) > 1
        ? `${supplier} · ${route.group}`
        : supplier);
    const available =
      product.enabled && row.enabled && activeCredentials.has(route.credential);
    if (availability !== "all" && available !== (availability === "available"))
      return [];
    const terms = [
      name,
      model.name,
      route.upstream_model,
      channel,
      route.group,
    ];
    if (keyword && !terms.some((term) => term.toLowerCase().includes(keyword)))
      return [];

    const title = (
      <ItemTitle className="wrap-anywhere">
        <ProviderLogo adapterKey={provider_key} iconOnly />
        {name}
      </ItemTitle>
    );
    const hasIndependentChannel = configuration.routes.some(
      (other) =>
        !other.pending_onboarding &&
        other.enabled &&
        other.route.model_id === route.model_id &&
        other.route.supplier !== route.supplier &&
        other.route.group !== route.group &&
        activeCredentials.has(other.route.credential),
    );
    const channelLink = (
      <ItemContent>
        <Button
          asChild
          variant="link"
          className="h-auto justify-start p-0 whitespace-normal"
        >
          <Link
            href={`/admin/providers?provider=${encodeURIComponent(provider)}#channel-${route.supplier}`}
          >
            {channel}
          </Link>
        </Button>
        {available && !hasIndependentChannel && (
          <ItemDescription>单渠道</ItemDescription>
        )}
      </ItemContent>
    );
    const price = priceSummary(model.price, model.protocol);
    const ability = capabilityLabel(capability);
    const status = (
      <Badge variant={available ? "secondary" : "outline"}>
        {available ? "可用" : "不可用"}
      </Badge>
    );
    const detail = (
      <AiServiceAction
        label={available ? "配置售价" : "查看型号"}
        icon={Eye}
        href={`/admin/models/${model.id}`}
      />
    );

    return [
      {
        id:
          route.id ??
          JSON.stringify([model.id, route.credential, route.upstream_model]),
        label: name,
        modelID: model.id,
        supplierID: route.supplier,
        upstream: route.upstream_model,
        title,
        channelLink,
        price,
        ability,
        badge: status,
        detail,
        cells: [
          title,
          <ItemDescription
            key="upstream"
            className="line-clamp-none wrap-anywhere"
          >
            {route.upstream_model}
          </ItemDescription>,
          ability,
          channelLink,
          price,
          status,
          detail,
        ],
      },
    ];
  });
  const modelCount = new Set(rows.map(({ modelID }) => modelID)).size;
  const channelCount = new Set(rows.map(({ supplierID }) => supplierID)).size;
  const emptyTitle =
    category !== "all" || availability !== "all" || keyword
      ? "没有符合条件的模型"
      : "暂无已接入模型";

  return (
    <AiServiceTable
      externalFilterKey={JSON.stringify([category, availability, keyword])}
      filters={
        <Toolbar className="flex-wrap max-sm:w-full sm:flex-1">
          <InputGroup className="w-72 max-w-full max-md:h-11">
            <InputGroupInput
              type="search"
              aria-label="搜索模型或渠道"
              placeholder="搜索模型、型号 ID 或渠道"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
          </InputGroup>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger aria-label="模型能力">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>模型能力</SelectLabel>
                {modelCapabilityCategories.map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select value={availability} onValueChange={setAvailability}>
            <SelectTrigger aria-label="模型可用状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="available">可用</SelectItem>
                <SelectItem value="unavailable">不可用</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Toolbar>
      }
      toolbarActions={
        <>
          <ToggleGroup
            type="single"
            value={view}
            onValueChange={(value) => {
              if (value) setView(value);
            }}
            aria-label="模型展示方式"
            variant="outline"
            spacing={0}
          >
            <ToggleGroupItem value="grid" aria-label="网格视图">
              <LayoutGrid aria-hidden="true" />
            </ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="列表视图">
              <List aria-hidden="true" />
            </ToggleGroupItem>
          </ToggleGroup>
          {toolbarActions}
        </>
      }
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
      empty={emptyTitle}
      summary={
        <ItemDescription role="status">
          共 {modelCount} 个型号，来自 {channelCount} 条渠道
        </ItemDescription>
      }
      renderResults={
        view === "grid"
          ? (visible, { selected, onChange }) =>
              visible.length ? (
                <ItemGroup
                  aria-label="已接入模型网格"
                  className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3"
                >
                  {visible.map((row) => (
                    <Card
                      key={row.id}
                      size="sm"
                      role="listitem"
                      className="min-w-0"
                    >
                      <CardHeader>
                        <CardTitle className="wrap-anywhere">
                          {row.title}
                        </CardTitle>
                        <CardDescription className="wrap-anywhere">
                          {row.upstream}
                        </CardDescription>
                        <CardAction className="flex items-center gap-2">
                          <Checkbox
                            aria-label={`选择 ${row.label}`}
                            checked={selected.some(({ id }) => id === row.id)}
                            onCheckedChange={(checked) =>
                              onChange((previous) =>
                                checked === true
                                  ? [...previous, row]
                                  : previous.filter(({ id }) => id !== row.id),
                              )
                            }
                          />
                          {row.detail}
                        </CardAction>
                      </CardHeader>
                      <CardContent className="flex flex-col gap-2">
                        <ItemActions className="flex-wrap">
                          {row.ability}
                          {row.badge}
                        </ItemActions>
                        {row.channelLink}
                        {row.price}
                      </CardContent>
                    </Card>
                  ))}
                </ItemGroup>
              ) : (
                <ContentState title={emptyTitle} />
              )
          : undefined
      }
      rows={rows}
    />
  );
}
