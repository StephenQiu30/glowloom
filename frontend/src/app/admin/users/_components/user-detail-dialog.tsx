"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  CalendarDays,
  CircleCheck,
  CircleMinus,
  CircleX,
  Clock3,
  MailCheck,
  MailX,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { CopyValue } from "@/components/insights/shared";
import { UserActions } from "./user-actions";
import type { ConfirmAction } from "@/components/governance/confirmation";

const statusPresentation: Record<
  string,
  {
    label: string;
    variant: "secondary" | "outline" | "destructive";
    icon: LucideIcon;
  }
> = {
  active: { label: "启用", variant: "secondary", icon: CircleCheck },
  disabled: { label: "已禁用", variant: "outline", icon: CircleMinus },
  deleted: { label: "已注销", variant: "destructive", icon: CircleX },
};

export function UserDetailDialog({
  detail,
  onClose,
  onAction,
}: {
  detail: API.PlatformUserDetailView | null;
  onClose: () => void;
  onAction: (action: ConfirmAction) => void;
}) {
  const status = detail
    ? (statusPresentation[detail.user.status] ?? {
        label: detail.user.status,
        variant: "outline" as const,
        icon: CircleMinus,
      })
    : null;
  const StatusIcon = status?.icon;
  const EmailIcon = detail?.user.email_verified_at ? MailCheck : MailX;

  return (
    <Dialog open={Boolean(detail)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        overlayClassName="supports-backdrop-filter:backdrop-blur-none"
        className="admin-detail grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <DialogHeader className="relative shrink-0 border-b px-5 py-4 pr-14 sm:px-6 sm:pr-14">
          <DialogTitle>账号详情</DialogTitle>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-3 right-3"
              aria-label="关闭账号详情"
            >
              <X />
            </Button>
          </DialogClose>
        </DialogHeader>

        {detail ? (
          <div className="min-h-0 overflow-y-auto px-5 py-5 sm:px-6">
            <div className="flex flex-col gap-5">
              <section aria-label="账号资料" className="grid gap-4">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar className="size-12" aria-hidden="true">
                    <AvatarImage
                      src={detail.user.avatar_url || undefined}
                      alt={
                        detail.user.display_name.trim() ||
                        detail.user.email ||
                        "头像"
                      }
                    />
                    <AvatarFallback>
                      {Array.from(
                        (
                          detail.user.display_name.trim() ||
                          detail.user.email ||
                          ""
                        ).trim(),
                      )[0] || "织"}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Typeset
                      as="h2"
                      className="text-lg font-medium break-words"
                    >
                      {detail.user.display_name}
                    </Typeset>
                    <Typeset variant="muted" className="break-all">
                      {detail.user.email}
                    </Typeset>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {StatusIcon && status ? (
                    <Badge variant={status.variant}>
                      <StatusIcon data-icon="inline-start" />
                      {status.label}
                    </Badge>
                  ) : null}
                  <Badge variant="outline">
                    <EmailIcon data-icon="inline-start" />
                    邮箱{detail.user.email_verified_at ? "已验证" : "未验证"}
                  </Badge>
                </div>
              </section>

              <Separator />

              <section aria-label="账号信息" className="grid gap-4">
                <CopyValue label="账号 ID" value={detail.user.id} />
                <dl className="grid gap-3 text-sm">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <ShieldCheck className="size-4" aria-hidden="true" />
                      平台角色
                    </dt>
                    <dd className="text-right">
                      {isPlatformAdmin(detail.user.platform_role)
                        ? "平台管理员"
                        : "创作者"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <CalendarDays className="size-4" aria-hidden="true" />
                      注册日期
                    </dt>
                    <dd className="text-right">
                      {detail.user.create_time
                        ? new Date(detail.user.create_time).toLocaleDateString()
                        : "—"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt className="flex items-center gap-2 text-muted-foreground">
                      <Clock3 className="size-4" aria-hidden="true" />
                      最近登录
                    </dt>
                    <dd className="text-right">
                      {detail.user.last_login_at
                        ? new Date(detail.user.last_login_at).toLocaleString()
                        : "—"}
                    </dd>
                  </div>
                </dl>
              </section>

              <Separator />

              <UserActions detail={detail} onAction={onAction} />
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
