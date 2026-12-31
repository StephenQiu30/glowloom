"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { changeTeamMemberCredits } from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Field,
  FieldLabel,
  FieldError,
  FieldGroup,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RequestError } from "@/lib/request";

type Action = API.TeamCreditChangeRequest["action"];
export const creditActions: Record<Action, string> = {
  set: "设置累计上限",
  add: "追加额度",
  clear: "取消上限",
  pause: "暂停消费",
  resume: "恢复消费",
};

export function MemberCreditDialog({
  teamID,
  member,
  credit,
  returnFocus,
  onClose,
  onRefresh,
}: {
  teamID: string;
  member: API.TeamMemberView;
  credit: API.TeamMemberCreditView;
  returnFocus: () => HTMLButtonElement | undefined;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [action, setAction] = useState<Action>(
    credit.paused ? "resume" : "set",
  );
  const [amount, setAmount] = useState(credit.ceiling ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  const command = useRef<{ body: string; key: string } | null>(null);
  const id = useId();
  const hasAmount = action === "add" || action === "set";
  const allowed: Action[] = [
    "set",
    ...(credit.ceiling != null ? ["add" as const, "clear" as const] : []),
    credit.paused ? "resume" : "pause",
  ];
  useEffect(() => () => request.current?.abort(), []);
  const validAmount =
    /^(0|[1-9]\d*)$/.test(amount) &&
    Number(amount) <= 92233720368547 &&
    (action !== "add" ||
      (Number(amount) > 0 &&
        Number(credit.ceiling) + Number(amount) <= 92233720368547));
  const nextCeiling =
    action === "clear"
      ? null
      : hasAmount
        ? validAmount
          ? Number(amount) + (action === "add" ? Number(credit.ceiling) : 0)
          : null
        : credit.ceiling == null
          ? null
          : Number(credit.ceiling);
  const remaining =
    nextCeiling == null
      ? null
      : nextCeiling - Number(credit.spent) - Number(credit.held);
  const staysPaused =
    action === "pause" || (credit.paused && action !== "resume");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current || !member.revision) return;
    if (hasAmount && !validAmount) {
      setError(
        action === "add" ? "请输入有效的正整数。" : "请输入有效的非负整数。",
      );
      return;
    }
    if (Array.from(reason.trim()).length < 5) {
      setError("请填写至少 5 个字的调整原因。");
      return;
    }
    const body: API.TeamCreditChangeRequest = {
      action,
      amount: hasAmount ? amount : undefined,
      expected_revision: credit.revision,
      member_revision: member.revision,
      reason: reason.trim(),
    };
    const fingerprint = JSON.stringify(body);
    if (command.current?.body !== fingerprint)
      command.current = { body: fingerprint, key: crypto.randomUUID() };
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      await changeTeamMemberCredits({ id: teamID, uid: member.user_id }, body, {
        signal: controller.signal,
        headers: { "Idempotency-Key": command.current.key },
      });
      if (controller.signal.aborted) return;
      toast.success("已更新成员积分限制");
      onClose();
      onRefresh();
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof RequestError && [403, 404, 409].includes(e.status)) {
        toast.error(
          e.status === 409
            ? "成员身份或额度已变化，请核对后重试。"
            : "操作权限已变化，请重新核对。",
        );
        onClose();
        onRefresh();
      } else setError(authErrorMessage(e));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !pending) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          const trigger = returnFocus();
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>调整积分限制</DialogTitle>
          <DialogDescription className="break-all">
            {member.display_name} · 已用 {credit.spent} · 预占 {credit.held} ·{" "}
            {credit.ceiling == null ? "不限额" : "上限 " + credit.ceiling}
            {credit.paused ? " · 已暂停" : ""}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-5">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={id + "-action"}>调整方式</FieldLabel>
              <NativeSelect
                id={id + "-action"}
                value={action}
                className="w-full"
                disabled={pending}
                onChange={(e) => {
                  const next = e.target.value as Action;
                  setAction(next);
                  setError("");
                  setAmount(next === "set" ? (credit.ceiling ?? "") : "");
                }}
              >
                {allowed.map((key) => (
                  <NativeSelectOption key={key} value={key}>
                    {creditActions[key]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {hasAmount && (
              <Field>
                <FieldLabel htmlFor={id + "-amount"}>
                  {action === "set" ? "累计上限" : "追加积分"}
                </FieldLabel>
                <Input
                  id={id + "-amount"}
                  inputMode="numeric"
                  required
                  maxLength={14}
                  value={amount}
                  disabled={pending}
                  onChange={(e) => setAmount(e.target.value.trim())}
                />
              </Field>
            )}
            <div
              className="grid gap-1 text-sm text-muted-foreground"
              role="status"
            >
              {remaining != null && (
                <Typeset className="tabular-nums">
                  调整后上限 {nextCeiling} · 剩余限额 {Math.max(0, remaining)}
                </Typeset>
              )}
              <Typeset>
                {staysPaused
                  ? "消费暂停期间可用 0 积分，仍可编辑，已有预占继续结算。"
                  : remaining != null && remaining < 0
                    ? "低于已用与预占之和，已有预占仍会结算。"
                    : action === "resume"
                      ? "恢复后沿用当前累计上限和已用记录。"
                      : action === "clear"
                        ? "取消后受团队可用余额和项目预算限制。"
                        : "累计上限不会自动重置，调整不改变团队余额。"}
              </Typeset>
            </div>
            <Field>
              <FieldLabel htmlFor={id + "-reason"}>调整原因</FieldLabel>
              <Input
                id={id + "-reason"}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required
                disabled={pending}
                maxLength={500}
                placeholder="至少 5 个字"
              />
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              disabled={pending}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={
                pending || (action === "set" && amount === credit.ceiling)
              }
            >
              {pending ? "保存中…" : "确认调整"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
