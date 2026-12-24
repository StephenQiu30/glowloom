"use client";

import dynamic from "next/dynamic";
import { Suspense, useState } from "react";
import {
  Pencil,
  Settings as SettingsIcon,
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
import { ProfileShare } from "./profile-share";
import { SettingsSkeleton } from "./settings-skeleton";

const Settings = dynamic(() =>
  import("./account-page").then((m) => m.Settings),
);

export function ProfileActions({ actorId }: { actorId: string }) {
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
      <ProfileShare actorId={actorId} />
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
      <DialogContent aria-describedby={undefined} className="sm:max-w-lg">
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
