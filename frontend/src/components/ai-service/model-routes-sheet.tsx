"use client";

import { useEffect, useState } from "react";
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

export function ModelRoutesSheet({
  model,
  open,
  onOpenChange,
  onSaved,
}: {
  model?: API.LogicalModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [pricingMode, setPricingMode] =
    useState<API.PricingMode>("catalog_default");
  const [inputPrice, setInputPrice] = useState("");
  const [outputPrice, setOutputPrice] = useState("");
  const [routes, setRoutes] = useState<RouteDraft[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!model) return;
    setName(model.name ?? "");
    setEnabled(model.enabled ?? true);
    setPricingMode(model.pricing_mode ?? "catalog_default");
    setInputPrice(
      model.sale_price?.input_per_million
        ? String(model.sale_price.input_per_million)
        : "",
    );
    setOutputPrice(
      model.sale_price?.output_per_million
        ? String(model.sale_price.output_per_million)
        : "",
    );
    setRoutes(
      (model.routes ?? []).map((r) => ({
        id: r.id ?? "",
        channelName: r.channel_name || r.channel_id || "",
        upstreamModelID: r.upstream_model_id ?? "",
        protocol: r.protocol ?? "",
        priority: r.priority ?? 0,
        weight: r.weight || 100,
        enabled: r.enabled ?? true,
      })),
    );
  }, [model]);

  if (!model) return null;

  async function handleSave() {
    if (!model?.id) return;
    setSaving(true);
    try {
      await updateAiGatewayModel(
        { id: model.id },
        {
          name: name.trim() || model.name,
          enabled,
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
        },
      );
      toast.success("模型路由与定价已保存");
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
      <SheetContent className="flex w-full flex-col gap-0 sm:max-w-xl">
        <SheetHeader className="border-b px-6 py-4">
          <SheetTitle>路由与定价 · {model.name}</SheetTitle>
          <SheetDescription>
            统一模型 ID：<code className="text-xs">{model.code}</code>
            。数值越小的优先级越优先调用，同优先级按权重分配。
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
                <p className="text-muted-foreground text-xs">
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

          {/* Optional Pricing Mode */}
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
                      <p className="text-muted-foreground truncate text-xs">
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
                                ? { ...item, priority: Number(e.target.value) }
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
                                ? { ...item, weight: Number(e.target.value) }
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
        </div>

        <SheetFooter className="border-t px-6 py-3.5">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="mr-1.5 size-4 animate-spin" />}
            保存路由配置
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
