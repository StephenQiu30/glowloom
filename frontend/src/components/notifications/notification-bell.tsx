"use client";

import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useNotificationCenter } from "./notification-center";

export function NotificationBell({
  onLogin,
  variant = "outline",
}: {
  onLogin: () => void;
  variant?: "ghost" | "outline";
}) {
  const center = useNotificationCenter();
  const count = center?.summary?.unread_count;
  const outline = variant === "outline";
  return (
    <Button
      variant={variant}
      size={outline ? "icon-lg" : "icon"}
      data-size={outline ? undefined : "toolbar-icon"}
      className={outline ? "relative max-md:size-11" : "relative"}
      data-notification-trigger
      aria-label={
        !center?.signedIn
          ? "消息中心"
          : count === undefined
            ? "消息中心，未读数量暂不可用"
            : `消息中心，${count}条未读`
      }
      aria-expanded={center?.inboxOpen ?? false}
      aria-haspopup="dialog"
      onClick={() =>
        center?.signedIn ? center.setInboxOpen(!center.inboxOpen) : onLogin()
      }
    >
      <Bell aria-hidden="true" />
      {count ? (
        <Badge
          variant="secondary"
          className="absolute top-0.5 right-0.5 z-10 h-4 min-w-4 px-1 text-[10px] leading-none tabular-nums"
        >
          {count > 99 ? "99+" : count}
        </Badge>
      ) : null}
    </Button>
  );
}
