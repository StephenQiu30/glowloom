"use client";

import { DirectTextReview } from "./direct-text-review";
import Link from "next/link";
import { ProviderLogo, modelBrand } from "@/components/providers/provider-logo";
import { microsPerCredit } from "@/components/billing/credit-amount";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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

function mediaRateLabel(metric: string, previous?: string, onlyLayers = false) {
  const [kind, source, band] = metric.split(".");
  if (kind === "video")
    return `${band} · ${source === "reference" ? "含参考视频" : "无参考视频"}`;
  if (metric === "image.reference") return "计费参考图";
  const output = source === "layer" || onlyLayers ? "拆层" : "生成";
  const lower = previous?.startsWith(`image.${source}.`)
    ? previous.split(".")[2]
    : undefined;
  if (band === "0")
    return lower ? `${output} > ${lower} 像素` : `${output} · 全部尺寸`;
  return lower
    ? `${output} > ${lower} 且 ≤ ${band} 像素`
    : `${output} ≤ ${band} 像素`;
}

export function PublishedTerms({ model }: { model: API.LogicalModel }) {
  const chat = model.published_chat,
    media = model.published_media;
  const terms = chat ?? media;
  const route = model.routes?.find((item) => item.id === terms?.route_id);
  if (!terms) {
    return (
      <section className="flex flex-col gap-3 text-sm">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">路由渠道</h3>
          <Badge variant="secondary">
            {model.enabled ? "暂无生效线路" : "已停用"}
          </Badge>
        </div>
        {(model.configured_routes ?? model.routes)?.map((candidate) => (
          <div key={candidate.id} className="flex flex-wrap items-center gap-2">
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
                      : candidate.can_review_text
                        ? "待核价"
                        : "待核对"}
            </Badge>
          </div>
        ))}
        <p className="text-muted-foreground">
          {model.enabled
            ? "请核对渠道凭据和上游型号，再确认线路验证结果及采购、销售价是否已发布。"
            : "启用后重新核对可用线路。"}
        </p>
        <Link
          className="w-fit underline underline-offset-4"
          href="/admin/providers"
        >
          查看供应商
        </Link>
        <h3 className="mt-2 font-medium">采购与销售</h3>
        <p className="text-muted-foreground">
          暂无生效价，无法估算积分。保存模型设置不会发布价格。
        </p>
      </section>
    );
  }
  const meters = [
    ["input", "普通输入"],
    ["cached_input", "缓存输入"],
    ["output", "输出"],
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
    : (media?.rates ?? []).map((rate, index, rates) => ({
        ...rate,
        label: mediaRateLabel(
          rate.metric,
          rates[index - 1]?.metric,
          media?.modes?.length === 1 && media.modes[0] === "image_layers",
        ),
      }));
  const image = model.capability === "image";
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-1">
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
      <section className="space-y-2">
        <h3 className="font-medium">
          单价（元 / {image ? "张" : "百万 Token"}）
        </h3>
        <Table
          aria-label={
            chat ? "文本模型单价" : image ? "图像模型单价" : "视频模型单价"
          }
        >
          <TableHeader>
            <TableRow>
              <TableHead>计费项</TableHead>
              <TableHead className="text-right">售价</TableHead>
              <TableHead className="text-right">采购价</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map(({ metric, label, sale, purchase }) => (
              <TableRow key={metric}>
                <TableCell className="whitespace-normal">{label}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {sale ?? "—"}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {purchase ?? "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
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
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="flex flex-col gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        <SheetHeader className="border-b px-6 py-4">
          <SheetTitle className="flex items-center gap-2 pr-6">
            <ProviderLogo
              iconOnly
              adapterKey={modelBrand(model.code, model.icon)}
            />
            <span className="min-w-0 wrap-anywhere">
              路由与定价 · {model.name}
            </span>
          </SheetTitle>
          <SheetDescription>
            <code className="text-xs break-all">{model.code}</code>
            {managed
              ? " · 线路和价格随审核版本发布。"
              : " · 优先调用数值较小的线路，同优先级按权重分配。"}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="lm-name">展示名称</Label>
              <Input
                id="lm-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border px-3.5 py-2">
              <div>
                <Label htmlFor="lm-enabled">全局启用</Label>
                <p className="text-xs text-muted-foreground">
                  关闭后全站不可选用
                </p>
              </div>
              <Switch
                id="lm-enabled"
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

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
              <section className="flex flex-col gap-2 border-t pt-4 text-sm">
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
                  className="w-fit underline underline-offset-4"
                  href="/admin/models/requests"
                >
                  查看请求与扣费记录
                </Link>
              </section>
            </>
          ) : (
            <>
              <div className="space-y-3 rounded-lg border p-4">
                <div className="space-y-1.5">
                  <Label htmlFor="lm-pricing-mode">计费策略（可选）</Label>
                  <Select
                    value={pricingMode}
                    onValueChange={(v) => setPricingMode(v as API.PricingMode)}
                  >
                    <SelectTrigger id="lm-pricing-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="catalog_default">
                        默认参考价（自动匹配）
                      </SelectItem>
                      <SelectItem value="passthrough">
                        上游透传（如 OpenRouter 实费）
                      </SelectItem>
                      <SelectItem value="custom">自定义平台售价</SelectItem>
                      <SelectItem value="free">内部 / BYOK 免扣费</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {pricingMode === "custom" && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="lm-in-price" className="text-xs">
                        输入单价（元 / 百万 Token）
                      </Label>
                      <Input
                        id="lm-in-price"
                        type="number"
                        step="0.01"
                        value={inputPrice}
                        onChange={(e) => setInputPrice(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="lm-out-price" className="text-xs">
                        输出单价（元 / 百万 Token）
                      </Label>
                      <Input
                        id="lm-out-price"
                        type="number"
                        step="0.01"
                        value={outputPrice}
                        onChange={(e) => setOutputPrice(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Multi-Channel Priority & Weight Routing */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">
                    上游渠道路由（主备故障转移）
                  </span>
                  <Badge variant="secondary">{routes.length} 条线路</Badge>
                </div>
                <div className="divide-y rounded-lg border">
                  {routes.map((rt, idx) => (
                    <div key={rt.id} className="space-y-2.5 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium">
                              {rt.channelName}
                            </span>
                            <Badge variant="outline" className="text-[11px]">
                              {rt.protocol}
                            </Badge>
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            上游型号：{rt.upstreamModelID}
                          </p>
                        </div>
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
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs">
                            优先级（0 = 主渠道，1 = 备用）
                          </Label>
                          <Input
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
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">同级权重</Label>
                          <Input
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
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <SheetFooter className="flex-row justify-end border-t px-6 py-3.5">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="mr-1.5 size-4 animate-spin" />}
            {managed ? "保存设置" : "保存路由配置"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
