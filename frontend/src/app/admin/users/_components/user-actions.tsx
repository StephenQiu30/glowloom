"use client";
import { Typeset } from "@/components/ui/typeset";
import { accountActionRestriction } from "@/components/governance/action-restrictions";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { useId, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Ban,
  CircleCheck,
  KeyRound,
  LockKeyholeOpen,
  LogOut,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import {
  platformDisable,
  platformDeleteUser,
  platformEnable,
  platformUnlock,
  platformRevokeSessions,
  platformResetProfile,
  platformRevokeAdmin,
  platformSendPasswordReset,
  proposeAdmin,
} from "@/api/identity";
import type { ConfirmAction } from "@/components/governance/confirmation";
import { Button } from "@/components/ui/button";
const labels: Record<string, { label: string; icon: LucideIcon }> = {
  disable: { label: "禁用账号", icon: Ban },
  delete: { label: "删除账号", icon: Trash2 },
  enable: { label: "启用账号", icon: CircleCheck },
  unlock: { label: "解除登录锁定", icon: LockKeyholeOpen },
  revoke_sessions: { label: "撤销全部会话", icon: LogOut },
  profile_reset: { label: "重置公开资料", icon: RefreshCw },
  revoke_admin: { label: "撤销平台管理员", icon: ShieldOff },
  password_reset: { label: "发送密码恢复通知", icon: KeyRound },
  propose_admin: { label: "提议平台管理员授权", icon: ShieldCheck },
};
export function UserActions({
  detail,
  onAction,
}: {
  detail: API.PlatformUserDetailView;
  onAction: (a: ConfirmAction) => void;
}) {
  const id = useId();
  const [resetName, setResetName] = useState(true);
  const [resetAvatar, setResetAvatar] = useState(true);
  function choose(kind: string) {
    const simple = kind === "disable" || kind === "delete";
    onAction({
      title: simple
        ? `${kind === "delete" ? "删除" : "禁用"}${detail.user.display_name}？`
        : labels[kind].label,
      confirmLabel: simple
        ? kind === "delete"
          ? "删除"
          : "禁用"
        : labels[kind].label,
      destructive: kind === "delete" || kind === "revoke_admin",
      successMessage: kind === "delete" ? "账号已删除" : undefined,
      effect:
        kind === "password_reset"
          ? "成功表示密码恢复通知已加入邮件队列。管理员不会设置或看到用户密码。"
          : kind === "propose_admin"
            ? "目标账号需主动接受授权，接受前平台角色保持原状态。"
            : kind === "delete"
              ? "删除后，账号无法恢复。作品会保留。"
              : kind === "disable"
                ? "禁用后无法登录，可随时重新启用。"
                : kind === "profile_reset"
                  ? "仅重置所选公开资料；账号和作品保留。"
                  : "根据当前账号状态执行治理操作，并通知相关用户。",
      reason: !simple,
      password: !simple,
      run: (reason, signal, requestID) => {
        const params = { id: detail.user.id };
        const body = { expected_revision: detail.user.revision, reason };
        const options = { signal, headers: { "Idempotency-Key": requestID } };
        if (kind === "delete")
          return platformDeleteUser(
            params,
            { expected_revision: detail.user.revision },
            options,
          );
        if (kind === "profile_reset")
          return platformResetProfile(
            params,
            {
              ...body,
              reset_display_name: resetName,
              reset_avatar: resetAvatar,
            },
            options,
          );
        if (kind === "revoke_sessions")
          return platformRevokeSessions(params, body, options);
        if (kind === "propose_admin")
          return proposeAdmin(
            { ...body, target_user_id: detail.user.id },
            options,
          );
        return {
          disable: platformDisable,
          enable: platformEnable,
          unlock: platformUnlock,
          revoke_admin: platformRevokeAdmin,
          password_reset: platformSendPasswordReset,
        }[kind]!(params, body, options);
      },
    });
  }
  const actions =
    detail.user.status === "deleted"
      ? []
      : detail.allowed_actions.filter((a) => a in labels);
  return (
    <section className="grid gap-3">
      <Typeset as="h3" variant="label">
        可用管理操作
      </Typeset>
      {actions.includes("profile_reset") ? (
        <FieldSet className="gap-2">
          <FieldLegend variant="label">重置内容</FieldLegend>
          <FieldGroup className="gap-1">
            <Field orientation="horizontal">
              <Checkbox
                id={`${id}-name`}
                checked={resetName}
                onCheckedChange={(value) => setResetName(value === true)}
              />
              <FieldLabel htmlFor={`${id}-name`}>显示名</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <Checkbox
                id={`${id}-avatar`}
                checked={resetAvatar}
                onCheckedChange={(value) => setResetAvatar(value === true)}
              />
              <FieldLabel htmlFor={`${id}-avatar`}>头像</FieldLabel>
            </Field>
          </FieldGroup>
        </FieldSet>
      ) : null}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {actions.map((action) => {
          const { label, icon: Icon } = labels[action];
          return (
            <Button
              key={action}
              size="default"
              variant={
                action === "delete" || action === "revoke_admin"
                  ? "destructive"
                  : "outline"
              }
              className="w-full justify-start"
              disabled={
                action === "profile_reset" && !resetName && !resetAvatar
              }
              onClick={() => choose(action)}
            >
              <Icon data-icon="inline-start" />
              {label}
            </Button>
          );
        })}
      </div>
      {detail.blocked_actions?.delete && detail.user.status !== "deleted" ? (
        <Typeset variant="muted">
          {accountActionRestriction(detail.blocked_actions.delete)}
        </Typeset>
      ) : null}
      {actions.length === 0 ? (
        <Typeset>当前账号没有可用管理动作。</Typeset>
      ) : null}
    </section>
  );
}
