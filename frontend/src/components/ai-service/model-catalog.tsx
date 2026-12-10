"use client";

import { PageFilterTabs } from "@/components/layout/page-toolbar";
import Link from "next/link";
import { useId, useRef, useState, type ReactNode } from "react";
import { Info, LayoutGrid, List, Pencil, Search } from "lucide-react";
import { ContentState } from "@/components/layout/content-state";
import { ModelTitle } from "./model-title";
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
import { ItemActions, ItemDescription, ItemGroup } from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/controls/workspace-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  type RunMutation,
} from "./admin-fields";
import { AiServiceTable } from "./admin-table";
import { ModelPrice, PriceDialog } from "./model-sale";
import { modeLabel } from "./media-fields";
import { protocolLabels } from "./admin-forms";

export function ModelCatalog({
  configuration,
  toolbarActions,
  initialModelID,
  busy,
  run,
}: {
  configuration: AiServiceConfiguration;
  toolbarActions: ReactNode;
  initialModelID?: string;
  busy: boolean;
  run: RunMutation;
}) {
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [availability, setAvailability] = useState("all");
  const [view, setView] = useState("list");
  const [editing, setEditing] = useState<{
    id: string;
    name?: string;
    triggerID?: string;
  } | null>(initialModelID ? { id: initialModelID } : null);
  const catalogID = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const keyword = query.trim().toLowerCase();
  const activeCredentials = new Set(
    configuration.credentials
      .filter(({ state }) => state === "active")
      .map(({ id }) => id),
  );
  const activeModels = new Set(
    configuration.routes
      .filter(
        ({ route, enabled, pending_onboarding }) =>
          enabled &&
          !pending_onboarding &&
          activeCredentials.has(route.credential),
      )
      .map(({ route }) => route.model_id),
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
  const supplierAccounts = new Map(
    configuration.supplier_accounts?.map((account) => [account.id, account]),
  );

  const selected = editing ? models.get(editing.id) : undefined;
  const model = selected?.model;
  const editable =
    selected?.enabled && !selected.draft && activeModels.has(selected.model.id);
  const preset = model?.preset_key
    ? configuration.model_presets?.find(({ key }) => key === model.preset_key)
    : undefined;

  function closeEditor() {
    setEditing(null);
    if (
      initialModelID &&
      window.location.pathname === `/admin/models/${initialModelID}`
    ) {
      window.history.replaceState(null, "", "/admin/models");
    }
  }

  const rows = configuration.routes.flatMap((row) => {
    const { route, provider_key, pending_onboarding } = row;
    const product = models.get(route.model_id);
    if (!product || product.draft || pending_onboarding) return [];

    const { model } = product;
    const capability = model.capability ?? "text.generate";
    if (category !== "all" && !capability.startsWith(`${category}.`)) return [];

    const account = supplierAccounts.get(route.supplier);
    const provider = provider_key || account?.provider || "custom";
    const preset = modelPreset(
      configuration.model_presets,
      model,
      provider,
      route.upstream_model,
    );
    const name = preset?.name ?? model.name;
    const channel =
      providerNames.get(provider) ??
      (provider === "custom" && account?.name
        ? account.name
        : providerLabel(provider));
    const available =
      product.enabled && row.enabled && activeCredentials.has(route.credential);
    if (availability !== "all" && available !== (availability === "available"))
      return [];
    const terms = [
      name,
      model.name,
      route.upstream_model,
      channel,
      account?.name ?? "",
      route.supplier,
      route.group,
    ];
    if (keyword && !terms.some((term) => term.toLowerCase().includes(keyword)))
      return [];

    const title = (
      <ModelTitle
        name={name}
        adapter={preset?.adapter ?? provider}
        title={model.name}
      />
    );
    const channelLink = (
      <Button asChild variant="link" className="w-fit max-w-full px-0">
        <Link
          href={`/admin/providers?provider=${encodeURIComponent(provider)}#channel-${route.supplier}`}
        >
          <ProviderLogo adapterKey={provider} iconOnly />
          <span className="truncate">{channel}</span>
        </Link>
      </Button>
    );
    const price = priceSummary(model.price, model.protocol);
    const ability = capabilityLabel(capability);
    const status = (
      <Badge variant={available ? "secondary" : "outline"}>
        {available ? "可用" : "不可用"}
      </Badge>
    );
    const canEdit = product.enabled && activeModels.has(model.id);
    const rowID =
      route.id ??
      JSON.stringify([model.id, route.credential, route.upstream_model]);
    const action = (
      <AiServiceAction
        id={`${catalogID}-edit-${encodeURIComponent(rowID)}`}
        label={canEdit ? "编辑售价" : "查看型号"}
        icon={canEdit ? Pencil : Info}
        aria-haspopup="dialog"
        onClick={(event) => {
          setEditing({ id: model.id, name, triggerID: event.currentTarget.id });
        }}
      />
    );

    return [
      {
        id: rowID,
        label: name,
        upstream: route.upstream_model,
        title,
        channelLink,
        price,
        ability,
        badge: status,
        action,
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
          action,
        ],
      },
    ];
  });
  const emptyTitle =
    category !== "all" || availability !== "all" || keyword
      ? "没有符合条件的模型"
      : "暂无已接入模型";

  return (
    <Tabs
      value={category}
      onValueChange={setCategory}
      className="min-w-0 gap-4"
    >
      <PageFilterTabs>
        <TabsList variant="pill" aria-label="模型能力">
          {modelCapabilityCategories.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {value === "all" ? "全部" : label}
            </TabsTrigger>
          ))}
        </TabsList>
      </PageFilterTabs>
      <TabsContent value={category} className="min-w-0">
        <AiServiceTable
          inlineActions
          externalFilterKey={JSON.stringify([category, availability, keyword])}
          filters={
            <Toolbar className="flex-wrap">
              <InputGroup className="w-72 max-w-full max-md:h-11">
                <InputGroupInput
                  ref={searchInput}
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
                                checked={selected.some(
                                  ({ id }) => id === row.id,
                                )}
                                onCheckedChange={(checked) =>
                                  onChange((previous) =>
                                    checked === true
                                      ? [...previous, row]
                                      : previous.filter(
                                          ({ id }) => id !== row.id,
                                        ),
                                  )
                                }
                              />
                              {row.action}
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
      </TabsContent>
      {editing && (
        <PriceDialog
          title={editable ? "编辑售价" : "查看型号"}
          description={
            model
              ? [
                  editing.name ?? preset?.name ?? model.name,
                  protocolLabels[model.protocol] ?? model.protocol,
                  ...(model.modes ?? []).map(modeLabel),
                ].join(" · ")
              : "未找到此型号"
          }
          busy={busy}
          onClose={closeEditor}
          triggerID={editing.triggerID}
          fallbackFocus={searchInput}
        >
          {model && editable && (
            <ModelPrice
              key={JSON.stringify([model.id, model.sale_version])}
              model={model}
              supplierSnapshot={
                model.video_metering
                  ? preset?.price_snapshots?.[model.video_metering.resolution]
                  : (preset?.price_snapshot ?? undefined)
              }
              busy={busy}
              run={run}
              onPublished={closeEditor}
            />
          )}
          {model && !editable && (
            <Badge variant="outline" className="w-fit">
              不可用
            </Badge>
          )}
        </PriceDialog>
      )}
    </Tabs>
  );
}
