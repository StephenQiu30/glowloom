"use client";
import { Typeset } from "@/components/ui/typeset";
import { audioRateLabel } from "./model-unit-prices";
import { useState } from "react";
import {
  confirmDirectText,
  confirmMediaRoute,
  previewDirectText,
  previewMediaRoute,
} from "@/api/aiGateway";
import type { GatewayBillingConfig } from "./gateway-admin";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableRow,
  TableCell,
  TableHead,
  TableHeader,
} from "@/components/ui/table";

const labels: Partial<Record<keyof API.TextUnitPrices, string>> = {
  input: "输入",
  cached_input: "缓存命中",
  cache_write: "缓存写入",
  output: "输出",
  long_input: "长上下文输入",
  long_output: "长上下文输出",
  long_cached: "长上下文缓存命中",
  long_write: "长上下文缓存写入",
};
function textRows(band?: API.BandExample, prefix = "") {
  return (Object.keys(labels) as (keyof API.TextUnitPrices)[]).flatMap((key) =>
    band?.purchase?.[key]
      ? [
          {
            metric: prefix + labels[key],
            purchase: band.purchase[key],
            sale: band.sale?.[key],
          },
        ]
      : [],
  );
}
function metricName(metric: string) {
  if (metric === "input") return "输入 · 每百万 Token";
  if (metric === "output") return "输出 · 每百万 Token";
  const audio = audioRateLabel(metric);
  if (audio) return audio;
  if (metric === "image.output.0") return "生成图 · 其余规格";
  if (metric === "image.layer.0") return "图层 · 其余规格";
  return metric
    .replace("video.output.", "无参考视频 · 每百万 Token · ")
    .replace("video.reference.", "含参考视频 · 每百万 Token · ")
    .replace("image.reference", "参考图")
    .replace("image.output.", "生成图 · 像素 ≤ ")
    .replace("image.layer.", "图层 · 像素 ≤ ");
}
export function OfficialReview({
  modelID,
  route,
  config,
  onPublished,
}: {
  modelID: string;
  route: API.LogicalModelRoute;
  config?: GatewayBillingConfig;
  onPublished: () => Promise<void>;
}) {
  const [multiplier, setMultiplier] = useState(
    config?.default_sale_multiplier ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<
    API.MediaRoutePreview | API.DirectPreview
  >();
  const fx =
    route.review_currency === "USD" ? config?.usd_to_cny_rate : undefined;
  async function submit() {
    setBusy(true);
    try {
      if (preview?.confirmation) {
        const confirm = route.can_review_media
          ? confirmMediaRoute
          : confirmDirectText;
        await confirm(preview.confirmation);
        setPreview(undefined);
        toast.success("已发布");
        await onPublished();
        return;
      }
      const body = { model_id: modelID, route_id: route.id, multiplier, fx };
      setPreview(
        route.can_review_media
          ? await previewMediaRoute(body)
          : await previewDirectText({
              ...body,
              uncached_input: 1000,
              output: 500,
            }),
      );
    } catch (e) {
      setPreview(undefined);
      toast.error(e instanceof Error ? e.message : "核价失败，请重新试算");
    } finally {
      setBusy(false);
    }
  }
  const text = preview && "peak" in preview ? preview : undefined;
  const media = preview && "rates" in preview ? preview : undefined;
  const off = text?.off_peak?.purchase?.input ? text.off_peak : undefined;
  const rows = media?.rates ?? [
    ...textRows(text?.peak, off ? "高峰 · " : ""),
    ...textRows(off, "空闲 · "),
  ];
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <Typeset as="div" variant="label">
        {route.channel_name} · {route.upstream_model_id}
      </Typeset>
      <Field>
        <FieldLabel htmlFor={route.id}>
          销售倍率{fx && " · 美元汇率 " + fx}
        </FieldLabel>
        <Input
          id={route.id}
          inputMode="decimal"
          disabled={busy}
          value={multiplier}
          onChange={(e) => {
            setMultiplier(e.target.value);
            setPreview(undefined);
          }}
        />
      </Field>
      {preview && (
        <>
          <a
            className="text-sm underline"
            href={preview.source}
            target="_blank"
            rel="noreferrer"
          >
            计费来源 · {preview.observed}
          </a>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>计费项</TableHead>
                <TableHead>采购（元）</TableHead>
                <TableHead>采购价 × {multiplier}（元）</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.metric}>
                  <TableCell>{metricName(row.metric)}</TableCell>
                  <TableCell>{row.purchase}</TableCell>
                  <TableCell>{row.sale}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Typeset variant="body">
            {media ? (
              media.example + " · " + media.credits + " 积分"
            ) : (
              <>
                单价按百万 Token。输入 1,000、输出 500 Token 预计
                {off ? "高峰 " : " "}
                {text?.peak?.credits} 积分
                {off && "，空闲 " + off.credits + " 积分"}
              </>
            )}
          </Typeset>
        </>
      )}
      <Button
        type="button"
        disabled={
          busy || !multiplier || (!fx && route.review_currency === "USD")
        }
        onClick={() => void submit()}
      >
        {busy
          ? "处理中…"
          : preview?.confirmation
            ? "按公示价采购并发布"
            : "试算积分"}
      </Button>
    </section>
  );
}
