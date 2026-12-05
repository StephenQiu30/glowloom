"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  acceptInvitation,
  declineInvitation,
  previewInvitation,
} from "@/api/identity";
import {
  clearInvitation,
  readInvitationFragment,
} from "@/components/auth/invitation-continuity";
import { useOptionalSession } from "@/components/auth/session";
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
import { readErrorMessage } from "@/lib/read-error";

/** The email entry keeps its token in memory across sign-in and registration. */
export function InvitationsPage() {
  const router = useRouter();
  const session = useOptionalSession();
  const space = useSpace();
  const parsed = useRef(false);
  const [token, setToken] = useState<string>();
  const [preview, setPreview] = useState<API.InvitationPreview | null>(null);
  const [error, setError] = useState("");
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!parsed.current) {
      parsed.current = true;
      setToken(readInvitationFragment());
    }
  }, []);
  useEffect(() => {
    if (token === "") router.replace("/notifications");
  }, [router, token]);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    previewInvitation({ token }, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setPreview(value);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(readErrorMessage(cause));
      });
    return () => controller.abort();
  }, [token, retry]);

  function dismiss() {
    clearInvitation();
    setToken("");
  }
  function confirm(accept: boolean) {
    if (!token) return;
    setAction({
      title: accept ? "接受邀请" : "拒绝邀请",
      effect:
        accept && preview?.kind === "team"
          ? "确认后加入团队。"
          : accept
            ? "确认后接受此账号邀请。"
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

  return (
    <>
      <Dialog
        open={Boolean(token)}
        onOpenChange={(open) => {
          if (!open && !action) dismiss();
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>收到邀请</DialogTitle>
            <DialogDescription>请使用受邀邮箱确认。</DialogDescription>
          </DialogHeader>
          {error ? (
            <ContentState
              state="error"
              title="邀请暂时无法读取"
              description={error}
              actions={
                <Button
                  onClick={() => {
                    setError("");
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
                      <Link href="/login">使用受邀邮箱登录</Link>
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
