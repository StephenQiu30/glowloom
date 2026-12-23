"use client";

import { useId, useState } from "react";
import {
  AlertCircleIcon,
  CalculatorIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
} from "lucide-react";
import { previewMediaRoute, confirmMediaRoute } from "@/api/aiGateway";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/feedback/notification";
import { creationModeLabel } from "@/components/generation/creation-contract";
import { mediaPriceRows, ModelUnitPrices } from "./model-unit-prices";

export function canReviewMedia(
  model: API.LogicalModel,
  route: API.LogicalModelRoute,
) {
  return !!(
    model.id &&
    model.enabled &&
    (model.capability === "image" || model.capability === "video") &&
    route.id &&
    route.can_review_media &&
    route.channel_enabled &&
    route.enabled &&
    route.has_active_credential &&
    !route.upstream_delisted
  );
}
export function MediaPricingReview({
  model,
  route,
  onPublished,
}: {
  model: API.LogicalModel;
  route: API.LogicalModelRoute;
  onPublished: () => void;
}) {
  const idPrefix = useId();
  const [multiplier, setMultiplier] = useState("1");
  const [preview, setPreview] = useState<API.MediaRoutePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [published, setPublished] = useState(false);
  const usd = route.review_currency === "USD";
  const [fx, setFx] = useState("");
  const image = model.capability === "image";
  async function run() {
    if (busy || published) return;
    setBusy(true);
    setError("");
    const cmd = preview?.confirmation;
    try {
      if (cmd) {
        const result = await confirmMediaRoute(cmd);
        if (!result?.release_id) throw new Error();
        setPublished(true);
        toast.success("已发布线路与价格");
        onPublished();
      } else {
        const result = await previewMediaRoute({
          model_id: model.id,
          route_id: route.id,
          multiplier,
          ...(usd ? { fx } : {}),
        });
        if (
          !result.confirmation?.proof ||
          !result.rates?.length ||
          result.rates.some((r) => !r.metric || !r.sale || !r.purchase) ||
          result.purchase_micros == null ||
          result.sale_micros == null ||
          result.credits == null
        )
          throw new Error();
        setPreview(result);
      }
    } catch {
      setPreview(undefined);
      setError(
        cmd
          ? "未确认发布结果。请刷新线路，核对账号权限后重新试算。"
          : "暂时无法试算，请核对倍率、上游型号和官方价目。",
      );
    } finally {
      setBusy(false);
    }
  }
  if (published)
    return (
      <Alert>
        <CheckCircle2Icon />
        <AlertDescription role="status">已发布线路与价格</AlertDescription>
      </Alert>
    );
  return (
    <section className="flex min-w-0 flex-col gap-3 text-sm">
      <Separator />
      <div className="flex flex-col gap-1">
        <h4 className="font-medium wrap-anywhere">
          {route.channel_name} · {route.upstream_model_id}
        </h4>
        <p className="text-muted-foreground">
          {usd
            ? "按文本输入和图像输出 Token 计价。"
            : image
              ? "按输出像素档位、张数和计费参考图计价。"
              : "按分辨率及有无参考视频选价，按实际视频 Token 结算。"}
          {usd ? "按美元汇率折算采购价，" : "采购采用官方人民币价，"}销售倍率 1
          表示同价。
        </p>
      </div>
      <FieldGroup className="flex-row flex-wrap items-end gap-3">
        {usd && (
          <Field data-disabled={busy || undefined} className="min-w-36 flex-1">
            <FieldLabel htmlFor={`${idPrefix}-fx`}>美元汇率</FieldLabel>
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
                setError("");
              }}
            />
          </Field>
        )}
        <Field data-disabled={busy || undefined} className="min-w-36 flex-1">
          <FieldLabel htmlFor={`${idPrefix}-multiplier`}>销售倍率</FieldLabel>
          <Input
            id={`${idPrefix}-multiplier`}
            type="number"
            min="0.000001"
            step="any"
            disabled={busy}
            value={multiplier}
            onChange={(e) => {
              setMultiplier(e.target.value);
              setPreview(undefined);
              setError("");
            }}
          />
        </Field>
        {!preview && (
          <Button
            type="button"
            disabled={
              busy || (usd && !(Number(fx) > 0)) || !(Number(multiplier) > 0)
            }
            onClick={run}
          >
            {busy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <CalculatorIcon data-icon="inline-start" />
            )}
            {busy ? "试算中…" : "试算价格与积分"}
          </Button>
        )}
      </FieldGroup>
      {error && (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {preview && (
        <div className="flex flex-col gap-3">
          <Card size="sm" className="bg-muted/40">
            <CardHeader>
              <CardTitle className="tabular-nums">
                预计 {preview.credits} 积分
              </CardTitle>
              {preview.example && (
                <CardDescription>{preview.example}</CardDescription>
              )}
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 text-muted-foreground tabular-nums">
              <span>
                采购 ¥{Number(preview.purchase_micros) / 1e6} · 销售 ¥
                {Number(preview.sale_micros) / 1e6}
              </span>
              {!!preview.free_references && (
                <Badge variant="secondary">
                  前 {preview.free_references} 张参考图免费
                </Badge>
              )}
            </CardContent>
          </Card>
          {!!preview.modes?.length && (
            <div className="flex flex-wrap gap-1.5">
              {preview.modes.map((mode) => (
                <Badge key={mode} variant="outline">
                  {creationModeLabel(mode)}
                </Badge>
              ))}
            </div>
          )}
          <ModelUnitPrices image={image} items={mediaPriceRows(preview)} />
          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
            <a
              className="inline-flex w-fit items-center gap-1 underline underline-offset-4 hover:text-foreground"
              href={preview.source}
              target="_blank"
              rel="noreferrer"
            >
              官方计费说明 · {preview.observed}
              <ExternalLinkIcon className="size-3.5" />
            </a>
          </div>
          <p className="text-muted-foreground">
            确认后只读核对账号目录，并将新请求切换到此线路和售价。不会发起生成。
          </p>
          <div className="flex justify-end">
            <Button type="button" disabled={busy} onClick={run}>
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <CheckCircle2Icon data-icon="inline-start" />
              )}
              {busy ? "核对中…" : "确认计费并发布"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
