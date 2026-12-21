import { creditBlockMessage } from "@/components/billing/credit-block";
import { RequestError } from "@/lib/request";

const operationErrors = new Map([
  ["invalid_request_error", "请检查配置"],
  ["ai_invalid", "请核对模型协议、输入输出上限、计量规格和渠道配置。"],
  ["permission_error", "当前账号无权执行此操作"],
  ["idempotency_conflict", "数据已更新，请刷新后重试"],
  ["insufficient_credits", "可用积分不足"],
  [
    "model_grant_pending",
    "账号鉴权通过，尚缺此型号的授权证据。请在对应型号下完善配置。",
  ],
  ["provider_key_rejected", "供应商未接受 API Key，请核对后重试"],
  ["provider_key_scope", "API Key 缺少只读接口权限"],
  ["provider_key_check_unsupported", "该地址不支持只读鉴权，可选择生成试跑"],
  ["trial_confirmation_required", "请先确认试跑费用"],
  ["budget_exceeded", "超出预算上限，请核对后重试"],
  ["model_unavailable", "接入服务暂时不可用"],
  ["ai_result_unknown", "提交结果待确认，请核对原记录"],
  ["request_unconfirmed", "提交结果待确认，请核对原记录"],
]);

export function mutationMessage(cause: unknown) {
  const fallback = "保存失败，请重试";
  return cause instanceof RequestError
    ? (operationErrors.get(cause.code) ??
        creditBlockMessage(cause.code) ??
        fallback)
    : cause instanceof Error &&
        cause.name === "Error" &&
        !cause.message.startsWith("Request failed")
      ? cause.message || fallback
      : fallback;
}
