import { Typeset } from "@/components/ui/typeset";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { formatBillingMicros } from "@/components/billing/billing-outcome";
import { ChevronDown } from "lucide-react";
import { creditAuthorization } from "./contracts";

const unitLabels: Record<string, string> = {
  per_request: "每次请求",
  per_image: "每张图片",
  per_second: "每秒",
  per_1k_tokens: "每千 Token",
  per_million_video_tokens: "每百万视频 Token",
  per_1k_chars: "每千字符",
};

/** Renders server-calculated factors. It never calculates or authorizes a quote. */
export function QuoteCostDetail({
  amount,
  detail,
  summaryOnly = false,
}: {
  amount?: number | null;
  detail?: Record<string, unknown> | null;
  summaryOnly?: boolean;
  preview?: {
    amount_kind?: string;
    confirmable?: boolean;
    unit?: string;
    currency?: string;
  };
}) {
  const authorization = creditAuthorization(detail, amount);
  const known =
    typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0;
  const exact = detail?.exact_credits;
  const exactCredits =
    typeof exact === "string" && /^(0|[1-9]\d*)(\.\d{1,5})?$/.test(exact)
      ? exact
      : null;
  const max = detail?.max_charge_credits;
  const cap =
    typeof max === "string" && /^(0|[1-9]\d*)(\.\d{1,5})?$/.test(max)
      ? max
      : null;
  if (
    authorization === null ||
    (!authorization && !known && exactCredits === null)
  )
    return (
      <Typeset variant="muted" role="status">
        费用待确认
      </Typeset>
    );
  const credits = detail?.estimated_credits;
  const knownCredits =
    typeof credits === "number" &&
    Number.isSafeInteger(credits) &&
    credits >= 0;
  const billsActualUsage = detail?.amount_kind === "actual_usage";
  const summary = authorization
    ? authorization.supplement
      ? `本次预占 ${authorization.reserved} 积分，最多扣 ${authorization.authorized} 积分`
      : `本次预占 ${authorization.reserved} 积分，实扣不超预占额`
    : billsActualUsage && !knownCredits && exactCredits !== null
      ? `本次预占 ${exactCredits} 积分`
      : cap !== null &&
          cap === exactCredits &&
          !knownCredits &&
          (detail?.amount_kind === "maximum" ||
            detail?.pricing_strategy === "original_duration_v1")
        ? `最多扣 ${exactCredits} 积分`
        : exactCredits !== null
          ? `预计消耗 ${exactCredits} 积分`
          : knownCredits
            ? `预计消耗 ${credits} 积分`
            : `预计预留 ${formatBillingMicros(amount)}`;
  if (summaryOnly) return <Typeset>{summary}</Typeset>;

  const videoEstimateIsCap =
    detail?.unit === "per_million_video_tokens" &&
    knownCredits &&
    cap === String(credits);
  const factors = detail?.multipliers;
  const namedFactors: Record<string, string | number> = {};
  if (factors && typeof factors === "object" && !Array.isArray(factors)) {
    for (const [key, value] of Object.entries(factors)) {
      if (
        typeof value !== "number" &&
        (typeof value !== "string" || !value.trim())
      )
        continue;
      if (key.startsWith("mode_") && key.length > 5)
        namedFactors[`模式系数（${key.slice(5)}）`] = value;
      if (key.startsWith("resolution_") && key.length > 11)
        namedFactors[`分辨率系数（${key.slice(11)}）`] = value;
    }
  }
  return (
    <section
      className="flex min-w-0 flex-col gap-2 text-sm"
      aria-label="本次费用"
    >
      <Typeset>{summary}</Typeset>
      {billsActualUsage && (!authorization || authorization.supplement) && (
        <Typeset className="text-muted-foreground">按实际用量扣费</Typeset>
      )}
      {cap !== null &&
        detail?.unit === "per_million_video_tokens" &&
        !videoEstimateIsCap && (
          <Typeset className="text-muted-foreground">
            本次最多扣 {cap} 积分
          </Typeset>
        )}
      {typeof detail?.before_discount_credits === "number" && (
        <Typeset className="text-muted-foreground">
          折前 {detail.before_discount_credits} 积分
        </Typeset>
      )}
      <Collapsible className="min-w-0">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="group/collapsible"
          >
            费用说明
            <ChevronDown
              data-icon="inline-end"
              className="transition-transform group-data-[state=open]/collapsible:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="flex flex-col gap-3 pt-3">
            {known &&
              (knownCredits || exactCredits !== null) &&
              !videoEstimateIsCap &&
              !billsActualUsage && (
                <Typeset>预计预留 {formatBillingMicros(amount)}</Typeset>
              )}
            <Typeset className="text-muted-foreground">
              {authorization && !authorization.supplement
                ? "按实际用量扣费，未用的积分自动释放。"
                : billsActualUsage
                  ? "先预占预计积分，结算时按实际用量扣费。余额不足时，结果待扣费。"
                  : cap !== null
                    ? `本次最多扣 ${cap} 积分，按实际用量结算。费用待核查时保留冻结。`
                    : "预留金额仅供参考，最终按实际用量结算。"}
              {exactCredits === null && knownCredits
                ? "积分按本次报价规则向上取整。"
                : ""}
            </Typeset>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 break-words">
              {Object.entries({
                价格版本: detail?.price_version_no,
                计费单位:
                  typeof detail?.unit === "string"
                    ? detail.unit === "per_second" &&
                      typeof detail.unit_quantity === "number" &&
                      detail.unit_quantity > 1
                      ? `每${detail.unit_quantity}秒`
                      : (unitLabels[detail.unit] ?? detail.unit)
                    : undefined,
                "单价（元）": detail?.sale_unit_cny,
                "单价（原币）": detail?.unit_price,
                "单价（原币微单位）": detail?.unit_price_micros,
                [detail?.amount_kind === "maximum" ? "报价用量上限" : "数量"]:
                  detail?.quantity,
                最多输出张数: detail?.max_outputs,
                输出数: detail?.outputs,
                币种: detail?.currency,
                冻结汇率: detail?.fx_rate_to_cny,
                销售倍率: detail?.markup_multiplier,
                折扣系数: detail?.discount_factor,
                ...namedFactors,
                参考图数: detail?.reference_image_count,
                免费参考图数: detail?.free_reference_images,
                "参考图单价（元/张）": detail?.reference_unit_cny,
                "参考图单价（原币微单位）": detail?.reference_image_micros,
                参考图计费范围: detail?.reference_scope,
                输入Token预估: detail?.estimated_input_tokens,
                最大输出Token: detail?.max_output_tokens,
                预计视频Token: detail?.estimated_tokens,
                实际视频Token: detail?.actual_tokens,
                输入千Token单价: detail?.input_unit_price_micros,
                输出千Token单价: detail?.output_unit_price_micros,
              })
                .filter(
                  ([, v]) => typeof v === "string" || typeof v === "number",
                )
                .map(([name, value]) => (
                  <div className="contents" key={name}>
                    <dt>{name}</dt>
                    <dd>{String(value)}</dd>
                  </div>
                ))}
            </dl>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
