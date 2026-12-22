"use client";

import { useState } from "react";
import { previewMediaRoute, confirmMediaRoute } from "@/api/aiGateway";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  const [multiplier, setMultiplier] = useState("1");
  const [preview, setPreview] = useState<API.MediaRoutePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [published, setPublished] = useState(false);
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
  if (published) return <p role="status">已发布线路与价格</p>;
  return (
    <section className="flex min-w-0 flex-col gap-3 border-t py-3 text-sm">
      <h4 className="font-medium wrap-anywhere">
        {route.channel_name} · {route.upstream_model_id}
      </h4>
      <p className="text-muted-foreground">
        {image
          ? "按输出像素档位、张数和计费参考图计价。"
          : "按分辨率及有无参考视频选价，按实际视频 Token 结算。"}
        采购采用官方人民币价，销售倍率 1 表示同价。
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Label className="grid min-w-0 flex-1 gap-1">
          销售倍率
          <Input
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
        </Label>
        {!preview && (
          <Button
            type="button"
            disabled={busy || !(Number(multiplier) > 0)}
            onClick={run}
          >
            {busy ? "试算中…" : "试算价格与积分"}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {preview && (
        <>
          <div className="grid gap-1 rounded-lg bg-muted p-3 tabular-nums">
            <p className="font-medium">预计 {preview.credits} 积分</p>
            <p>{preview.example}</p>
            <p>
              采购 ¥{Number(preview.purchase_micros) / 1e6} · 销售 ¥
              {Number(preview.sale_micros) / 1e6}
            </p>
          </div>
          <p>{preview.modes?.map(creationModeLabel).join(" · ")}</p>
          {!!preview.free_references && (
            <p>前 {preview.free_references} 张参考图免费</p>
          )}
          <ModelUnitPrices image={image} items={mediaPriceRows(preview)} />
          <a
            className="w-fit underline underline-offset-4"
            href={preview.source}
            target="_blank"
            rel="noreferrer"
          >
            官方计费说明 · {preview.observed}
          </a>
          <p className="text-muted-foreground">
            确认后只读核对账号目录，并将新请求切换到此线路和售价。不会发起生成。
          </p>
          <Button type="button" disabled={busy} onClick={run}>
            {busy ? "核对中…" : "确认计费并发布"}
          </Button>
        </>
      )}
    </section>
  );
}
