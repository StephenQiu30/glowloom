"use client";

import { useId, useState } from "react";
import {
  CalculatorIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  RotateCcwIcon,
} from "lucide-react";
import { confirmDirectText, previewDirectText } from "@/api/aiGateway";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/feedback/notification";

const defaults = {
  multiplier: "1",
  uncached_input: "10000",
  cached_input: "2000",
  cache_write: "0",
  output: "1000",
};
const labels = {
  multiplier: "销售倍率",
  uncached_input: "未命中输入",
  cached_input: "缓存命中",
  cache_write: "缓存写入",
  output: "输出 Token",
};
function rates(value?: API.TextUnitPrices) {
  if (value?.long_from)
    return (
      <>
        {[
          value.input,
          value.cached_input,
          value.cache_write,
          value.output,
        ].join(" / ")}{" "}
        元<br />
        长上下文{" "}
        {[
          value.long_input,
          value.long_cached,
          value.long_write,
          value.long_output,
        ].join(" / ")}
      </>
    );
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
  const idPrefix = useId();
  const usd = route.review_currency === "USD";
  const [fx, setFx] = useState("");
  const [fields, setFields] = useState(defaults);
  const [preview, setPreview] = useState<API.DirectPreview>();
  const [tiered, setTiered] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run(confirm: boolean) {
    setBusy(true);
    try {
      if (confirm && preview?.confirmation) {
        await confirmDirectText(preview.confirmation);
        toast.success("线路与价格已发布");
        onPublished();
      } else {
        const result = await previewDirectText({
          model_id: model.id,
          route_id: route.id,
          multiplier: fields.multiplier,
          ...(usd ? { fx } : {}),
          uncached_input: Number(fields.uncached_input),
          cached_input: Number(fields.cached_input),
          ...(tiered ? { cache_write: Number(fields.cache_write) } : {}),
          output: Number(fields.output),
        });
        setTiered(Boolean(result.peak?.sale?.long_from));
        setPreview(result);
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
    <section className="flex min-w-0 flex-col gap-3 text-sm">
      <Separator />
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">单渠道直连 · {route.channel_name}</h3>
          <Badge variant="outline">{usd ? "USD 折算" : "CNY 直算"}</Badge>
        </div>
        <p className="text-muted-foreground">
          按百万 Token 计价，
          {usd ? "美元官方价按汇率折算为人民币。" : "采购使用官方人民币价。"}
          销售倍率 1 为同价。试算不调用模型。
        </p>
      </div>
      <FieldSet disabled={busy}>
        <FieldGroup className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          {usd && (
            <Field data-disabled={busy || undefined} className="col-span-full">
              <FieldLabel htmlFor={`${idPrefix}-fx`}>
                美元汇率（1 美元兑换人民币）
              </FieldLabel>
              <Input
                id={`${idPrefix}-fx`}
                type="number"
                min="0.000001"
                step="any"
                value={fx}
                disabled={busy}
                onChange={(e) => {
                  setFx(e.target.value);
                  setPreview(undefined);
                }}
              />
            </Field>
          )}
          {(Object.keys(defaults) as Array<keyof typeof defaults>)
            .filter((k) => tiered || k !== "cache_write")
            .map((k) => (
              <Field key={k} data-disabled={busy || undefined}>
                <FieldLabel htmlFor={`${idPrefix}-${k}`}>
                  {labels[k]}
                </FieldLabel>
                <Input
                  id={`${idPrefix}-${k}`}
                  type="number"
                  min={k === "multiplier" ? 0.000001 : 0}
                  step={k === "multiplier" ? "any" : 1}
                  value={fields[k]}
                  disabled={busy}
                  onChange={(e) => {
                    setFields({ ...fields, [k]: e.target.value });
                    setPreview(undefined);
                  }}
                />
              </Field>
            ))}
        </FieldGroup>
      </FieldSet>
      <div className="flex flex-wrap gap-2">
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
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <CalculatorIcon data-icon="inline-start" />
          )}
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
          <RotateCcwIcon data-icon="inline-start" />
          重置样本
        </Button>
      </div>
      {preview && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1 rounded-lg border bg-muted/40 p-3">
            <p className="font-medium wrap-anywhere">
              {preview.snapshot}
              {!usd && " · 非思考文本"}
            </p>
            <p className="text-muted-foreground tabular-nums">
              上下文 {preview.context_tokens} · 最大输出{" "}
              {preview.max_output_tokens}
            </p>
            <a
              className="inline-flex w-fit items-center gap-1 text-muted-foreground underline underline-offset-4 hover:text-foreground"
              target="_blank"
              rel="noreferrer"
              href={preview.source}
            >
              官方价格 · {preview.observed}
              <ExternalLinkIcon className="size-3.5" />
            </a>
          </div>
          <p className="text-muted-foreground">
            {tiered ? (
              <>
                输入达到 {preview.peak?.sale?.long_from} Token
                时整单按长上下文计价。每百万 Token 依次为未命中输入 / 缓存命中 /
                缓存写入 / 输出。
              </>
            ) : (
              "单价依次为未命中输入 / 缓存命中 / 输出。"
            )}
            {!usd &&
              "北京时间工作日 09–12 时、14–18 时为高峰，法定节假日除外。"}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["peak", "off_peak"] as const).map((k) => {
              const b = preview[k];
              if (!b || (usd && k === "off_peak")) return null;
              return (
                <Card key={k} size="sm" className="tabular-nums">
                  <CardHeader>
                    <CardTitle>
                      {usd ? "标准价" : k === "peak" ? "高峰" : "空闲"} ·{" "}
                      {b.credits} 积分
                    </CardTitle>
                    <CardDescription>
                      样本采购 {Number(b.purchase_micros) / 1e6} 元 · 销售{" "}
                      {Number(b.sale_micros) / 1e6} 元 · 差额{" "}
                      {(Number(b.sale_micros) - Number(b.purchase_micros)) /
                        1e6}{" "}
                      元
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-1 wrap-anywhere">
                    <span>采购 {rates(b.purchase)} 元</span>
                    <span>销售 {rates(b.sale)} 元</span>
                  </CardContent>
                </Card>
              );
            })}
          </div>
          <p className="text-muted-foreground">
            确认后只读核对账号目录并切换新请求的线路与价格。已有请求保留原价。
          </p>
          <div className="flex justify-end">
            <Button
              type="button"
              disabled={busy || !preview.confirmation}
              onClick={() => void run(true)}
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <CheckCircle2Icon data-icon="inline-start" />
              )}
              核验账号并确认发布
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
