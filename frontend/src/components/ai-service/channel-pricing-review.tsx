"use client";

import { useState } from "react";
import useSWR from "swr";
import { releaseManaged } from "./gateway-labels";
import { estimateArkVideo, listAiGatewayModels } from "@/api/aiGateway";
import { microsPerCredit } from "@/components/billing/credit-amount";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MediaPricingReview, canReviewMedia } from "./media-pricing-review";
import { DirectTextReview } from "./direct-text-review";
import { PublishedTerms } from "./model-routes-sheet";

// Fixed comparison scenario only. Never derive a sale price from rounded CNY.
const example = {
  resolution: "720p",
  ratio: "16:9",
  reference_seconds: 5,
  output_seconds: 15,
  count: 1,
};
function ArkReference({ model }: { model: string }) {
  const [requested, setRequested] = useState(false);
  const { data, error, isLoading } = useSWR(
    requested ? ["ark-reference", model] : null,
    () => estimateArkVideo({ ...example, model }),
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span>
        {example.resolution} · {example.ratio} · 参考{" "}
        {example.reference_seconds} 秒 · 输出 {example.output_seconds} 秒
      </span>
      {!requested ? (
        <Button size="sm" variant="outline" onClick={() => setRequested(true)}>
          试算方舟参考价
        </Button>
      ) : (
        <span role="status">
          {isLoading
            ? "正在试算…"
            : error || !data?.amount_cny
              ? "暂无该规格的参考价"
              : `官方预估 ¥${data.amount_cny}（不代表销售价）`}
        </span>
      )}
    </div>
  );
}

export function ChannelPricingReview({
  channelID,
  selections,
  onClose,
  onSaved,
}: {
  channelID: string;
  selections: API.ChannelModelSelection[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [session] = useState(() => crypto.randomUUID());
  const { data, error, mutate, isValidating } = useSWR(
    ["channel-pricing", channelID, session],
    async () => (await listAiGatewayModels()).models ?? [],
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90dvh] min-h-0 flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>确认计费与积分</DialogTitle>
          <DialogDescription>
            连接已保存。核对官方计费、采购价和销售价后发布。按销售金额换算，1
            积分 = {microsPerCredit / 1_000_000} 元。
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6">
          {error ? (
            <p role="alert">暂时无法读取计费信息，请刷新重试。</p>
          ) : !data ? (
            <p role="status">正在读取计费信息…</p>
          ) : (
            selections.map((item) => {
              const match = (r: API.LogicalModelRoute) =>
                r.channel_id === channelID &&
                !!item.upstream_model_id &&
                r.upstream_model_id === item.upstream_model_id;
              const model = data.find((m) =>
                (m.configured_routes ?? m.routes)?.some(match),
              );
              const route = (model?.configured_routes ?? model?.routes)?.find(
                match,
              );
              const managed = model && releaseManaged(model);
              const active =
                !!route?.id &&
                (model?.published_chat ?? model?.published_media)?.route_id ===
                  route.id;
              return (
                <section
                  key={item.upstream_model_id}
                  className="grid min-w-0 gap-3 border-b py-4 last:border-0"
                >
                  <h3 className="font-medium wrap-anywhere">
                    {item.display_name || item.upstream_model_id}
                  </h3>
                  {route?.channel_preset_id === "volcengine_ark" &&
                    !route.can_review_media &&
                    model?.capability === "video" &&
                    item.upstream_model_id && (
                      <ArkReference model={item.upstream_model_id} />
                    )}
                  {!route || !managed ? (
                    <p className="text-sm">
                      请在「模型与路由」核对该模型的计费状态。
                    </p>
                  ) : active && model ? (
                    <PublishedTerms model={model} />
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      本渠道尚未发布价格
                    </p>
                  )}
                  {model && route && !active && canReviewMedia(model, route) ? (
                    <MediaPricingReview
                      model={model}
                      route={route}
                      onPublished={() => {
                        void mutate();
                        void onSaved();
                      }}
                    />
                  ) : model?.enabled &&
                    route?.can_review_text &&
                    route.id &&
                    !active ? (
                    <DirectTextReview
                      route={route}
                      model={model}
                      onPublished={() => {
                        void mutate();
                        void onSaved();
                      }}
                    />
                  ) : (
                    route &&
                    managed &&
                    !active && (
                      <p className="text-sm">
                        {!model?.enabled
                          ? "模型已停用，请先启用。"
                          : !route.enabled ||
                              !route.channel_enabled ||
                              !route.has_active_credential ||
                              route.upstream_delisted
                            ? "请检查渠道、密钥及上游授权。"
                            : "计费规则待适配，暂不能发布。"}
                      </p>
                    )
                  )}
                </section>
              );
            })
          )}
        </div>
        <DialogFooter className="shrink-0 flex-row justify-end">
          <Button
            variant="outline"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            刷新计费信息
          </Button>
          <Button onClick={onClose}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
