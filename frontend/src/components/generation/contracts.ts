import { microsPerCredit } from "@/components/billing/credit-amount";
import { RequestError } from "@/lib/request";
import { isProjectID } from "@/components/projects/project";
export const taskLabels: Record<string, string> = {
  draft: "草稿",
  quoted: "待确认",
  confirmed: "排队中",
  submitting: "正在提交",
  submitted: "正在生成",
  succeeded: "正在处理结果",
  ingesting: "正在保存结果",
  completed: "已完成",
  failed: "生成失败",
  unknown: "结果待核对",
  reconciling: "正在核对结果",
  manual: "暂未返回结果",
  cancelling: "正在取消",
  cancelled: "已取消",
  expired: "报价已过期",
};
export type GenerationStatus = Pick<
  API.TaskSummary,
  "status" | "failure_code" | "queued"
>;

export function generationQueued(task: GenerationStatus) {
  return (
    task.status === "confirmed" ||
    (task.status === "submitted" && task.queued === true)
  );
}

// Provider billing can remain unresolved after a generation request was rejected.
export function generationStatusLabel(task: GenerationStatus) {
  if (generationQueued(task)) return taskLabels.confirmed;
  if (
    ["manual", "unknown", "reconciling", "failed"].includes(task.status ?? "")
  ) {
    switch (task.failure_code) {
      case "provider_input_content_rejected":
        return "输入内容未通过审核";
      case "provider_output_content_rejected":
        return "生成内容未通过审核";
      case "provider_invalid_parameters":
      case "provider_not_found":
      case "provider_request_rejected":
        return "生成失败";
    }
  }
  return taskLabels[task.status ?? ""];
}
export const activeTask = (s?: string) =>
  !!s &&
  [
    "confirmed",
    "submitting",
    "submitted",
    "succeeded",
    "ingesting",
    "unknown",
    "reconciling",
    "cancelling",
  ].includes(s);
export const terminalTask = (status: string) =>
  ["completed", "failed", "cancelled", "expired"].includes(status);
export type Task = API.TaskDetail & {
  id: string;
  project_id: string;
  status: string;
};
// This policy permits bounded plain text while explicitly declaring that no moderation ran.
export function usableTextOutput(output: API.TaskOutput): boolean {
  return (
    output.kind === "json" &&
    (output.moderation_status === "passed" ||
      (output.moderation_status === "skipped" &&
        output.output_policy === "unreviewed_text_v1")) &&
    typeof output.text === "string" &&
    !!output.text.trim() &&
    output.text.length <= 65536 &&
    new TextEncoder().encode(output.text).length <= 65536
  );
}
export function requiresReferenceQuote(mode?: string) {
  return (
    !!mode &&
    [
      "image2image",
      "image2video",
      "omni_reference",
      "video_edit",
      "video_extend",
    ].includes(mode)
  );
}

export function requireTask(value: API.TaskDetail, project: string): Task {
  if (
    !value ||
    !isProjectID(value.id) ||
    value.project_id !== project ||
    !Object.hasOwn(taskLabels, value.status ?? "") ||
    (value.queued !== undefined && typeof value.queued !== "boolean") ||
    (value.requested_by_me !== undefined &&
      typeof value.requested_by_me !== "boolean") ||
    (value.inputs !== undefined &&
      (!Array.isArray(value.inputs) ||
        value.inputs.some(
          (input) =>
            !input ||
            (input.media_asset_revision !== undefined &&
              (!Number.isSafeInteger(input.media_asset_revision) ||
                input.media_asset_revision < 1 ||
                !isProjectID(input.media_asset_id))),
        ))) ||
    (value.outputs !== undefined &&
      (!Array.isArray(value.outputs) ||
        value.outputs.some(
          (o) =>
            !o ||
            !isProjectID(o.id) ||
            (o.media_asset_revision !== undefined &&
              (!Number.isSafeInteger(o.media_asset_revision) ||
                o.media_asset_revision < 1 ||
                !isProjectID(o.media_asset_id))) ||
            (o.kind === "json" &&
              o.media_asset_id !== undefined &&
              o.media_asset_id !== null) ||
            (o.text !== undefined &&
              (!usableTextOutput(o) ||
                (value.status !== "completed" &&
                  value.billing_outcome?.delivery_state !== "ready") ||
                !(
                  value.capability?.startsWith("text.") ||
                  value.capability?.startsWith("document.")
                ) ||
                typeof o.text !== "string" ||
                !o.text.trim() ||
                o.text.length > 65536 ||
                new TextEncoder().encode(o.text).length > 65536)) ||
            (o.moderation_status === "passed" &&
              o.kind !== "json" &&
              (!isProjectID(o.media_asset_id) ||
                !["image", "video", "audio", "model", "document"].includes(
                  o.kind ?? "",
                ))),
        )))
  )
    throw new RequestError("invalid_receipt");
  return value as Task;
}
export type Quote = API.QuoteResponse & {
  operation_id: string;
  quote_micros: number;
  available_micros: number;
  expires_at: string;
  confirmable: boolean;
};
/** A quote carries either both server amounts or neither (older contracts).
 * Partial, inconsistent or malformed authorization must block confirmation. */
export function creditAuthorization(
  detail?: Record<string, unknown> | null,
  reservedMicros?: number | null,
  authorizedMicros?: number,
) {
  const reserved = detail?.reserved_credits;
  const authorized = detail?.authorized_credits;
  if (reserved === undefined && authorized === undefined) {
    return authorizedMicros !== undefined && authorizedMicros !== reservedMicros
      ? null
      : undefined;
  }
  const integral = /^(0|[1-9]\d{0,13})$/;
  if (
    detail?.amount_kind !== "actual_usage" ||
    typeof reserved !== "string" ||
    typeof authorized !== "string" ||
    !integral.test(reserved) ||
    !integral.test(authorized) ||
    !Number.isSafeInteger(Number(authorized) * microsPerCredit) ||
    Number(authorized) < Number(reserved) ||
    (reservedMicros != null &&
      Number(reserved) * microsPerCredit !== reservedMicros) ||
    (authorizedMicros !== undefined &&
      Number(authorized) * microsPerCredit !== authorizedMicros) ||
    (detail.exact_credits !== undefined && detail.exact_credits !== reserved)
  )
    return null;
  return { reserved, authorized, supplement: reserved !== authorized };
}
export function requireQuote(v: API.QuoteResponse): Quote {
  if (
    !v ||
    !isProjectID(v.operation_id) ||
    creditAuthorization(v.quote_detail, v.quote_micros) === null ||
    !Number.isSafeInteger(v.quote_micros) ||
    v.quote_micros! < 0 ||
    !Number.isSafeInteger(v.available_micros) ||
    typeof v.confirmable !== "boolean" ||
    !Number.isFinite(Date.parse(v.expires_at ?? ""))
  )
    throw new RequestError("invalid_receipt");
  return v as Quote;
}
export type ParamField = {
  field: string;
  label: string;
  description?: string;
  type: "string" | "number" | "integer" | "boolean";
  component: string;
  required?: boolean;
  default?: string | number | boolean;
  enum?: (string | number)[];
  min?: number;
  max?: number;
  step?: number;
  for_modes?: string[];
};
export function fieldsForMode(schema: unknown, mode: string): ParamField[] {
  if (!Array.isArray(schema) || schema.length > 128)
    throw new RequestError("invalid_receipt");
  const names = new Set<string>();
  for (const f of schema) {
    if (
      !f ||
      typeof f.field !== "string" ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.field) ||
      ["__proto__", "constructor", "prototype"].includes(f.field) ||
      names.has(f.field) ||
      typeof f.label !== "string" ||
      !["string", "integer", "number", "boolean"].includes(f.type) ||
      ![
        "input",
        "textarea",
        "select",
        "slider",
        "switch",
        "segmented",
        "voice",
      ].includes(f.component) ||
      (f.for_modes && !Array.isArray(f.for_modes)) ||
      (f.enum && !Array.isArray(f.enum))
    )
      throw new RequestError("invalid_receipt");
    names.add(f.field);
  }
  return (schema as ParamField[]).filter(
    (f) => !f.for_modes || f.for_modes.includes(mode),
  );
}
export function initialParams(fields: ParamField[]) {
  return Object.fromEntries(
    fields
      .filter((f) => f.default !== undefined)
      .map((f) => [f.field, f.default!]),
  );
}
export function generationSettled(task?: Task) {
  const charge = task?.billing_outcome?.charge_state;
  return charge === "settled" || charge === "released";
}

// A read interrupted by a gateway restart can be checked once more. Never
// treat denial, throttling, a malformed receipt or a cancelled scope as a disconnect.
export function interruptedTaskRead(error: unknown) {
  return (
    error instanceof RequestError &&
    ((error.status === 0 && error.code === "request_unconfirmed") ||
      [502, 503, 504].includes(error.status))
  );
}

export function flowError(e: unknown) {
  if (e instanceof RequestError) {
    const messages: Record<string, string> = {
      context_unavailable:
        "主体操作依赖的服务暂不可用，内容未确认保存。请稍后重试或联系管理员。",
      dependency_unavailable:
        "服务暂不可用，操作结果尚未确认。请稍后查看原任务。",
      invalid_receipt: "暂时无法核对原任务，请稍后重新查询。",
      quote_expired: "报价已过期，请重新获取报价。",
      insufficient_balance: "可用余额不足，请联系管理员补充额度后重试。",
      consumption_pending:
        "原消费仍待核查，请继续取回原任务，不能通过修改模型或输入重复消费。",
      insufficient_budget: "项目预算不足，请调整数量或联系管理员。",
      impact_acknowledgment_required: "此主体已被引用，请先确认影响范围。",
      revision_conflict: "内容已更新，请读取最新版本后再保存。",
      invalid_bible_content: "主体内容不符合规则，请检查名称、描述和参考图。",
    };
    if (messages[e.code]) return messages[e.code];
    if (e.status === 401) return "登录已失效，请重新登录。";
    if (e.status === 403) return "当前账号没有此操作权限。";
    if (e.status === 404) return "内容已不存在或当前账号无法访问。";
    if (e.status === 409) return "内容状态已发生变化，请刷新后确认。";
    if (e.status === 422) return "输入或模型参数不符合要求，请检查后重试。";
    if (e.status === 429) return "当前请求较多，请稍后重试。";
  }
  return "连接中断或结果未确认。请保留当前内容，重试原请求。";
}
export const money = (micros: number) =>
  new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    maximumFractionDigits: 6,
  }).format(micros / 1e6);
