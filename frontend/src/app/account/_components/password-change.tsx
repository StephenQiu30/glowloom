"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { changePassword, getSession } from "@/api/identity";
import { authErrorMessage, requireSession } from "@/components/auth/contracts";
import { useSession } from "@/components/auth/session";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { setCSRFToken } from "@/lib/request";

export function PasswordChange({
  onPendingChange,
  onCancel,
  onSuccess,
}: {
  onPendingChange?: (pending: boolean) => void;
  onCancel: () => void;
  onSuccess: (session: ReturnType<typeof requireSession>) => void;
}) {
  const session = useSession();
  const fieldId = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const lock = useRef(false);

  useEffect(() => {
    return () => {
      flight.current?.abort();
      onPendingChange?.(false);
    };
  }, [onPendingChange]);

  const mismatch =
    confirmPassword.length > 0 && newPassword !== confirmPassword;
  const sameAsCurrent =
    currentPassword.length > 0 &&
    newPassword.length > 0 &&
    newPassword === currentPassword;
  const canSubmit =
    !pending &&
    currentPassword.length > 0 &&
    newPassword.length > 0 &&
    confirmPassword.length > 0 &&
    !mismatch &&
    !sameAsCurrent;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (lock.current || !canSubmit) return;
    lock.current = true;
    setPending(true);
    onPendingChange?.(true);
    setError("");
    const controller = new AbortController();
    flight.current = controller;
    try {
      let epoch = session.credential_epoch;
      if (!epoch) {
        const fresh = requireSession(
          await getSession({ signal: controller.signal }),
        );
        if (controller.signal.aborted) return;
        setCSRFToken(fresh.csrf_token);
        epoch = fresh.credential_epoch;
      }
      const next = requireSession(
        await changePassword(
          {
            expected_credential_epoch: epoch,
            current_password: currentPassword,
            new_password: newPassword,
            confirm_password: confirmPassword,
          },
          { signal: controller.signal },
        ),
      );
      if (controller.signal.aborted) return;
      setCSRFToken(next.csrf_token);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      onSuccess(next);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(authErrorMessage(reason));
      }
    } finally {
      lock.current = false;
      if (!controller.signal.aborted) {
        setPending(false);
        onPendingChange?.(false);
      }
    }
  }

  return (
    <form
      className="grid gap-4"
      aria-label="修改密码"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <p className="text-sm text-muted-foreground">
        验证当前密码后更新登录密码。保存后其他设备上的登录会话将自动退出。
      </p>
      {error ? (
        <Alert role="alert" variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <FieldGroup>
        <Field data-disabled={pending}>
          <FieldLabel htmlFor={`${fieldId}-current`}>当前密码</FieldLabel>
          <div className="relative flex items-center">
            <Input
              id={`${fieldId}-current`}
              type={showCurrent ? "text" : "password"}
              required
              autoComplete="current-password"
              className="pr-9"
              value={currentPassword}
              onChange={(e) => {
                setCurrentPassword(e.currentTarget.value);
                setError("");
              }}
              disabled={pending}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="absolute right-1.5"
              aria-label={showCurrent ? "隐藏当前密码" : "显示当前密码"}
              disabled={pending}
              onClick={() => setShowCurrent((v) => !v)}
            >
              {showCurrent ? <EyeOff /> : <Eye />}
            </Button>
          </div>
        </Field>
        <Field data-disabled={pending}>
          <FieldLabel htmlFor={`${fieldId}-new`}>新密码</FieldLabel>
          <div className="relative flex items-center">
            <Input
              id={`${fieldId}-new`}
              type={showNew ? "text" : "password"}
              required
              autoComplete="new-password"
              className="pr-9"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.currentTarget.value);
                setError("");
              }}
              aria-invalid={sameAsCurrent || undefined}
              disabled={pending}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="absolute right-1.5"
              aria-label={showNew ? "隐藏新密码" : "显示新密码"}
              disabled={pending}
              onClick={() => setShowNew((v) => !v)}
            >
              {showNew ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          {sameAsCurrent ? (
            <FieldDescription className="text-destructive">
              新密码不能与当前密码相同
            </FieldDescription>
          ) : (
            <FieldDescription>
              建议使用 8 位及以上字符，包含字母与数字组合
            </FieldDescription>
          )}
        </Field>
        <Field data-disabled={pending}>
          <FieldLabel htmlFor={`${fieldId}-confirm`}>确认新密码</FieldLabel>
          <div className="relative flex items-center">
            <Input
              id={`${fieldId}-confirm`}
              type={showConfirm ? "text" : "password"}
              required
              autoComplete="new-password"
              className="pr-9"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.currentTarget.value);
                setError("");
              }}
              aria-invalid={mismatch || undefined}
              disabled={pending}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="absolute right-1.5"
              aria-label={showConfirm ? "隐藏确认新密码" : "显示确认新密码"}
              disabled={pending}
              onClick={() => setShowConfirm((v) => !v)}
            >
              {showConfirm ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          {mismatch ? (
            <FieldDescription className="text-destructive">
              两次输入的新密码不一致
            </FieldDescription>
          ) : null}
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {pending ? "正在保存…" : "保存新密码"}
        </Button>
      </div>
    </form>
  );
}
