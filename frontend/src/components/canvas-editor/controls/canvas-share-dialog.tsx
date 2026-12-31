"use client";

import { Typeset } from "@/components/ui/typeset";
import { isTeamManager } from "@/components/teams/team-labels";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import Link from "next/link";
import useSWR from "swr";
import { RotateCw, Settings2, UserPlus } from "lucide-react";
import {
  createCanvasInvitation,
  getTeam,
  readCanvasInvitationLink,
} from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import { QrCodeShareCard } from "@/components/qr-code-share-dialog";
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { getRequestContext, RequestError } from "@/lib/request";

type View = "share" | "invite" | "ready";

export function CanvasShareDialog({
  canvasID,
  teamID,
  canvasTitle,
  children,
}: {
  canvasID?: string;
  teamID?: string;
  canvasTitle: string;
  children: ReactElement;
}) {
  // Resolve the project and workspace at the destination via CanvasLocationGate.
  const path = canvasID
    ? "/canvas?" + new URLSearchParams({ canvas_id: canvasID })
    : "";
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("share");
  const [origin, setOrigin] = useState("");
  const [email, setEmail] = useState("");
  const [grant, setGrant] = useState<Required<API.CanvasInvitationLink>>();
  const [expired, setExpired] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const action = useRef<AbortController>(null);
  const idempotency = useRef<string>(undefined);
  const dialogTitle = useRef<HTMLHeadingElement>(null);
  const request = getRequestContext();
  const team = useSWR(
    open && teamID && request
      ? ["canvas-invitation-team", request.key, teamID]
      : null,
    () => getTeam({ id: teamID! }),
    { shouldRetryOnError: false },
  );
  const inviteAllowed =
    team.data?.id === teamID &&
    team.data &&
    isTeamManager(team.data.role) &&
    team.data.status === "active" &&
    !team.data.governance_blocked &&
    team.data.invitation_enabled &&
    !team.error;
  useEffect(() => () => action.current?.abort(), []);
  useEffect(() => {
    if (view === "ready") dialogTitle.current?.focus();
  }, [view]);
  useEffect(() => {
    if (!grant) return;
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(grant.expires_at) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [grant]);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !canvasID ||
      !request ||
      !request.isCurrent() ||
      !inviteAllowed ||
      action.current
    )
      return;
    const controller = new AbortController();
    action.current = controller;
    const { signal, isCurrent } = request.withSignal(controller.signal);
    idempotency.current ??= crypto.randomUUID();
    setPending(true);
    setConflict(false);
    try {
      let issued: API.CanvasInvitationLink;
      try {
        issued = await createCanvasInvitation(
          { id: canvasID },
          { email: email.trim() },
          {
            signal,
            headers: { "Idempotency-Key": idempotency.current },
          },
        );
      } catch (cause) {
        const existingID =
          cause instanceof RequestError && cause.meta?.invitation_id;
        if (
          !(cause instanceof RequestError) ||
          cause.code !== "team_invitation_pending" ||
          typeof existingID !== "string"
        )
          throw cause;
        try {
          issued = await readCanvasInvitationLink(
            { id: canvasID, iid: existingID },
            { signal },
          );
        } catch (lookup) {
          if (!isCurrent()) return;
          if (
            lookup instanceof RequestError &&
            [403, 404, 422].includes(lookup.status)
          ) {
            setConflict(true);
            return;
          }
          throw lookup;
        }
      }
      if (!isCurrent()) return;
      if (
        !issued.id ||
        !issued.url ||
        !issued.expires_at ||
        !Number.isFinite(Date.parse(issued.expires_at))
      )
        throw new RequestError("invalid_receipt");
      setExpired(Date.parse(issued.expires_at) <= Date.now());
      setGrant({
        id: issued.id,
        url: issued.url,
        expires_at: issued.expires_at,
      });
      setView("ready");
    } catch (cause) {
      if (isCurrent()) toast.error(authErrorMessage(cause));
    } finally {
      if (action.current === controller) {
        action.current = null;
        setPending(false);
      }
    }
  }

  function onOpenChange(value: boolean) {
    if (pending) return;
    setView("share");
    if (value) {
      setOrigin(window.location.origin);
    } else {
      setGrant(undefined);
      setExpired(false);
      setConflict(false);
      setEmail("");
      idempotency.current = undefined;
    }
    setOpen(value);
  }

  const teamLink = teamID ? `/teams/${encodeURIComponent(teamID)}` : undefined;
  const title =
    view === "share"
      ? "分享画布"
      : view === "invite"
        ? "邀请加入团队"
        : expired
          ? "邀请已过期"
          : "邀请已生成";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dialogTitle.current?.focus();
        }}
        className="sm:max-w-[420px] max-sm:[&_[data-slot=input-group]]:h-11 max-sm:[&_a[data-slot=button]]:min-h-11 max-sm:[&_button]:min-h-11 max-sm:[&>[data-slot=dialog-close]]:min-w-11"
        data-canvas-shortcuts-ignore
      >
        <DialogHeader className="min-w-0 pr-8 wrap-anywhere max-sm:pr-12">
          <DialogTitle asChild>
            <Typeset as="h2" ref={dialogTitle} tabIndex={-1}>
              {title}
            </Typeset>
          </DialogTitle>
          <DialogDescription>
            {view === "share"
              ? "拥有项目访问权限的成员可通过链接或扫码打开画布。"
              : view === "invite"
                ? `${team.data?.name ?? "当前团队"} · ${canvasTitle}。受邀人接受后成为普通成员，可查看和编辑团队共享的项目、画布与素材。`
                : expired
                  ? "生成一份新邀请并分享给对方。"
                  : `请发给 ${maskedEmail(email.trim())}。有效期至 ${new Date(grant!.expires_at).toLocaleString("zh-CN")}。`}
          </DialogDescription>
        </DialogHeader>
        {view === "share" && (
          <>
            {origin && path && (
              <QrCodeShareCard
                actionLayout="icons"
                url={new URL(path, origin).href}
                title="分享画布"
                filename="glowloom-canvas"
                linkLabel="画布分享链接"
                actions={
                  inviteAllowed ? (
                    <IconAction
                      icon={UserPlus}
                      label="邀请加入团队"
                      onClick={() => setView("invite")}
                    />
                  ) : teamID && team.error ? (
                    <IconAction
                      icon={RotateCw}
                      label="重试读取邀请权限"
                      onClick={() => void team.mutate()}
                    />
                  ) : null
                }
              />
            )}
            {teamID && team.isLoading && (
              <Typeset role="status" className="sr-only">
                正在核对团队邀请权限…
              </Typeset>
            )}
          </>
        )}
        {view === "invite" && (
          <form onSubmit={issue}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="canvas-invitation-email">
                  受邀邮箱
                </FieldLabel>
                <Input
                  id="canvas-invitation-email"
                  type="email"
                  required
                  autoFocus
                  value={email}
                  readOnly={pending}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setConflict(false);
                    idempotency.current = undefined;
                  }}
                />
                <Typeset variant="caption">邀请自生成起 48 小时有效。</Typeset>
              </Field>
              {conflict && (
                <Typeset variant="body" role="status">
                  该邮箱已有待接受的邀请。
                  {teamLink && (
                    <Link
                      href={teamLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                    >
                      查看团队邀请
                    </Link>
                  )}
                </Typeset>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setView("share")}
                >
                  返回分享
                </Button>
                <Button type="submit" disabled={pending || !inviteAllowed}>
                  {pending && <Spinner data-icon="inline-start" />}生成邀请
                </Button>
              </div>
            </FieldGroup>
          </form>
        )}
        {view === "ready" &&
          grant &&
          (expired ? (
            <Button
              className="justify-self-end"
              onClick={() => {
                idempotency.current = undefined;
                setView("invite");
              }}
            >
              生成新邀请
            </Button>
          ) : (
            <QrCodeShareCard
              actionLayout="icons"
              url={grant.url}
              title="邀请加入团队并打开画布"
              filename="glowloom-canvas-invitation"
              linkLabel="画布邀请链接"
              qrLabel="画布邀请二维码"
              actions={
                teamLink && (
                  <Button
                    asChild
                    variant="ghost"
                    size="icon"
                    className="max-md:size-(--ui-control-size-touch)"
                  >
                    <Link
                      href={teamLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="管理邀请"
                      title="管理邀请"
                    >
                      <Settings2 aria-hidden="true" />
                    </Link>
                  </Button>
                )
              }
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}

function maskedEmail(email: string) {
  const at = email.lastIndexOf("@");
  return at > 0 ? `${Array.from(email)[0]}•••${email.slice(at)}` : email;
}
