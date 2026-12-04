"use client";

import dynamic from "next/dynamic";
import { Suspense, useState } from "react";
import {
  Pencil,
  Settings as SettingsIcon,
  Share2,
  type LucideIcon,
} from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { IconAction } from "@/components/ui/icon-action";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import useSWR from "swr";
import { getMyProfileShareLink } from "@/api/identity";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { QrCodeShareDialog } from "@/components/qr-code-share-dialog";
import { SettingsSkeleton } from "./settings-skeleton";

const Settings = dynamic(() =>
  import("./account-page").then((m) => m.Settings),
);

export function ProfileActions({ actorId }: { actorId: string }) {
  const [sharing, setSharing] = useState(false);
  const { data, error, mutate } = useSWR(
    sharing ? ["profile-share-link", actorId] : null,
    () => getMyProfileShareLink(),
    { shouldRetryOnError: false },
  );
  return (
    <ButtonGroup aria-label="个人资料操作">
      <AccountDialogAction
        initialView="profile"
        icon={Pencil}
        label="编辑资料"
      />
      <AccountDialogAction
        initialView="home"
        icon={SettingsIcon}
        label="账号设置"
      />
      <QrCodeShareDialog
        open={sharing}
        onOpenChange={setSharing}
        url={data?.url}
        filename="织光个人名片"
        title="分享个人名片"
        description="访客可查看你的头像、昵称和简介。"
        fallback={
          error ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3"
            >
              链接暂时无法生成
              <Button variant="outline" onClick={() => void mutate()}>
                重试
              </Button>
            </div>
          ) : (
            <Skeleton
              className="mx-auto size-48"
              aria-label="正在生成分享链接"
            />
          )
        }
      >
        <IconAction icon={Share2} label="分享个人名片" />
      </QrCodeShareDialog>
    </ButtonGroup>
  );
}

function AccountDialogAction({
  initialView,
  icon,
  label,
}: {
  initialView: "profile" | "home";
  icon: LucideIcon;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <IconAction icon={icon} label={label} />
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="account-settings-dialog sm:max-w-[480px]"
      >
        <Suspense
          fallback={
            <>
              <DialogTitle>{label}</DialogTitle>
              <SettingsSkeleton />
            </>
          }
        >
          <Settings
            embedded
            initialView={initialView}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      </DialogContent>
    </Dialog>
  );
}
