"use client";

import { UserPlus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  createTeamInvitation,
  reauthenticate,
  resendTeamInvitation,
} from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { IconAction } from "@/components/ui/icon-action";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RequestError } from "@/lib/request";

export function TeamInvitationDialog({
  teamID,
  canInviteAdmins,
  onInvited,
}: {
  teamID: string;
  canInviteAdmins: boolean;
  onInvited: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const close = () => setOpen(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!pending) setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <IconAction icon={UserPlus} label="邀请成员" variant="outline" />
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <TeamInvitationForm
          canInviteAdmins={canInviteAdmins}
          teamID={teamID}
          pending={pending}
          setPending={setPending}
          onClose={close}
          onInvited={() => {
            close();
            onInvited();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function TeamInvitationForm({
  teamID,
  canInviteAdmins,
  onClose,
  onInvited,
  pending,
  setPending,
}: {
  teamID: string;
  canInviteAdmins: boolean;
  onClose: () => void;
  onInvited: () => void;
  pending: boolean;
  setPending: (pending: boolean) => void;
}) {
  const formID = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [password, setPassword] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [existing, setExisting] = useState<{ id: string; revision: string }>();
  const request = useRef<AbortController | null>(null);
  const key = useRef<string | undefined>(undefined);
  const passwordInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (confirming) passwordInput.current?.focus();
  }, [confirming]);

  function resetFeedback() {
    key.current = undefined;
    setExisting(undefined);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    if (!confirming && (role === "team_admin" || existing)) {
      setConfirming(true);
      return;
    }
    if (confirming && !password) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;

    setError("");
    setPending(true);
    try {
      if (confirming) await reauthenticate({ password }, { signal });
      if (existing) {
        await resendTeamInvitation(
          { id: teamID, iid: existing.id },
          { expected_revision: existing.revision },
          { signal },
        );
      } else {
        key.current ??= crypto.randomUUID();
        await createTeamInvitation(
          { id: teamID },
          { email: email.trim(), team_role: role },
          { signal, headers: { "Idempotency-Key": key.current } },
        );
      }
      if (signal.aborted) return;
      toast.success(
        existing ? "已重发邀请，等待邮件送达。" : "邀请已创建，等待邮件送达。",
      );
      onInvited();
    } catch (cause) {
      if (signal.aborted) return;
      const id = cause instanceof RequestError && cause.meta?.invitation_id;
      const revision = cause instanceof RequestError && cause.meta?.revision;
      const retryAfter =
        cause instanceof RequestError && cause.meta?.retry_after_seconds;
      if (
        cause instanceof RequestError &&
        cause.code === "team_invitation_pending" &&
        typeof id === "string" &&
        typeof revision === "string"
      ) {
        setConfirming(false);
        setExisting({ id, revision });
        setError("该邮箱已有待接受邀请。重发将沿用原邀请角色，也可更换邮箱。");
      } else if (
        !confirming &&
        cause instanceof RequestError &&
        cause.code === "reauthentication_required"
      ) {
        setConfirming(true);
      } else {
        if (
          cause instanceof RequestError &&
          ["team_invitation_already_member", "team_state_conflict"].includes(
            cause.code,
          )
        ) {
          setConfirming(false);
        }
        if (existing && cause instanceof RequestError && cause.status === 409)
          setExisting(undefined);
        setError(
          cause instanceof RequestError &&
            cause.code === "rate_limited" &&
            typeof retryAfter === "number" &&
            retryAfter > 0
            ? `请等待约 ${Math.ceil(retryAfter)} 秒后重试。`
            : authErrorMessage(cause),
        );
      }
      setPassword("");
      passwordInput.current?.focus();
    } finally {
      request.current = null;
      if (!signal.aborted) setPending(false);
    }
  }

  function back() {
    setConfirming(false);
    setPassword("");
    setError("");
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{confirming ? "确认身份" : "邀请成员"}</DialogTitle>
        <DialogDescription>
          {confirming
            ? `验证当前账号密码后，${existing ? "重发邀请" : "发送邀请"}至 ${email.trim()}。`
            : "受邀者需验证邮箱。"}
        </DialogDescription>
      </DialogHeader>
      {confirming ? (
        <form key="confirm" onSubmit={submit} aria-busy={pending}>
          <FieldGroup className="gap-3">
            <Field>
              <FieldLabel htmlFor={formID + "-password"}>当前密码</FieldLabel>
              <Input
                ref={passwordInput}
                id={formID + "-password"}
                type="password"
                autoComplete="current-password"
                required
                readOnly={pending}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {error && <FieldError>{error}</FieldError>}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={back}
              >
                返回
              </Button>
              <Button disabled={pending || !password}>
                {pending ? "正在发送…" : existing ? "确认重发" : "确认发送"}
              </Button>
            </div>
          </FieldGroup>
        </form>
      ) : (
        <form key="draft" onSubmit={submit} aria-busy={pending}>
          <FieldGroup className="gap-3">
            <Field>
              <FieldLabel htmlFor={formID + "-email"}>受邀邮箱</FieldLabel>
              <Input
                className="h-10"
                id={formID + "-email"}
                type="email"
                autoComplete="off"
                required
                disabled={pending}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  resetFeedback();
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={formID + "-role"}>团队角色</FieldLabel>
              <Select
                value={role}
                disabled={pending || Boolean(existing)}
                onValueChange={(value) => {
                  setRole(value);
                  resetFeedback();
                }}
              >
                <SelectTrigger
                  id={formID + "-role"}
                  aria-label="邀请团队角色"
                  className="w-full data-[size=default]:h-10"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="member">普通成员</SelectItem>
                    <SelectItem value="viewer">只读成员</SelectItem>
                    {canInviteAdmins && (
                      <SelectItem value="team_admin">团队管理员</SelectItem>
                    )}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {error && <FieldError>{error}</FieldError>}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={onClose}
              >
                取消
              </Button>
              <Button disabled={pending}>
                {pending
                  ? "正在发送…"
                  : existing
                    ? "重发已有邀请"
                    : role === "team_admin"
                      ? "继续"
                      : "发送邀请"}
              </Button>
            </div>
          </FieldGroup>
        </form>
      )}
    </>
  );
}
