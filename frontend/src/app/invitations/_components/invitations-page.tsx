"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  acceptInvitation,
  declineInvitation,
  previewInvitation,
  previewRecipientInvitation,
} from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  clearInvitation,
  readInvitationFragment,
} from "@/components/auth/invitation-continuity";
import { revokeSession, useOptionalSession } from "@/components/auth/session";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { ContentState } from "@/components/layout/content-state";
import { useSpace } from "@/components/spaces/space-context";
import { teamRoleLabel } from "@/components/teams/team-labels";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";

type InvitationResult = {
  token: string;
  actorID?: string;
} & ({ preview: API.InvitationPreview } | { error: unknown });

const LOGIN = "/login?returnTo=%2Finvitations";

/** Keep proofs in memory across sign-in and consume new fragments on same-page navigation. */
export function InvitationsPage() {
  const router = useRouter();
  const session = useOptionalSession();
  const actorID = session?.actor.id;
  const space = useSpace();
  const [token, setToken] = useState<string>();
  const [result, setResult] = useState<InvitationResult>();
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const [retry, setRetry] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const current =
    result?.token === token && result?.actorID === actorID ? result : undefined;
  const preview = current && "preview" in current ? current.preview : undefined;
  const error = current && "error" in current ? current.error : undefined;
  const code = error instanceof RequestError ? error.code : undefined;
  const invalid =
    code === "invitation_invalid" || code === "invitation_expired";

  useEffect(() => {
    function read() {
      setAction(null);
      setResult(undefined);
      setSwitchError("");
      const next = readInvitationFragment();
      setToken(next);
      if (next) setRetry((value) => value + 1);
    }
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  useEffect(() => {
    if (token === "") router.replace("/notifications");
  }, [router, token]);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const load = actorID ? previewRecipientInvitation : previewInvitation;
    load({ token }, { signal: controller.signal })
      .then((preview) => {
        if (!controller.signal.aborted) setResult({ token, actorID, preview });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ token, actorID, error });
      });
    return () => controller.abort();
  }, [token, actorID, retry]);

  function dismiss() {
    clearInvitation();
    setToken("");
  }
  function confirm(accept: boolean) {
    if (!token || !preview) return;
    setAction({
      title: accept ? "接受邀请" : "拒绝邀请",
      effect: accept
        ? preview.team_name
          ? `确认后加入「${preview.team_name}」。`
          : "确认后接受此邀请。"
        : "拒绝后此邀请失效。",
      password: false,
      successMessage: accept ? "邀请已接受。" : "邀请已拒绝。",
      run: async (_reason, signal) => {
        await (accept ? acceptInvitation : declineInvitation)(
          { token },
          { signal },
        );
        if (signal.aborted) return;
        if (accept) await space.refresh();
        if (!signal.aborted) dismiss();
      },
    });
  }
  async function switchAccount() {
    if (!session || switching) return;
    setSwitching(true);
    setSwitchError("");
    try {
      await revokeSession(session);
      router.replace(LOGIN);
    } catch (cause) {
      setSwitchError(authErrorMessage(cause));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <>
      <Dialog
        open={Boolean(token)}
        onOpenChange={(open) => {
          if (!open && !action && !switching) dismiss();
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>收到邀请</DialogTitle>
            <DialogDescription>请使用受邀邮箱确认。</DialogDescription>
          </DialogHeader>
          {code === "invitation_recipient_mismatch" ? (
            <ContentState
              title="当前账号不是受邀人"
              description={switchError || "请使用收到邀请的邮箱登录后再处理。"}
              actions={
                <Button
                  disabled={switching}
                  onClick={() => void switchAccount()}
                >
                  {switching ? "正在切换…" : "切换账号"}
                </Button>
              }
            />
          ) : invalid ? (
            <ContentState
              title="邀请已失效"
              description={authErrorMessage(error)}
              actions={<Button onClick={dismiss}>返回消息中心</Button>}
            />
          ) : error ? (
            <ContentState
              state="error"
              title="邀请暂时无法读取"
              description={readErrorMessage(error)}
              actions={
                <Button
                  onClick={() => {
                    setResult(undefined);
                    setRetry((value) => value + 1);
                  }}
                >
                  重试读取邀请
                </Button>
              }
            />
          ) : preview ? (
            <>
              <div className="grid gap-1">
                {preview.team_name && (
                  <p className="font-medium wrap-anywhere">
                    {preview.team_name}
                  </p>
                )}
                <p>
                  {preview.kind === "team"
                    ? `团队邀请 · ${teamRoleLabel(preview.team_role ?? "member")}`
                    : "账号邀请"}
                </p>
                {preview.expires_at && (
                  <p className="text-muted-foreground">
                    有效期至{" "}
                    {new Date(preview.expires_at).toLocaleString("zh-CN")}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {session ? (
                  <>
                    <Button variant="outline" onClick={() => confirm(false)}>
                      拒绝邀请
                    </Button>
                    <Button onClick={() => confirm(true)}>接受邀请</Button>
                  </>
                ) : (
                  <>
                    <Button asChild variant="outline">
                      <Link href="/register">验证邮箱并注册</Link>
                    </Button>
                    <Button asChild>
                      <Link href={LOGIN}>使用受邀邮箱登录</Link>
                    </Button>
                  </>
                )}
              </div>
            </>
          ) : (
            <ContentState state="loading" title="正在读取邀请" />
          )}
        </DialogContent>
      </Dialog>
      <Confirmation
        key={action?.title ?? "closed"}
        action={action}
        onClose={() => setAction(null)}
        onDone={() => {}}
      />
    </>
  );
}
