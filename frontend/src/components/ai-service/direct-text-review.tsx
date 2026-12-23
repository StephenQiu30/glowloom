"use client";
import { FieldSet } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { useState } from "react";
import { confirmDirectText, previewDirectText } from "@/api/aiGateway";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/feedback/notification";

const defaults = {
  multiplier: "1",
  uncached_input: "10000",
  cached_input: "2000",
  output: "1000",
};
const labels = {
  multiplier: "销售倍率",
  uncached_input: "未命中输入",
  cached_input: "缓存命中",
  output: "输出 Token",
};
function rates(value?: API.TextUnitPrices) {
  return [value?.input, value?.cached_input, value?.output].join(" / ");
}
export function DirectTextReview({
  model,
  route,
  onPublished,
}: {
  model: API.LogicalModel;
  route: API.LogicalModelRoute;
  onPublished: () => void;
}) {
  const usd = route.review_currency === "USD";
  const [fx, setFx] = useState("");
  const [fields, setFields] = useState(defaults);
  const [preview, setPreview] = useState<API.DirectPreview>();
  const [busy, setBusy] = useState(false);
  async function run(confirm: boolean) {
    setBusy(true);
    try {
      if (confirm && preview?.confirmation) {
        await confirmDirectText(preview.confirmation);
        toast.success("线路与价格已发布");
        onPublished();
      } else {
        setPreview(
          await previewDirectText({
            model_id: model.id,
            route_id: route.id,
            multiplier: fields.multiplier,
            ...(usd ? { fx } : {}),
            uncached_input: Number(fields.uncached_input),
            cached_input: Number(fields.cached_input),
            output: Number(fields.output),
          }),
        );
      }
    } catch {
      setPreview(undefined);
      toast.error(
        confirm
          ? "发布未完成，请刷新线路、核对账号授权后重新试算"
          : "无法试算，请检查模型规格、倍率和 Token 数",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex min-w-0 flex-col gap-3 border-t pt-4 text-sm">
      <h3 className="font-medium">单渠道直连 · {route.channel_name}</h3>
      <p className="text-muted-foreground">
        按百万 Token 计价，
        {usd ? "美元官方价按汇率折算为人民币。" : "采购使用官方人民币价。"}
        销售倍率 1 为同价。试算不调用模型。
      </p>
      <FieldSet disabled={busy} className="grid min-w-0 grid-cols-2 gap-3">
        {usd && (
          <Label className="col-span-full grid gap-1">
            美元汇率（1 美元兑换人民币）
            <Input
              type="number"
              min="0.000001"
              step="any"
              value={fx}
              onChange={(e) => {
                setFx(e.target.value);
                setPreview(undefined);
              }}
            />
          </Label>
        )}
        {(Object.keys(defaults) as Array<keyof typeof defaults>).map((k) => (
          <Label key={k} className="grid min-w-0 gap-1">
            {labels[k]}
            <Input
              type="number"
              min={k === "multiplier" ? 0.000001 : 0}
              step={k === "multiplier" ? "any" : 1}
              value={fields[k]}
              onChange={(e) => {
                setFields({ ...fields, [k]: e.target.value });
                setPreview(undefined);
              }}
            />
          </Label>
        ))}
      </FieldSet>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={
            busy ||
            (usd && !(Number(fx) > 0)) ||
            Object.values(fields).some((v) => !v)
          }
          onClick={() => void run(false)}
        >
          价格试算
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setFields(defaults);
            setFx("");
            setPreview(undefined);
          }}
        >
          重置样本
        </Button>
      </div>
      {preview && (
        <>
          <p className="wrap-anywhere">
            {preview.snapshot} · 非思考文本
            <br />
            上下文 {preview.context_tokens} · 最大输出{" "}
            {preview.max_output_tokens}
          </p>
          <a
            className="underline"
            target="_blank"
            rel="noreferrer"
            href={preview.source}
          >
            官方价格 · {preview.observed}
          </a>
          <p className="text-muted-foreground">
            单价依次为未命中输入 / 缓存命中 / 输出。
            {!usd &&
              "北京时间工作日 09–12 时、14–18 时为高峰，法定节假日除外。"}
          </p>
          {(["peak", "off_peak"] as const).map((k) => {
            const b = preview[k];
            if (!b || (usd && k === "off_peak")) return null;
            return (
              <div
                key={k}
                className="grid gap-1 rounded-lg border p-3 wrap-anywhere tabular-nums"
              >
                <strong>
                  {usd ? "标准价" : k === "peak" ? "高峰" : "空闲"} ·{" "}
                  {b.credits} 积分
                </strong>
                <span>采购 {rates(b.purchase)} 元</span>
                <span>销售 {rates(b.sale)} 元</span>
                <span className="text-muted-foreground">
                  样本采购 {Number(b.purchase_micros) / 1e6} 元 · 销售{" "}
                  {Number(b.sale_micros) / 1e6} 元 · 差额{" "}
                  {(Number(b.sale_micros) - Number(b.purchase_micros)) / 1e6} 元
                </span>
              </div>
            );
          })}
          <p>
            确认后只读核对账号目录并切换新请求的线路与价格。已有请求保留原价。
          </p>
          <Button
            type="button"
            disabled={busy || !preview.confirmation}
            onClick={() => void run(true)}
          >
            核验账号并确认发布
          </Button>
        </>
      )}
    </section>
  );
}
