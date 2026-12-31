import { Typeset } from "@/components/ui/typeset";
import { formatCreditMicros } from "./credit-amount";
import { Button } from "@/components/ui/button";

export function formatBillingMicros(amount?: number | null) {
  return typeof amount === "number" &&
    Number.isSafeInteger(amount) &&
    amount >= 0
    ? `¥${(amount / 1_000_000).toLocaleString("zh-CN", { maximumFractionDigits: 6 })}`
    : "待核验";
}
const chargeLabels: Record<string, string> = {
  unknown: "费用状态待核验",
  pending: "费用仍在核对",
  settled: "已记录实扣",
  released: "预留已释放",
  refund_confirmed: "退款已入账",
};
const deliveryLabels: Record<string, string> = {
  pending: "交付状态待核对",
  ready: "结果已就绪",
  recoverable: "可继续取回原结果",
  unrecoverable: "原结果确认无法取回",
};
export function generationNotSent(outcome?: API.BillingOutcome) {
  return (
    outcome?.reason === "not_sent" &&
    outcome.charge_state === "released" &&
    outcome.delivery_state === "unrecoverable" &&
    outcome.evidence_present === false &&
    outcome.reconciliation_required === false &&
    outcome.charged_micros === 0 &&
    typeof outcome.reserved_micros === "number" &&
    Number.isSafeInteger(outcome.reserved_micros) &&
    outcome.reserved_micros >= 0 &&
    outcome.released_micros === outcome.reserved_micros
  );
}

export function BillingOutcomeView({
  outcome,
  onRecover,
  pending = false,
  credits = false,
}: {
  outcome?: API.BillingOutcome;
  onRecover?: () => void;
  pending?: boolean;
  credits?: boolean;
}) {
  const format = (amount: number) =>
    credits ? formatCreditMicros(amount) : formatBillingMicros(amount);
  const chargeLabel =
    outcome?.reason === "credits_insufficient"
      ? "积分不足，待扣费"
      : (chargeLabels[outcome?.charge_state ?? "unknown"] ??
        chargeLabels.unknown);
  return (
    <section
      aria-label="费用与交付"
      className="flex min-w-0 flex-col gap-2 rounded border p-3 text-sm"
    >
      <Typeset>
        {chargeLabel} ·{" "}
        {generationNotSent(outcome)
          ? "生成请求未发出"
          : (deliveryLabels[outcome?.delivery_state ?? "pending"] ??
            deliveryLabels.pending)}
      </Typeset>
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {outcome?.reserved_micros != null && (
          <div>
            {credits ? "初始预占：" : "当前预留："}
            {format(outcome.reserved_micros)}
          </div>
        )}
        {outcome?.charged_micros != null && (
          <Typeset as="div">实扣：{format(outcome.charged_micros)}</Typeset>
        )}
        {outcome?.released_micros != null && (
          <Typeset as="div">
            预留释放：{format(outcome.released_micros)}
          </Typeset>
        )}
        {outcome?.refunded_micros != null && (
          <Typeset as="div">
            已入账退款：{format(outcome.refunded_micros)}
          </Typeset>
        )}
      </dl>
      {outcome?.reconciliation_required && (
        <Typeset>费用仍需核查。请保留原任务，不要重复消费。</Typeset>
      )}
      {outcome?.provider_settlement_state &&
        outcome.provider_settlement_state !== "unknown" && (
          <Typeset>
            上游结算观察：
            {(
              {
                pending: "待确认",
                settled: "上游已结算",
                released: "上游未收费",
                refunded: "上游报告退款，平台入账仍需核查",
              } as Record<string, string>
            )[outcome.provider_settlement_state] ?? "待核验"}
          </Typeset>
        )}
      {outcome?.delivery_state === "recoverable" && onRecover && (
        <Button variant="outline" disabled={pending} onClick={onRecover}>
          {pending ? "正在请求核查…" : "继续取回原任务"}
        </Button>
      )}
    </section>
  );
}

// Error explanations do not establish execution or refund evidence.
export function billingFailureMessage(code?: string) {
  if (code === "provider_output_refused")
    return "供应商拒绝返回文本。原调用已按实际用量结算，没有可采用的正文。";
  if (code === "provider_empty_text")
    return "供应商已完成调用，但未返回可用正文。原账单保留，请核对费用。";
  const explanations: Record<string, string> = {
    provider_insufficient_balance:
      "上游账号额度不足，请联系模型连接管理员核查。",
    provider_payment_required: "上游要求核对付款状态，具体原因仍需核查。",
    provider_project_limit_exceeded: "上游项目已达到用量限制。",
    provider_organization_limit_exceeded: "上游组织已达到用量限制。",
    provider_insufficient_quota: "上游用量额度受限，请联系连接管理员。",
    provider_rate_limited: "上游请求速率受限，请继续查询原任务。",
    provider_request_limited: "上游暂时限制请求，具体限额原因待核查。",
    provider_auth_failed: "上游凭据无法使用，请联系连接管理员核查原连接。",
    provider_permission_denied: "原连接没有此模型的访问权限。",
  };
  return code && explanations[code]
    ? explanations[code]
    : "生成未能完成。请先核对原任务的费用与交付状态。";
}
