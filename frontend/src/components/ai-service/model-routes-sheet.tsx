"use client";

import { DirectTextReview } from "./direct-text-review";
import Link from "next/link";
import { ProviderLogo, modelBrand } from "@/components/providers/provider-logo";
import { microsPerCredit } from "@/components/billing/credit-amount";
import { useState } from "react";
import { InfoIcon, SaveIcon } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
  FieldContent,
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
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ModelUnitPrices, mediaPriceRows } from "./model-unit-prices";
import { MediaPricingReview, canReviewMedia } from "./media-pricing-review";
import {
  CustomCatalogTariffForm,
  customTariffKind,
} from "./custom-catalog-tariff-form";
import { creationModeLabel } from "@/components/generation/creation-contract";
import { releaseManaged } from "./gateway-labels";
import { updateAiGatewayModel } from "@/api/aiGateway";

type RouteDraft = {
  id: string;
  channelName: string;
  upstreamModelID: string;
  protocol: string;
  priority: number;
  weight: number;
  enabled: boolean;
};

export function PublishedTerms({ model }: { model: API.LogicalModel }) {
  const chat = model.published_chat,
    media = model.published_media;
  const terms = chat ?? media;
  const route = model.routes?.find((item) => item.id === terms?.route_id);
  if (!terms) {
    return (
      <Card size="sm">
        <CardHeader>
          <CardTitle>路由渠道</CardTitle>
          <CardAction>
            <Badge variant="secondary">
              {model.enabled ? "暂无生效线路" : "已停用"}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          {(model.configured_routes ?? model.routes)?.map((candidate) => (
            <div
              key={candidate.id}
              className="flex flex-wrap items-center gap-2"
            >
              <ProviderLogo iconOnly adapterKey={candidate.channel_preset_id} />
              <span className="min-w-0 flex-1 wrap-anywhere">
                {candidate.channel_name} · {candidate.upstream_model_id}
              </span>
              <Badge variant="outline">
                {candidate.upstream_delisted
                  ? "上游已下线"
                  : !candidate.channel_enabled
                    ? "渠道停用"
                    : !candidate.enabled
                      ? "路由停用"
                      : candidate.has_active_credential === false
                        ? "无有效密钥"
                        : candidate.can_review_text ||
                            candidate.can_review_media
                          ? "待核价"
                          : "规则待适配"}
              </Badge>
            </div>
          ))}
          <Alert>
            <InfoIcon />
            <AlertDescription>
              {model.enabled
                ? "请核对渠道凭据和上游型号，再确认线路验证结果及采购、销售价是否已发布。"
                : "启用后重新核对可用线路。"}
            </AlertDescription>
          </Alert>
          <Link
            className="w-fit underline underline-offset-4 hover:text-foreground"
            href="/admin/providers"
          >
            查看供应商
          </Link>
          <Separator />
          <div className="flex flex-col gap-1">
            <h3 className="font-medium">采购与销售</h3>
            <p className="text-muted-foreground">
              暂无生效价，无法估算积分。保存模型设置不会发布价格。
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }
  const meters = [
    ["input", "普通输入"],
    ["cached_input", "缓存输入"],
    ["output", "输出"],
    ...(chat?.sale?.long_from
      ? ([
          ["cache_write", "缓存写入"],
          ["long_input", `长输入（≥${chat.sale.long_from} Token）`],
          ["long_cached", "长上下文缓存命中"],
          ["long_write", "长上下文缓存写入"],
          ["long_output", "长上下文输出"],
        ] as const)
      : []),
  ] as const;
  const items = chat
    ? (chat.off_peak_sale
        ? [
            { name: "高峰", sale: chat.sale, purchase: chat.purchase },
            {
              name: "空闲",
              sale: chat.off_peak_sale,
              purchase: chat.off_peak_purchase,
            },
          ]
        : [{ name: "", sale: chat.sale, purchase: chat.purchase }]
      ).flatMap((band) =>
        meters.map(([metric, label]) => ({
          metric: band.name + metric,
          label: band.name + label,
          sale: band.sale?.[metric],
          purchase: band.purchase?.[metric],
        })),
      )
    : mediaPriceRows(media ?? {});
  const image = model.capability === "image";
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/40 p-3">
        <h3 className="font-medium">生效线路</h3>
        <p className="flex items-center gap-2 break-all">
          <ProviderLogo iconOnly adapterKey={route?.channel_preset_id} />
          {[route?.channel_name, route?.upstream_model_id]
            .filter(Boolean)
            .join(" · ") || "渠道信息暂缺"}
        </p>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          {chat && (
            <>
              <span>输入上限 {chat.max_input_tokens} Token</span>
              <span>输出上限 {chat.max_output_tokens} Token</span>
            </>
          )}
          {media && (
            <>
              <span>{media.modes?.map(creationModeLabel).join("、")}</span>
              {!!media.free_reference_images && (
                <span>前 {media.free_reference_images} 张参考图免费</span>
              )}
              {!!media.max_supplement_credits && (
                <span>最多补扣 {media.max_supplement_credits} 积分</span>
              )}
            </>
          )}
        </p>
      </div>
      <ModelUnitPrices items={items} image={image} chat={!!chat} />
    </div>
  );
}

export function ModelRoutesSheet({
  model,
  open,
  onOpenChange,
  onCloseAutoFocus,
  onSaved,
}: {
  model?: API.LogicalModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onSaved: () => Promise<void> | void;
}) {
  const [name, setName] = useState(() => model?.name ?? "");
  const [enabled, setEnabled] = useState(() => model?.enabled ?? true);
  const [pricingMode, setPricingMode] = useState<API.PricingMode>(
    () => model?.pricing_mode ?? "catalog_default",
  );
  const [inputPrice, setInputPrice] = useState(() =>
    model?.sale_price?.input_per_million
      ? String(model?.sale_price.input_per_million)
      : "",
  );
  const [outputPrice, setOutputPrice] = useState(() =>
    model?.sale_price?.output_per_million
      ? String(model?.sale_price.output_per_million)
      : "",
  );
  const [routes, setRoutes] = useState<RouteDraft[]>(() =>
    (model?.routes ?? []).map((r) => ({
      id: r.id ?? "",
      channelName: r.channel_name || r.channel_id || "",
      upstreamModelID: r.upstream_model_id ?? "",
      protocol: r.protocol ?? "",
      priority: r.priority ?? 0,
      weight: r.weight || 100,
      enabled: r.enabled ?? true,
    })),
  );
  const [saving, setSaving] = useState(false);

  if (!model) return null;
  const managed = releaseManaged(model);

  async function handleSave() {
    if (!model?.id) return;
    setSaving(true);
    try {
      await updateAiGatewayModel(
        { id: model.id },
        {
          name: name.trim() || model.name,
          enabled,
          ...(managed
            ? {}
            : {
                pricing_mode: pricingMode,
                ...(pricingMode === "custom"
                  ? {
                      sale_price: {
                        currency: "CNY",
                        input_per_million: Number(inputPrice) || 0,
                        output_per_million: Number(outputPrice) || 0,
                      },
                    }
                  : {}),
                routes: routes.map((r) => ({
                  id: r.id,
                  priority: Number(r.priority) || 0,
                  weight: Math.max(1, Number(r.weight) || 100),
                  enabled: r.enabled,
                })),
              }),
        },
      );
      toast.success(managed ? "模型设置已保存" : "模型路由与定价已保存");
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
            <span className="min-w-0 wrap-anywhere">
              路由与定价 · {model.name}
            </span>
          </DialogTitle>
          <DialogDescription>
            <code className="text-xs break-all">{model.code}</code>
            {managed
              ? " · 配置该模型的规格、线路与计费。"
              : " · 优先调用数值较小的线路，同优先级按权重分配。"}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          <div className="flex flex-col gap-5">
            <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="lm-name">展示名称</FieldLabel>
                <Input
                  id="lm-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field
                orientation="horizontal"
                className="rounded-lg border px-3.5 py-2.5"
              >
                <FieldContent>
                  <FieldLabel htmlFor="lm-enabled">全局启用</FieldLabel>
                  <FieldDescription className="text-xs">
                    关闭后全站不可选用
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="lm-enabled"
                  checked={enabled}
                  onCheckedChange={setEnabled}
                />
              </Field>
            </FieldGroup>

            {managed ? (
              <>
                <PublishedTerms model={model} />
                {model.enabled &&
                  model.configured_routes
                    ?.filter((r) => r.can_review_text)
                    .map((r) => (
                      <DirectTextReview
                        key={r.id}
                        route={r}
                        model={model}
                        onPublished={() => {
                          onOpenChange(false);
                          void onSaved();
                        }}
                      />
                    ))}
                {model.configured_routes
                  ?.filter((r) => canReviewMedia(model, r))
                  .map((route) => (
                    <MediaPricingReview
                      key={route.id}
                      model={model}
                      route={route}
                      onPublished={() => {
                        onOpenChange(false);
                        void onSaved();
                      }}
                    />
                  ))}
                {model.configured_routes
                  ?.filter((r) => customTariffKind(model, r) !== null)
                  .map((route) => (
                    <CustomCatalogTariffForm
                      key={route.id}
                      model={model}
                      route={route}
                      onRegistered={async () => {
                        await onSaved();
                      }}
                    />
                  ))}
                <Separator />
                <section className="flex flex-col gap-2 text-sm">
                  <h3 className="font-medium">积分结算</h3>
                  <p>
                    1 积分 = {microsPerCredit / 1_000_000}{" "}
                    元。按本次用量汇总售价后向上取整，采购价仅用于成本核算。
                  </p>
                  <p className="text-muted-foreground">
                    {model.capability === "chat"
                      ? "普通输入、缓存输入和输出分别计价。"
                      : model.capability === "image"
                        ? "按尺寸、生成张数和计费参考图计算。"
                        : "按分辨率、参考视频和计费 Token 计算。"}
                    调用前冻结积分，结算后释放余额。
                  </p>
                  <Link
                    className="w-fit underline underline-offset-4 hover:text-foreground"
                    href="/admin/models/requests"
                  >
                    查看请求与扣费记录
                  </Link>
                </section>
              </>
            ) : (
              <>
                <Card size="sm">
                  <CardContent>
                    <FieldGroup className="gap-3">
                      <Field>
                        <FieldLabel htmlFor="lm-pricing-mode">
                          计费策略（可选）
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
                                默认参考价（自动匹配）
                              </SelectItem>
                              <SelectItem value="passthrough">
                                上游透传（如 OpenRouter 实费）
                              </SelectItem>
                              <SelectItem value="custom">
                                自定义平台售价
                              </SelectItem>
                              <SelectItem value="free">
                                内部 / BYOK 免扣费
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>
                      {pricingMode === "custom" && (
                        <div className="grid grid-cols-2 gap-3">
                          <Field>
                            <FieldLabel
                              htmlFor="lm-in-price"
                              className="text-xs"
                            >
                              输入单价（元 / 百万 Token）
                            </FieldLabel>
                            <Input
                              id="lm-in-price"
                              type="number"
                              step="0.01"
                              value={inputPrice}
                              onChange={(e) => setInputPrice(e.target.value)}
                            />
                          </Field>
                          <Field>
                            <FieldLabel
                              htmlFor="lm-out-price"
                              className="text-xs"
                            >
                              输出单价（元 / 百万 Token）
                            </FieldLabel>
                            <Input
                              id="lm-out-price"
                              type="number"
                              step="0.01"
                              value={outputPrice}
                              onChange={(e) => setOutputPrice(e.target.value)}
                            />
                          </Field>
                        </div>
                      )}
                    </FieldGroup>
                  </CardContent>
                </Card>

                {/* Multi-Channel Priority & Weight Routing */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">
                      上游渠道路由（主备故障转移）
                    </span>
                    <Badge variant="secondary">{routes.length} 条线路</Badge>
                  </div>
                  <div className="flex flex-col gap-3">
                    {routes.map((rt, idx) => (
                      <Card key={rt.id} size="sm">
                        <CardHeader>
                          <CardTitle className="flex items-center gap-2">
                            <span>{rt.channelName}</span>
                            <Badge variant="outline">{rt.protocol}</Badge>
                          </CardTitle>
                          <CardDescription className="truncate">
                            上游型号：{rt.upstreamModelID}
                          </CardDescription>
                          <CardAction>
                            <Switch
                              checked={rt.enabled}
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
                                优先级（0 = 主渠道，1 = 备用）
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
                    ))}
                  </div>
                </div>
              </>
            )}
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
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SaveIcon data-icon="inline-start" />
            )}
            {managed ? "保存设置" : "保存路由配置"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
