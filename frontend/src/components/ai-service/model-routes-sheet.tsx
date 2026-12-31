"use client";

import { Typeset } from "@/components/ui/typeset";
import { OfficialReview } from "./official-review";
import { useMemo, useState } from "react";
import {
  ActivityIcon,
  KeyRoundIcon,
  PlusIcon,
  SaveIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import {
  type GatewayBillingConfig,
  type GatewayLogicalModel,
  type TariffKind,
  type TariffSpec,
  addGatewayModelRoute,
  deleteGatewayModelRoute,
  smokeTestAiGatewayRoute,
  updateGatewayModel,
} from "./gateway-admin";
import { toast } from "@/components/feedback/notification";
import { ProviderLogo, modelBrand } from "@/components/providers/provider-logo";
import { CurrencyAmount, TariffPriceDisplay } from "./currency-price";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type RouteDraft = {
  id: string;
  channelID: string;
  channelName: string;
  channelPresetID: string;
  upstreamModelID: string;
  protocol: string;
  priority: number;
  weight: number;
  enabled: boolean;
  hasActiveCredential: boolean;
};

function defaultTariffKind(cap?: API.GatewayCapability): TariffKind {
  if (cap === "image") return "per_image";
  if (cap === "video") return "per_second";
  if (cap === "audio") return "per_request";
  return "token";
}

function initialTariff(model?: GatewayLogicalModel): TariffSpec {
  if (model?.sale_tariff?.kind) {
    return {
      ...model.sale_tariff,
      currency: model.sale_tariff.currency || "USD",
      use_global_fx: model.sale_tariff.use_global_fx ?? true,
    };
  }
  const kind = defaultTariffKind(model?.capability);
  return {
    kind,
    currency: "USD",
    use_global_fx: true,
    input_per_million: model?.sale_price?.input_per_million
      ? String(model.sale_price.input_per_million)
      : "",
    cached_input_per_million: model?.sale_price?.cached_per_million
      ? String(model.sale_price.cached_per_million)
      : "",
    output_per_million: model?.sale_price?.output_per_million
      ? String(model.sale_price.output_per_million)
      : "",
    base_unit_price: "",
  };
}

export function ModelRoutesSheet({
  model,
  channels = [],
  billingConfig,
  open,
  onOpenChange,
  onCloseAutoFocus,
  onOpenBillingConfig,
  onManageChannelCredentials,
  onAddChannel,
  onSaved,
}: {
  model?: GatewayLogicalModel;
  channels?: API.Channel[];
  billingConfig?: GatewayBillingConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onOpenBillingConfig?: () => void;
  onManageChannelCredentials?: (channel: API.Channel) => void;
  onAddChannel?: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [name, setName] = useState(() => model?.name ?? "");
  const [pricingMode, setPricingMode] = useState<API.PricingMode>(
    () => model?.pricing_mode || "catalog_default",
  );
  const [saleMultiplier, setSaleMultiplier] = useState(
    () => model?.sale_multiplier ?? model?.sale_tariff?.multiplier ?? "",
  );
  const [tariff, setTariff] = useState<TariffSpec>(() => initialTariff(model));
  const [routes, setRoutes] = useState<RouteDraft[]>(() =>
    (model?.configured_routes ?? model?.routes ?? []).map((r) => ({
      id: r.id ?? "",
      channelID: r.channel_id ?? "",
      channelName: r.channel_name || r.channel_id || "渠道",
      channelPresetID: r.channel_preset_id ?? "",
      upstreamModelID: r.upstream_model_id ?? "",
      protocol: r.protocol ?? "",
      priority: r.priority ?? 0,
      weight: r.weight || 100,
      enabled: r.enabled ?? true,
      hasActiveCredential: r.has_active_credential !== false,
    })),
  );
  const [addingRoute, setAddingRoute] = useState(false);
  const [newChannelID, setNewChannelID] = useState(() => channels[0]?.id ?? "");
  const [newUpstreamModelID, setNewUpstreamModelID] = useState(() => {
    const firstUpstream =
      model?.configured_routes?.[0]?.upstream_model_id ||
      model?.routes?.[0]?.upstream_model_id;
    if (firstUpstream) return firstUpstream;
    const code = model?.code ?? "";
    return code.includes("/") ? code.split("/").slice(1).join("/") : code;
  });
  const [newPriority, setNewPriority] = useState(
    () => (model?.configured_routes ?? model?.routes ?? []).length,
  );
  const [newWeight, setNewWeight] = useState(100);
  const [creatingRoute, setCreatingRoute] = useState(false);
  const [deletingRouteID, setDeletingRouteID] = useState<string | null>(null);
  const [testingRouteID, setTestingRouteID] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const channelByID = useMemo(() => {
    const map = new Map<string, API.Channel>();
    for (const ch of channels) {
      if (ch.id) map.set(ch.id, ch);
    }
    return map;
  }, [channels]);

  const globalFX = Number(billingConfig?.usd_to_cny_rate || "8") || 8;
  const globalMult =
    Number(billingConfig?.default_sale_multiplier || "1.1") || 1.1;
  const effMult =
    saleMultiplier.trim() !== "" && Number(saleMultiplier) > 0
      ? Number(saleMultiplier)
      : globalMult;

  const [tab, setTab] = useState("routes");
  if (!model) return null;
  const reviewRoutes = (model.configured_routes ?? model.routes ?? []).filter(
    (r) => r.can_review_media || r.can_review_text,
  );
  const reviewing =
    reviewRoutes.length > 0 &&
    (tab === "pricing" || !!model.published_chat || !!model.published_media);

  async function handleSmokeTest(routeID: string) {
    setTestingRouteID(routeID);
    try {
      const res = await smokeTestAiGatewayRoute(routeID);
      if (res.ok) {
        toast.success(res.preview || `线路连通正常（${res.latency_ms}ms）`);
      } else {
        toast.error(
          `测活失败（${res.status_code ?? "网络错误"}）：${res.error_message || "请检查密钥或上游型号"}`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "线路测活失败");
    } finally {
      setTestingRouteID(null);
    }
  }

  async function handleAddRoute() {
    if (!model?.id) return;
    const channelID = newChannelID || channels[0]?.id || "";
    if (!channelID) {
      toast.error("请先选择一个供应商渠道");
      return;
    }
    const upstream = newUpstreamModelID.trim();
    if (!upstream) {
      toast.error("请填写上游型号 ID");
      return;
    }
    setCreatingRoute(true);
    try {
      const created = await addGatewayModelRoute(model.id, {
        channel_id: channelID,
        upstream_model_id: upstream,
        priority: Math.max(0, Number(newPriority) || 0),
        weight: Math.max(1, Number(newWeight) || 100),
        enabled: true,
      });
      const nextDraft: RouteDraft = {
        id: created.id ?? "",
        channelID: created.channel_id ?? channelID,
        channelName:
          created.channel_name || channelByID.get(channelID)?.name || "渠道",
        channelPresetID:
          created.channel_preset_id ||
          channelByID.get(channelID)?.preset_id ||
          "",
        upstreamModelID: created.upstream_model_id ?? upstream,
        protocol: created.protocol ?? "",
        priority: created.priority ?? newPriority,
        weight: created.weight || 100,
        enabled: created.enabled ?? true,
        hasActiveCredential: created.has_active_credential !== false,
      };
      setRoutes((prev) => {
        const idx = prev.findIndex((item) => item.id === nextDraft.id);
        if (idx >= 0) {
          return prev.map((item, i) => (i === idx ? nextDraft : item));
        }
        return [...prev, nextDraft];
      });
      setAddingRoute(false);
      setNewPriority((p) => p + 1);
      toast.success("已添加供应商线路");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加供应商线路失败");
    } finally {
      setCreatingRoute(false);
    }
  }

  async function handleDeleteRoute(routeID: string) {
    if (!model?.id || !routeID) return;
    setDeletingRouteID(routeID);
    try {
      await deleteGatewayModelRoute(model.id, routeID);
      setRoutes((prev) => prev.filter((item) => item.id !== routeID));
      toast.success("已移除供应商线路");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除线路失败");
    } finally {
      setDeletingRouteID(null);
    }
  }

  async function handleSave() {
    if (!model?.id) return;
    setSaving(true);
    try {
      const payloadTariff: TariffSpec | undefined =
        pricingMode === "free"
          ? undefined
          : {
              ...tariff,
              multiplier: saleMultiplier.trim() || undefined,
            };
      await updateGatewayModel(model.id, {
        name: name.trim() || model.name,
        ...(reviewRoutes.length
          ? {}
          : {
              pricing_mode: pricingMode,
              sale_multiplier: saleMultiplier.trim(),
              ...(payloadTariff ? { sale_tariff: payloadTariff } : {}),
            }),
        routes: routes.map((r) => ({
          id: r.id,
          priority: Math.max(0, Number(r.priority) || 0),
          weight: Math.max(1, Number(r.weight) || 100),
          enabled: r.enabled,
        })),
      });
      toast.success(
        reviewRoutes.length ? "路由已保存" : "路由与定价已保存并生效",
      );
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="flex max-h-[90dvh] min-h-0 flex-col overflow-hidden sm:max-w-2xl"
      >
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="flex items-center gap-2">
            <ProviderLogo
              iconOnly
              adapterKey={modelBrand(model.code, model.icon)}
            />
            <Typeset as="span" className="min-w-0 wrap-anywhere">
              路由与定价 · {model.name}
            </Typeset>
          </DialogTitle>
          <DialogDescription>
            <Typeset as="code" className="text-xs break-all">
              {model.code}
            </Typeset>{" "}
            · 管理多渠道主备路由与对外积分售价（启用开关请直接在列表中操作）。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          <div className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="lm-name">展示名称</FieldLabel>
              <Input
                id="lm-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>

            <Tabs value={tab} onValueChange={setTab} className="w-full">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="routes">
                  供应商线路 ({routes.length})
                </TabsTrigger>
                <TabsTrigger value="pricing">模型定价</TabsTrigger>
              </TabsList>

              <TabsContent value="routes" className="mt-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Typeset variant="caption">
                    优先级数值越小越优先（0 为主渠道，1
                    为备用）；同优先级按权重分配流量，故障自动切号或切备。
                  </Typeset>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (!newChannelID && channels[0]?.id) {
                        setNewChannelID(channels[0].id);
                      }
                      setAddingRoute((v) => !v);
                    }}
                  >
                    <PlusIcon data-icon="inline-start" />
                    添加供应商线路
                  </Button>
                </div>

                {addingRoute && (
                  <Card size="sm" className="border-dashed">
                    <CardHeader>
                      <CardTitle className="text-sm">绑定供应商</CardTitle>
                      {onAddChannel && (
                        <CardAction>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={onAddChannel}
                          >
                            <PlusIcon data-icon="inline-start" />
                            新建供应商
                          </Button>
                        </CardAction>
                      )}
                    </CardHeader>
                    <CardContent className="flex flex-col gap-3">
                      {channels.length === 0 ? (
                        <Typeset as="div" variant="caption">
                          暂无可选供应商，请先点击右上角「新建供应商」添加渠道与
                          API Key。
                        </Typeset>
                      ) : (
                        <>
                          <FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <Field>
                              <FieldLabel
                                htmlFor="add-route-channel"
                                className="text-xs"
                              >
                                选择供应商
                              </FieldLabel>
                              <Select
                                value={newChannelID || channels[0]?.id || ""}
                                onValueChange={(v) => setNewChannelID(v)}
                              >
                                <SelectTrigger id="add-route-channel">
                                  <SelectValue placeholder="选择供应商" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    {channels.map((ch) => {
                                      const activeKeys = (
                                        ch.credentials ?? []
                                      ).filter(
                                        (c) => c.state === "active",
                                      ).length;
                                      return (
                                        <SelectItem
                                          key={ch.id}
                                          value={ch.id ?? ""}
                                        >
                                          {ch.name}（{activeKeys} 把 Key）
                                        </SelectItem>
                                      );
                                    })}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            </Field>
                            <Field>
                              <FieldLabel
                                htmlFor="add-route-upstream"
                                className="text-xs"
                              >
                                上游型号 ID
                              </FieldLabel>
                              <Input
                                id="add-route-upstream"
                                value={newUpstreamModelID}
                                onChange={(e) =>
                                  setNewUpstreamModelID(e.target.value)
                                }
                                placeholder="如 gpt-6-luna 或 openai/gpt-6-luna"
                              />
                            </Field>
                            <Field>
                              <FieldLabel
                                htmlFor="add-route-priority"
                                className="text-xs"
                              >
                                优先级（0 = 主渠道）
                              </FieldLabel>
                              <Input
                                id="add-route-priority"
                                type="number"
                                min={0}
                                value={newPriority}
                                onChange={(e) =>
                                  setNewPriority(Number(e.target.value))
                                }
                              />
                            </Field>
                            <Field>
                              <FieldLabel
                                htmlFor="add-route-weight"
                                className="text-xs"
                              >
                                同级权重
                              </FieldLabel>
                              <Input
                                id="add-route-weight"
                                type="number"
                                min={1}
                                value={newWeight}
                                onChange={(e) =>
                                  setNewWeight(Number(e.target.value))
                                }
                              />
                            </Field>
                          </FieldGroup>
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setAddingRoute(false)}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={creatingRoute}
                              onClick={() => void handleAddRoute()}
                            >
                              {creatingRoute ? (
                                <Spinner data-icon="inline-start" />
                              ) : (
                                <PlusIcon data-icon="inline-start" />
                              )}
                              确认添加
                            </Button>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>
                )}

                {routes.length === 0 ? (
                  <Typeset
                    as="div"
                    variant="muted"
                    className="rounded-lg border p-6 text-center"
                  >
                    暂无绑定渠道线路，请点击上方「添加供应商线路」绑定供应商。
                  </Typeset>
                ) : (
                  routes.map((rt, idx) => {
                    const ch = channelByID.get(rt.channelID);
                    const activeKeyCount = ch
                      ? (ch.credentials ?? []).filter(
                          (c) => c.state === "active",
                        ).length
                      : undefined;
                    return (
                      <Card key={rt.id} size="sm">
                        <CardHeader>
                          <CardTitle className="flex flex-wrap items-center gap-2">
                            <ProviderLogo
                              iconOnly
                              className="size-4"
                              adapterKey={rt.channelPresetID}
                            />
                            <span>{rt.channelName}</span>
                            <Badge variant="outline">{rt.protocol}</Badge>
                            {typeof activeKeyCount === "number" && (
                              <Badge
                                variant="secondary"
                                className="tabular-nums"
                              >
                                {activeKeyCount} 把 Key
                              </Badge>
                            )}
                            {!rt.hasActiveCredential && (
                              <Badge variant="destructive">无有效密钥</Badge>
                            )}
                          </CardTitle>
                          <CardDescription className="truncate">
                            上游型号：{rt.upstreamModelID}
                          </CardDescription>
                          <CardAction className="flex items-center gap-1">
                            {ch && onManageChannelCredentials && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`管理密钥 ${rt.channelName}`}
                                    onClick={() =>
                                      onManageChannelCredentials(ch)
                                    }
                                  >
                                    <KeyRoundIcon />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>管理该渠道密钥</TooltipContent>
                              </Tooltip>
                            )}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`测活线路 ${rt.channelName}`}
                                  disabled={testingRouteID === rt.id}
                                  onClick={() => void handleSmokeTest(rt.id)}
                                >
                                  {testingRouteID === rt.id ? (
                                    <Spinner />
                                  ) : (
                                    <ActivityIcon />
                                  )}
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>连通性测活</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="text-muted-foreground hover:text-destructive"
                                  aria-label={`移除线路 ${rt.channelName}`}
                                  disabled={deletingRouteID === rt.id}
                                  onClick={() => void handleDeleteRoute(rt.id)}
                                >
                                  {deletingRouteID === rt.id ? (
                                    <Spinner />
                                  ) : (
                                    <Trash2Icon />
                                  )}
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>移除该线路</TooltipContent>
                            </Tooltip>
                            <Switch
                              checked={rt.enabled}
                              aria-label={`启用线路 ${rt.channelName}`}
                              onCheckedChange={(v) =>
                                setRoutes((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, enabled: v } : item,
                                  ),
                                )
                              }
                            />
                          </CardAction>
                        </CardHeader>
                        <CardContent>
                          <FieldGroup className="grid grid-cols-2 gap-3">
                            <Field>
                              <FieldLabel
                                htmlFor={`rt-priority-${rt.id}`}
                                className="text-xs"
                              >
                                优先级（0 = 主渠道）
                              </FieldLabel>
                              <Input
                                id={`rt-priority-${rt.id}`}
                                type="number"
                                min={0}
                                value={rt.priority}
                                onChange={(e) =>
                                  setRoutes((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            priority: Number(e.target.value),
                                          }
                                        : item,
                                    ),
                                  )
                                }
                              />
                            </Field>
                            <Field>
                              <FieldLabel
                                htmlFor={`rt-weight-${rt.id}`}
                                className="text-xs"
                              >
                                同级权重
                              </FieldLabel>
                              <Input
                                id={`rt-weight-${rt.id}`}
                                type="number"
                                min={1}
                                value={rt.weight}
                                onChange={(e) =>
                                  setRoutes((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            weight: Number(e.target.value),
                                          }
                                        : item,
                                    ),
                                  )
                                }
                              />
                            </Field>
                          </FieldGroup>
                        </CardContent>
                      </Card>
                    );
                  })
                )}
              </TabsContent>

              <TabsContent value="pricing" className="mt-4 flex flex-col gap-4">
                {reviewRoutes.length ? (
                  reviewRoutes.map((route) => (
                    <OfficialReview
                      key={[
                        model.id,
                        route.id,
                        billingConfig?.default_sale_multiplier,
                        billingConfig?.usd_to_cny_rate,
                      ].join(":")}
                      route={route}
                      modelID={model.id!}
                      config={billingConfig}
                      onPublished={async () => {
                        onOpenChange(false);
                        await onSaved();
                      }}
                    />
                  ))
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3.5 py-2.5 text-xs">
                      <span className="inline-flex flex-wrap items-center gap-1 text-muted-foreground tabular-nums">
                        <Typeset as="span">全局基准：1 积分 = 0.1 元 ·</Typeset>
                        <CurrencyAmount currency="USD" amount="1" />
                        <span>=</span>
                        <CurrencyAmount
                          currency="CNY"
                          amount={String(globalFX)}
                        />
                        <Typeset as="span">· 默认倍率 {globalMult}x</Typeset>
                      </span>
                      {onOpenBillingConfig && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={onOpenBillingConfig}
                        >
                          <Settings2Icon data-icon="inline-start" />
                          调整全局基准
                        </Button>
                      )}
                    </div>

                    <FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="lm-pricing-mode">
                          计费模式
                        </FieldLabel>
                        <Select
                          value={pricingMode}
                          onValueChange={(v) =>
                            setPricingMode(v as API.PricingMode)
                          }
                        >
                          <SelectTrigger id="lm-pricing-mode">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              <SelectItem value="catalog_default">
                                目录基准 × 倍率（自动继承）
                              </SelectItem>
                              <SelectItem value="custom">自定义单价</SelectItem>
                              <SelectItem value="passthrough">
                                上游实费透传（如 OpenRouter）
                              </SelectItem>
                              <SelectItem value="free">内部 / 免费</SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>

                      {pricingMode !== "free" && (
                        <Field>
                          <FieldLabel htmlFor="lm-mult">
                            销售倍率（留空继承 {globalMult}）
                          </FieldLabel>
                          <Input
                            id="lm-mult"
                            type="number"
                            min="0.0001"
                            step="0.05"
                            placeholder={String(globalMult)}
                            value={saleMultiplier}
                            onChange={(e) => setSaleMultiplier(e.target.value)}
                          />
                        </Field>
                      )}
                    </FieldGroup>

                    {(pricingMode === "catalog_default" ||
                      pricingMode === "custom") && (
                      <FieldGroup className="gap-3 rounded-lg border p-3.5">
                        <div className="grid grid-cols-2 gap-3">
                          <Field>
                            <FieldLabel
                              htmlFor="lm-tariff-kind"
                              className="text-xs"
                            >
                              计价维度
                            </FieldLabel>
                            <Select
                              value={tariff.kind}
                              onValueChange={(v) =>
                                setTariff((prev) => ({
                                  ...prev,
                                  kind: v as TariffKind,
                                }))
                              }
                            >
                              <SelectTrigger id="lm-tariff-kind">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  <SelectItem value="token">
                                    按百万 Token
                                  </SelectItem>
                                  <SelectItem value="per_image">
                                    按张
                                  </SelectItem>
                                  <SelectItem value="per_second">
                                    按秒
                                  </SelectItem>
                                  <SelectItem value="per_request">
                                    按次
                                  </SelectItem>
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          </Field>

                          <Field>
                            <FieldLabel
                              htmlFor="lm-tariff-currency"
                              className="text-xs"
                            >
                              基准币种
                            </FieldLabel>
                            <Select
                              value={tariff.currency}
                              onValueChange={(v) =>
                                setTariff((prev) => ({
                                  ...prev,
                                  currency: v as "USD" | "CNY",
                                  use_global_fx: v === "USD",
                                }))
                              }
                            >
                              <SelectTrigger id="lm-tariff-currency">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  <SelectItem value="USD">
                                    USD（按全局汇率 ¥{globalFX} 折算）
                                  </SelectItem>
                                  <SelectItem value="CNY">
                                    CNY（人民币）
                                  </SelectItem>
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          </Field>
                        </div>

                        {tariff.kind === "token" ? (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <Field>
                              <FieldLabel
                                htmlFor="lm-in-rate"
                                className="text-xs"
                              >
                                输入单价（{tariff.currency}/1M）
                              </FieldLabel>
                              <Input
                                id="lm-in-rate"
                                type="number"
                                min="0"
                                step="any"
                                value={tariff.input_per_million ?? ""}
                                onChange={(e) =>
                                  setTariff((prev) => ({
                                    ...prev,
                                    input_per_million: e.target.value,
                                  }))
                                }
                              />
                            </Field>
                            <Field>
                              <FieldLabel
                                htmlFor="lm-cache-rate"
                                className="text-xs"
                              >
                                缓存命中（{tariff.currency}/1M）
                              </FieldLabel>
                              <Input
                                id="lm-cache-rate"
                                type="number"
                                min="0"
                                step="any"
                                value={tariff.cached_input_per_million ?? ""}
                                onChange={(e) =>
                                  setTariff((prev) => ({
                                    ...prev,
                                    cached_input_per_million: e.target.value,
                                  }))
                                }
                              />
                            </Field>
                            <Field>
                              <FieldLabel
                                htmlFor="lm-out-rate"
                                className="text-xs"
                              >
                                输出单价（{tariff.currency}/1M）
                              </FieldLabel>
                              <Input
                                id="lm-out-rate"
                                type="number"
                                min="0"
                                step="any"
                                value={tariff.output_per_million ?? ""}
                                onChange={(e) =>
                                  setTariff((prev) => ({
                                    ...prev,
                                    output_per_million: e.target.value,
                                  }))
                                }
                              />
                            </Field>
                          </div>
                        ) : (
                          <Field>
                            <FieldLabel
                              htmlFor="lm-unit-price"
                              className="text-xs"
                            >
                              基准单价（{tariff.currency} /{" "}
                              {tariff.kind === "per_image"
                                ? "张"
                                : tariff.kind === "per_second"
                                  ? "秒"
                                  : "次"}
                              ）
                            </FieldLabel>
                            <Input
                              id="lm-unit-price"
                              type="number"
                              min="0"
                              step="any"
                              value={tariff.base_unit_price ?? ""}
                              onChange={(e) =>
                                setTariff((prev) => ({
                                  ...prev,
                                  base_unit_price: e.target.value,
                                }))
                              }
                            />
                            <FieldDescription>
                              任何未收录目录的新模型均可直接填写单价立即生效。
                            </FieldDescription>
                          </Field>
                        )}
                      </FieldGroup>
                    )}

                    <div className="rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm">
                      <div className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        <Typeset as="span">
                          真实基准单价（消耗积分由网关算法按汇率
                        </Typeset>
                        <CurrencyAmount
                          currency="CNY"
                          amount={String(globalFX)}
                        />
                        <Typeset as="span">
                          × 倍率 {effMult}x 实时统一结算）
                        </Typeset>
                      </div>
                      <div className="mt-1 font-medium tabular-nums">
                        <TariffPriceDisplay
                          mode={pricingMode}
                          tariff={tariff}
                          fallback="填写官方或自定义真实单价"
                        />
                      </div>
                    </div>
                  </>
                )}
              </TabsContent>
            </Tabs>
          </div>
        </div>

        <DialogFooter className="shrink-0 flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          {!reviewing && (
            <Button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SaveIcon data-icon="inline-start" />
              )}
              {reviewRoutes.length ? "保存路由" : "保存并生效"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
