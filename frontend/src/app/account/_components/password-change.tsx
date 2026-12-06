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
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { setCSRFToken } from "@/lib/request";

function PasswordInput({
  id,
  label,
  autoComplete,
  value,
  disabled,
  invalid,
  onChange,
}: {
  id: string;
  label: string;
  autoComplete: string;
  value: string;
  disabled: boolean;
  invalid?: boolean;
  onChange: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        type={visible ? "text" : "password"}
        required
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        aria-invalid={invalid || undefined}
        disabled={disabled}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label={visible ? `隐藏${label}` : `显示${label}`}
          disabled={disabled}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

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
          <PasswordInput
            id={`${fieldId}-current`}
            label="当前密码"
            autoComplete="current-password"
            value={currentPassword}
            disabled={pending}
            onChange={(value) => {
              setCurrentPassword(value);
              setError("");
            }}
          />
        </Field>
        <Field
          data-disabled={pending}
          data-invalid={sameAsCurrent || undefined}
        >
          <FieldLabel htmlFor={`${fieldId}-new`}>新密码</FieldLabel>
          <PasswordInput
            id={`${fieldId}-new`}
            label="新密码"
            autoComplete="new-password"
            value={newPassword}
            disabled={pending}
            invalid={sameAsCurrent}
            onChange={(value) => {
              setNewPassword(value);
              setError("");
            }}
          />
          {sameAsCurrent ? (
            <FieldError>新密码不能与当前密码相同</FieldError>
          ) : (
            <FieldDescription>
              建议使用 8 位及以上字符，包含字母与数字组合
            </FieldDescription>
          )}
        </Field>
        <Field data-disabled={pending} data-invalid={mismatch || undefined}>
          <FieldLabel htmlFor={`${fieldId}-confirm`}>确认新密码</FieldLabel>
          <PasswordInput
            id={`${fieldId}-confirm`}
            label="确认新密码"
            autoComplete="new-password"
            value={confirmPassword}
            disabled={pending}
            invalid={mismatch}
            onChange={(value) => {
              setConfirmPassword(value);
              setError("");
            }}
          />
          {mismatch ? <FieldError>两次输入的新密码不一致</FieldError> : null}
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
