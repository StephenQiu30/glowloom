"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRef, useState } from "react";
import { Coins, ReceiptText } from "lucide-react";
import {
  issueAiCreditGrant,
  previewCreditGrant,
  reconcileAiRequest,
} from "@/api/aiGateway";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FieldDescription, FieldGroup, FieldSet } from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  InputField,
  SelectField,
  SubmitButton,
  num,
  text,
  uuidPattern,
  type RunMutation,
} from "./admin-fields";
import { CreditRecipientPicker } from "./credit-recipient-picker";

export interface UnknownReconciliationRow {
  request_id: string;
  attempt_id: string;
  upstream_id?: string;
  state?: string;
  tariff_meter?: string;
  timed_tariff?: boolean;
}

type GrantPlan = {
  recipient: API.CreditRecipient;
  terms: API.CreditGrantTerms;
  preview: API.CreditGrantPreview;
};

export function CreditsForm({
  run,
  busy,
  onRecipientChange,
  onIssued,
}: {
  run: RunMutation;
  busy: boolean;
  onRecipientChange: () => void;
  onIssued: (orders: API.CreditGrantOrder[]) => void;
}) {
  const [mode, setMode] = useState<"personal" | "team" | "batch">("personal");
  const [batchKind, setBatchKind] = useState<"personal" | "team">("personal");
  const [recipients, setRecipients] = useState<API.CreditRecipient[]>([]);
  const [duplicates, setDuplicates] = useState<API.CreditGrantOrder[]>([]);
  const [started, setStarted] = useState(false);
  const [completed, setCompleted] = useState(0);
  const plan = useRef<GrantPlan[] | undefined>(undefined);
  const receipts = useRef<API.CreditGrantOrder[]>([]);

  function clearPreview() {
    if (started) return;
    plan.current = undefined;
    setDuplicates([]);
  }

  function selectRecipient(value?: API.CreditRecipient) {
    clearPreview();
    onRecipientChange();
    if (mode === "batch") {
      if (value)
        setRecipients((current) =>
          current.some((r) => r.scope_id === value.scope_id)
            ? current
            : [...current, value],
        );
    } else {
      setRecipients(value ? [value] : []);
    }
  }

  return (
    <form
      aria-label="赠送积分"
      className="grid min-w-0 gap-4"
      onChange={clearPreview}
      onSubmit={(event) => {
        event.preventDefault();
        if (!recipients.length || busy) return;
        const data = new FormData(event.currentTarget);
        const credits = num(data, "credits");
        const reason = text(data, "reason");
        void run(
          async () => {
            if (!plan.current) {
              const next: GrantPlan[] = [];
              for (const recipient of recipients) {
                const terms = { scope_id: recipient.scope_id, credits, reason };
                const preview = await previewCreditGrant(terms);
                next.push({ recipient, terms, preview });
              }
              plan.current = next;
              const previous = next.flatMap((item) =>
                item.preview.previous ? [item.preview.previous] : [],
              );
              if (previous.length) {
                setDuplicates(previous);
                return;
              }
            }
            setStarted(true);
            for (const item of plan.current) {
              if (
                receipts.current.some(
                  (order) => order.scope_id === item.recipient.scope_id,
                )
              )
                continue;
              const order = await issueAiCreditGrant({
                ...item.terms,
                key: item.preview.key,
              });
              if (
                order.state !== "issued" ||
                !order.event_id ||
                order.scope_id !== item.recipient.scope_id ||
                order.recipient_kind !== item.recipient.kind ||
                order.credits !== item.terms.credits
              )
                throw new Error("尚未确认到账，请重试以核对原单。");
              receipts.current.push(order);
              setCompleted(receipts.current.length);
            }
            onIssued(receipts.current);
          },
          "",
          false,
        );
      }}
    >
      <FieldSet disabled={busy || started} className="min-w-0">
        <FieldGroup className="min-w-0 gap-4">
          <ToggleGroup
            type="single"
            aria-label="发放方式"
            value={mode}
            variant="outline"
            spacing={0}
            onValueChange={(value) => {
              if (value !== "personal" && value !== "team" && value !== "batch")
                return;
              clearPreview();
              setMode(value);
              setRecipients([]);
              onRecipientChange();
            }}
          >
            <ToggleGroupItem value="personal">个人</ToggleGroupItem>
            <ToggleGroupItem value="team">团队</ToggleGroupItem>
            <ToggleGroupItem value="batch">批量</ToggleGroupItem>
          </ToggleGroup>
          {mode === "batch" && (
            <ToggleGroup
              type="single"
              aria-label="批量对象类型"
              value={batchKind}
              variant="outline"
              onValueChange={(value) => {
                if (value === "personal" || value === "team") {
                  setBatchKind(value);
                  clearPreview();
                  onRecipientChange();
                }
              }}
            >
              <ToggleGroupItem value="personal">个人</ToggleGroupItem>
              <ToggleGroupItem value="team">团队</ToggleGroupItem>
            </ToggleGroup>
          )}
          <CreditRecipientPicker
            key={mode === "batch" ? batchKind : mode}
            kind={mode === "batch" ? batchKind : mode}
            value={mode === "batch" ? undefined : recipients[0]}
            onSelect={selectRecipient}
            disabled={busy || started}
          />
          {mode === "batch" && recipients.length > 0 && (
            <div
              className="flex min-w-0 flex-wrap gap-2"
              aria-label="已选发放对象"
            >
              {recipients.map((recipient) => (
                <Badge
                  key={recipient.scope_id}
                  variant="secondary"
                  className="max-w-full"
                >
                  <Typeset as="span" className="truncate">
                    {recipient.label} ·{" "}
                    {recipient.kind === "team" ? "团队" : "个人"}
                  </Typeset>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`移除 ${recipient.label}`}
                    onClick={() => {
                      clearPreview();
                      setRecipients((current) =>
                        current.filter(
                          (r) => r.scope_id !== recipient.scope_id,
                        ),
                      );
                    }}
                  >
                    ×
                  </Button>
                </Badge>
              ))}
            </div>
          )}
          <InputField
            label={mode === "batch" ? "每个对象的赠送积分" : "赠送积分"}
            name="credits"
            type="number"
            min={1}
            max={1000000000}
            step={1}
          />
          <InputField label="赠送原因" name="reason" maxLength={500} />
        </FieldGroup>
      </FieldSet>
      {duplicates.length > 0 && !started && (
        <Alert>
          <AlertTitle>已有相同发放记录</AlertTitle>
          <AlertDescription className="break-all">
            {duplicates.map((order) => (
              <Typeset key={order.id}>
                {order.recipient_label} 已到账 {order.credits} 积分 · {order.id}
              </Typeset>
            ))}
            {mode !== "batch" && (
              <Button
                type="button"
                variant="outline"
                onClick={() => onIssued(duplicates)}
              >
                查看原回执
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {started && mode === "batch" && (
        <Typeset variant="muted" role="status">
          已确认到账 {completed} / {recipients.length} 个对象
        </Typeset>
      )}
      <Button
        type="submit"
        disabled={busy || !recipients.length}
        className="w-full"
      >
        <Coins data-icon="inline-start" />
        {busy
          ? "正在发放…"
          : started
            ? "核对并继续"
            : duplicates.length
              ? "确认另发一笔"
              : "确认发放"}
      </Button>
    </form>
  );
}

export function ReconciliationForm({
  run,
  busy,
  unknown,
  initialAttempt = "",
}: {
  run: RunMutation;
  busy: boolean;
  unknown: UnknownReconciliationRow[];
  initialAttempt?: string;
}) {
  const [billingResult, setBillingResult] = useState("");
  const [selected, setSelected] = useState(initialAttempt);
  const pending = unknown.find((record) => record.attempt_id === selected);
  const videoInvoice =
    pending?.state === "settled" &&
    pending.tariff_meter === "output_video_seconds_v1";
  const outcome = videoInvoice ? "charged" : billingResult;

  return (
    <form
      aria-label="凭供应商证据对账"
      onSubmit={(event) => {
        event.preventDefault();
        if (!outcome) return;
        const data = new FormData(event.currentTarget);
        const notCharged = outcome === "not_charged";
        void run(() => {
          const billedAt = text(data, "billed_at");
          const evidenceTime = billedAt
            ? new Date(billedAt).toISOString()
            : undefined;
          return reconcileAiRequest({
            request_id: text(data, "request_id"),
            attempt_id: text(data, "attempt_id"),
            reference: text(data, "reference"),
            reason: text(data, "reason"),
            not_charged: notCharged,
            ...(!notCharged
              ? {
                  usage: {
                    input: num(data, "input"),
                    cache_read: num(data, "cache_read"),
                    cache_write: num(data, "cache_write"),
                    output: num(data, "output"),
                    reasoning: num(data, "reasoning") || undefined,
                    characters: num(data, "characters") || undefined,
                    original_seconds:
                      text(data, "original_seconds") || undefined,
                    image_pixels: text(data, "image_pixels")
                      .split(/[，,]/)
                      .filter(Boolean)
                      .map((value) => Number(value.trim())),
                    audio_duration_ms:
                      num(data, "audio_duration_ms") || undefined,
                    reference_images:
                      num(data, "reference_images") || undefined,
                    provider_amount: text(data, "provider_amount") || undefined,
                    billing_started_at: evidenceTime,
                    billing_received_at: evidenceTime,
                  },
                }
              : {}),
          });
        }, "原请求已按供应商证据对账。");
      }}
    >
      <FieldGroup>
        <FieldDescription>
          必须先核对供应商原始账单 /
          交易凭据。本操作只结算原请求，不会重新调用供应商。
        </FieldDescription>
        <SelectField
          label="待核对记录"
          value={selected}
          onChange={(event) => setSelected(event.currentTarget.value)}
          options={[
            ["", "手动填写原请求与尝试"],
            ...unknown.map(
              (row) =>
                [
                  row.attempt_id,
                  `请求 ${row.request_id.slice(0, 8)} · 尝试 ${row.attempt_id.slice(0, 8)}`,
                ] as const,
            ),
          ]}
        />
        <FieldGroup key={selected} className="grid sm:grid-cols-2">
          <InputField
            label="原请求 ID"
            name="request_id"
            readOnly={Boolean(pending)}
            value={pending?.request_id}
            pattern={uuidPattern}
          />
          <InputField
            label="原尝试 ID"
            name="attempt_id"
            readOnly={Boolean(pending)}
            value={pending?.attempt_id}
            pattern={uuidPattern}
          />
        </FieldGroup>
        <InputField
          key={`reference-${selected}`}
          label="原始供应商账单凭据"
          name="reference"
          value={pending?.upstream_id}
          description={
            pending?.upstream_id
              ? "请用该原始任务号核对供应商用量。"
              : undefined
          }
        />
        <InputField label="核对原因" name="reason" />
        {!videoInvoice && (
          <SelectField
            label="供应商账单结果"
            value={billingResult}
            required
            onChange={(event) => setBillingResult(event.currentTarget.value)}
            options={[
              ["", "选择账单结果"],
              ["not_charged", "供应商证实未收费"],
              ["charged", "供应商已收费，填写用量"],
            ]}
          />
        )}
        {outcome === "charged" ? (
          <FieldGroup className="grid sm:grid-cols-2">
            {(!pending?.tariff_meter
              ? [
                  ["input", "实际输入 token"],
                  ["cache_read", "实际缓存读取 token"],
                  ["cache_write", "实际缓存写入 token"],
                  ["output", "实际输出 token"],
                  ["reasoning", "实际推理 token"],
                ]
              : pending.tariff_meter === "image_tokens_v1"
                ? [
                    ["input", "实际文本输入 Token"],
                    ["output", "实际图像输出 Token"],
                  ]
                : pending.tariff_meter === "speech_characters_v1"
                  ? [["characters", "实际计费字符数"]]
                  : pending.tariff_meter === "ark_image_pixels_v1"
                    ? [["reference_images", "提交的参考图数"]]
                    : pending.tariff_meter === "ark_audio_duration_v1"
                      ? [["audio_duration_ms", "实际计费时长（毫秒）"]]
                      : []
            ).map(([name, label]) => (
              <InputField
                key={name}
                name={name}
                label={label}
                type="number"
                min={0}
                max={2 ** 40}
                value={0}
              />
            ))}
            {pending?.tariff_meter === "ark_image_pixels_v1" && (
              <InputField
                name="image_pixels"
                label="每张输出的像素数（逗号分隔）"
                required
              />
            )}
            {(videoInvoice ||
              pending?.tariff_meter === "reported_image_amount_v1") && (
              <InputField
                name="provider_amount"
                label={
                  videoInvoice
                    ? "供应商实际扣款（元）"
                    : "供应商实际扣款（USD）"
                }
                required
                inputMode="decimal"
                pattern="[0-9]+([.][0-9]{1,24})?"
              />
            )}
            {pending?.tariff_meter === "original_audio_seconds_v1" && (
              <InputField
                name="original_seconds"
                label="原始音频时长（秒）"
                required
                inputMode="decimal"
                pattern="[0-9]+([.][0-9]{1,24})?"
              />
            )}
            {pending?.timed_tariff && (
              <InputField
                name="billed_at"
                label="供应商计费时间"
                required
                placeholder="2026-11-27T09:00:00+08:00"
                pattern=".+(Z|[+\-][0-9]{2}:[0-9]{2})"
              />
            )}
          </FieldGroup>
        ) : null}
        <SubmitButton
          busy={busy}
          label={videoInvoice ? "记录供应商实账" : "凭证据结算原请求"}
          icon={ReceiptText}
        />
      </FieldGroup>
    </form>
  );
}
