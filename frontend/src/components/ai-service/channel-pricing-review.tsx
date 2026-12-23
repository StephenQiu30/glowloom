"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  AlertCircleIcon,
  CalculatorIcon,
  CoinsIcon,
  InfoIcon,
  RefreshCwIcon,
} from "lucide-react";
import { releaseManaged } from "./gateway-labels";
import { estimateArkVideo, listAiGatewayModels } from "@/api/aiGateway";
import { microsPerCredit } from "@/components/billing/credit-amount";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { MediaPricingReview, canReviewMedia } from "./media-pricing-review";
import { DirectTextReview } from "./direct-text-review";
import { PublishedTerms } from "./model-routes-sheet";
import {
  CustomCatalogTariffForm,
  customTariffKind,
} from "./custom-catalog-tariff-form";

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
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
      <span className="text-muted-foreground">
        {example.resolution} · {example.ratio} · 参考{" "}
        {example.reference_seconds} 秒 · 输出 {example.output_seconds} 秒
      </span>
      {!requested ? (
        <Button size="sm" variant="outline" onClick={() => setRequested(true)}>
          <CalculatorIcon data-icon="inline-start" />
          试算方舟参考价
        </Button>
      ) : (
        <span
          role="status"
          className="inline-flex items-center gap-1.5 font-medium tabular-nums"
        >
          {isLoading ? (
            <>
              <Spinner />
              正在试算…
            </>
          ) : error || !data?.amount_cny ? (
            <span className="font-normal text-muted-foreground">
              暂无该规格的参考价
            </span>
          ) : (
            `官方预估 ¥${data.amount_cny}（不代表销售价）`
          )}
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
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          <div className="flex flex-col gap-3">
            {error ? (
              <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertTitle>计费信息加载失败</AlertTitle>
                <AlertDescription>
                  暂时无法读取计费信息，请刷新重试。
                </AlertDescription>
              </Alert>
            ) : !data ? (
              <div role="status" className="flex flex-col gap-3">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner />
                  <span>正在读取计费信息…</span>
                </div>
                <Card size="sm" className="shrink-0">
                  <CardHeader>
                    <Skeleton className="h-4 w-44" />
                    <Skeleton className="h-3.5 w-64" />
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-2/3" />
                  </CardContent>
                </Card>
              </div>
            ) : selections.length === 0 ? (
              <Empty className="border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <CoinsIcon />
                  </EmptyMedia>
                  <EmptyTitle>暂无待核对模型</EmptyTitle>
                  <EmptyDescription>
                    当前渠道未选择需要核对计费的模型。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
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
                  (model?.published_chat ?? model?.published_media)
                    ?.route_id === route.id;
                const title = item.display_name || item.upstream_model_id;
                const showSubtitle =
                  !!item.display_name &&
                  !!item.upstream_model_id &&
                  item.display_name !== item.upstream_model_id;
                return (
                  <Card
                    key={item.upstream_model_id}
                    size="sm"
                    className="shrink-0"
                  >
                    <CardHeader>
                      <CardTitle className="wrap-anywhere">{title}</CardTitle>
                      {showSubtitle && (
                        <CardDescription className="font-mono text-xs wrap-anywhere">
                          {item.upstream_model_id}
                        </CardDescription>
                      )}
                      <CardAction>
                        {!route || !managed ? (
                          <Badge variant="outline">待核对</Badge>
                        ) : active ? (
                          <Badge variant="default">已发布</Badge>
                        ) : (
                          <Badge variant="secondary">本渠道尚未发布价格</Badge>
                        )}
                      </CardAction>
                    </CardHeader>
                    <CardContent className="flex min-w-0 flex-col gap-3">
                      {route?.channel_preset_id === "volcengine_ark" &&
                        !route.can_review_media &&
                        model?.capability === "video" &&
                        item.upstream_model_id && (
                          <ArkReference model={item.upstream_model_id} />
                        )}
                      {!route || !managed ? (
                        <Alert>
                          <InfoIcon />
                          <AlertDescription>
                            请在「模型与路由」核对该模型的计费状态。
                          </AlertDescription>
                        </Alert>
                      ) : active && model ? (
                        <PublishedTerms model={model} />
                      ) : null}
                      {model &&
                      route &&
                      !active &&
                      canReviewMedia(model, route) ? (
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
                      ) : model &&
                        route &&
                        !active &&
                        customTariffKind(model, route) ? (
                        <CustomCatalogTariffForm
                          model={model}
                          route={route}
                          onRegistered={async () => {
                            await mutate();
                            await onSaved();
                          }}
                        />
                      ) : (
                        route &&
                        managed &&
                        !active && (
                          <Alert>
                            <InfoIcon />
                            <AlertDescription>
                              {!model?.enabled
                                ? "模型已停用，请先启用。"
                                : !route.enabled ||
                                    !route.channel_enabled ||
                                    !route.has_active_credential ||
                                    route.upstream_delisted
                                  ? "请检查渠道、密钥及上游授权。"
                                  : "计费规则待适配，暂不能发布。"}
                            </AlertDescription>
                          </Alert>
                        )
                      )}
                    </CardContent>
                  </Card>
                );
              })
            )}
          </div>
        </div>
        <DialogFooter className="shrink-0 flex-row justify-end">
          <Button
            variant="outline"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            {isValidating ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" />
            )}
            刷新计费信息
          </Button>
          <Button onClick={onClose}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
