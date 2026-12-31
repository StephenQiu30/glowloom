"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  acceptInvitation,
  acceptCanvasInvitation,
  declineInvitation,
  previewInvitation,
  previewRecipientInvitation,
} from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  clearInvitation,
  hasCanvasInvitationFlow,
  rememberCanvasInvitation,
  restorePendingInvitation,
  readInvitationFragment,
} from "@/components/auth/invitation-continuity";
import { revokeSession, useOptionalSession } from "@/components/auth/session";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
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
  const [lostFlow, setLostFlow] = useState(false);
  const [acceptedCanvas, setAcceptedCanvas] =
    useState<API.CanvasInvitationAcceptance>();
  const [openingCanvas, setOpeningCanvas] = useState(false);
  const [openError, setOpenError] = useState("");
  const [accepting, setAccepting] = useState(false);
  const acceptingRequest = useRef<AbortController>(null);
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
    let controller: AbortController | undefined;
    function read() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const fromLink = !!window.location.hash;
      setAction(null);
      setResult(undefined);
      setAcceptedCanvas(undefined);
      setSwitchError("");
      setOpenError("");
      acceptingRequest.current?.abort();
      acceptingRequest.current = null;
      setAccepting(false);
      const direct = readInvitationFragment();
      void (
        direct ? Promise.resolve(direct) : restorePendingInvitation(signal)
      ).then((proof) => {
        if (signal.aborted) return;
        setLostFlow(!proof && (fromLink || hasCanvasInvitationFlow()));
        setToken(proof);
        if (proof) setRetry((value) => value + 1);
      });
    }
    read();
    window.addEventListener("hashchange", read);
    return () => {
      controller?.abort();
      acceptingRequest.current?.abort();
      window.removeEventListener("hashchange", read);
    };
  }, []);
  useEffect(() => () => acceptingRequest.current?.abort(), [actorID]);
  useEffect(() => {
    if (token === "" && !lostFlow) router.replace("/notifications");
  }, [lostFlow, router, token]);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const load = actorID ? previewRecipientInvitation : previewInvitation;
    load({ token }, { signal: controller.signal })
      .then(async (preview) => {
        if (preview.canvas_invitation && !preview.already_accepted) {
          await rememberCanvasInvitation(token, controller.signal).catch(
            () => {},
          );
        }
        if (!controller.signal.aborted) setResult({ token, actorID, preview });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ token, actorID, error });
      });
    return () => controller.abort();
  }, [token, actorID, retry]);

  function dismiss() {
    clearInvitation();
    setLostFlow(false);
    setToken("");
  }
  async function enterCanvas(
    target: API.CanvasInvitationAcceptance,
    signal?: AbortSignal,
  ) {
    setOpenError("");
    if (
      !target.available ||
      !target.canvas_id ||
      !target.project_id ||
      !target.scope_id
    )
      return;
    setOpeningCanvas(true);
    try {
      await space.refresh();
      if (signal?.aborted) return;
      const path =
        "/canvas?" +
        new URLSearchParams({
          canvas_id: target.canvas_id,
          project_id: target.project_id,
          scope_id: target.scope_id,
        });
      clearInvitation();
      router.replace(path);
    } catch {
      if (!signal?.aborted) setOpenError("暂时无法切换到团队空间，请重试。");
    } finally {
      if (!signal?.aborted) setOpeningCanvas(false);
    }
  }

  async function acceptCanvas() {
    if (!token || acceptingRequest.current) return;
    const controller = new AbortController();
    acceptingRequest.current = controller;
    setAccepting(true);
    setOpenError("");
    try {
      const destination = await acceptCanvasInvitation(
        { token },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setAcceptedCanvas(destination);
      await enterCanvas(destination, controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setOpenError(authErrorMessage(cause));
    } finally {
      if (acceptingRequest.current === controller) {
        acceptingRequest.current = null;
        setAccepting(false);
      }
    }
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
        open={Boolean(token) || lostFlow}
        onOpenChange={(open) => {
          if (!open && !action && !switching && !accepting && !openingCanvas)
            dismiss();
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>收到邀请</DialogTitle>
            <DialogDescription>请使用受邀邮箱确认。</DialogDescription>
          </DialogHeader>
          {acceptedCanvas ? (
            <ContentState
              title={openingCanvas ? "正在进入画布" : "已加入团队"}
              description={
                openError ||
                (!acceptedCanvas.available
                  ? "原画布当前无法打开，请在团队空间中查看可访问的项目。"
                  : undefined)
              }
              actions={
                openingCanvas ? undefined : acceptedCanvas.available ? (
                  <Button onClick={() => void enterCanvas(acceptedCanvas)}>
                    重试进入画布
                  </Button>
                ) : (
                  <Button asChild>
                    <Link href="/teams" onClick={clearInvitation}>
                      查看团队空间
                    </Link>
                  </Button>
                )
              }
            />
          ) : lostFlow ? (
            <ContentState
              title="邀请流程已失效"
              description="请重新打开收到的邀请链接或扫描原二维码。"
              actions={<Button onClick={dismiss}>关闭</Button>}
            />
          ) : code === "invitation_recipient_mismatch" ? (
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
          ) : code === "canvas_invitation_unavailable" ? (
            <ContentState
              title="原画布无法打开"
              description="请联系邀请人确认画布是否仍可访问。"
              actions={<Button onClick={dismiss}>关闭</Button>}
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
                  <Typeset className="font-medium wrap-anywhere">
                    {preview.team_name}
                  </Typeset>
                )}
                <Typeset>
                  {preview.kind === "team"
                    ? preview.canvas_invitation && !session
                      ? "团队画布邀请"
                      : `团队邀请 · ${teamRoleLabel(preview.team_role ?? "member")}`
                    : "账号邀请"}
                </Typeset>
                {preview.canvas_invitation &&
                  session &&
                  !preview.already_accepted && (
                    <Typeset className="text-muted-foreground">
                      接受后成为普通成员，可查看和编辑团队共享的项目、画布与素材。
                    </Typeset>
                  )}
                {openError && (
                  <FeedbackToast
                    message={openError}
                    onDismiss={() => setOpenError("")}
                  />
                )}
                {preview.expires_at && (
                  <Typeset className="text-muted-foreground">
                    有效期至{" "}
                    {new Date(preview.expires_at).toLocaleString("zh-CN")}
                  </Typeset>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {session ? (
                  <>
                    {!preview.already_accepted && (
                      <Button
                        variant="outline"
                        disabled={accepting}
                        onClick={() => confirm(false)}
                      >
                        拒绝邀请
                      </Button>
                    )}
                    <Button
                      disabled={accepting}
                      onClick={() =>
                        preview.canvas_invitation
                          ? void acceptCanvas()
                          : confirm(true)
                      }
                    >
                      {accepting
                        ? "正在接受邀请…"
                        : preview.already_accepted
                          ? "继续进入画布"
                          : preview.canvas_invitation
                            ? "接受并进入画布"
                            : "接受邀请"}
                    </Button>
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
