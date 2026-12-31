"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { SaveIcon } from "lucide-react";
import {
  type GatewayBillingConfig,
  updateGatewayBillingConfig,
} from "./gateway-admin";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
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
import { Spinner } from "@/components/ui/spinner";

export function BillingConfigDialog({
  config,
  open,
  onOpenChange,
  onSaved,
}: {
  config?: GatewayBillingConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  const [fx, setFx] = useState(() => config?.usd_to_cny_rate || "8");
  const [multiplier, setMultiplier] = useState(
    () => config?.default_sale_multiplier || "1.1",
  );
  const [saving, setSaving] = useState(false);

  const fxNum = Number(fx);
  const multNum = Number(multiplier);
  const valid =
    Number.isFinite(fxNum) &&
    fxNum > 0 &&
    Number.isFinite(multNum) &&
    multNum > 0;
  const samplePurchaseCNY = valid ? fxNum : 0;
  const sampleSaleCNY = valid ? fxNum * multNum : 0;
  const sampleCredits = valid ? Math.ceil(sampleSaleCNY * 10) : 0;

  async function handleSave() {
    if (!valid) {
      toast.error("请输入大于 0 的美元汇率与默认倍率");
      return;
    }
    setSaving(true);
    try {
      await updateGatewayBillingConfig({
        usd_to_cny_rate: fx.trim(),
        default_sale_multiplier: multiplier.trim(),
      });
      toast.success("全局计费基准已更新");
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>全局计费基准</DialogTitle>
          <DialogDescription>
            所有跟随全局汇率和默认倍率的模型自动继承此配置，无需逐个手填。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-1">
          <div className="rounded-lg border bg-muted/40 px-3.5 py-2.5 text-sm">
            <Typeset as="div" className="font-medium">
              账本积分基准（固定）
            </Typeset>
            <Typeset
              as="div"
              className="mt-0.5 text-muted-foreground tabular-nums"
            >
              1 元 = 10 积分（1 积分 = 0.1 元，结算向上取整）
            </Typeset>
          </div>

          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="gw-global-fx">
                美元汇率（1 USD 兑换人民币）
              </FieldLabel>
              <Input
                id="gw-global-fx"
                type="number"
                min="0.0001"
                step="any"
                value={fx}
                onChange={(e) => setFx(e.target.value)}
                placeholder="例如 8"
              />
              <FieldDescription>
                用于将美元计价上游（OpenAI / Anthropic / OpenRouter
                等）自动折算为人民币。
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="gw-global-mult">默认销售倍率</FieldLabel>
              <Input
                id="gw-global-mult"
                type="number"
                min="0.0001"
                step="0.05"
                value={multiplier}
                onChange={(e) => setMultiplier(e.target.value)}
                placeholder="例如 1.1"
              />
              <FieldDescription>
                1.0 表示按成本平价，1.1 表示默认加价 10%；单模型可单独覆写。
              </FieldDescription>
            </Field>
          </FieldGroup>

          {valid && (
            <div className="rounded-lg border px-3.5 py-2.5 text-xs text-muted-foreground tabular-nums">
              示例：官方 $1 / 1M Token → 采购 ¥{samplePurchaseCNY.toFixed(2)} →
              售价 ¥{sampleSaleCNY.toFixed(2)} →{" "}
              <Typeset as="span" className="font-medium text-foreground">
                {sampleCredits} 积分
              </Typeset>
            </div>
          )}
        </div>

        <DialogFooter className="flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || !valid}
          >
            {saving ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SaveIcon data-icon="inline-start" />
            )}
            保存基准
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
