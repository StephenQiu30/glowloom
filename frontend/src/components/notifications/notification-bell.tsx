"use client";

import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "cn";
import { useNotificationCenter } from "./notification-center";
import "./notification-bell.css";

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
      className={cn("notification-bell", outline && "max-md:size-11")}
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
      <span className="notification-bell-symbol" aria-hidden="true">
        <Bell />
        {count ? (
          <Badge className="notification-bell-count">
            {count > 99 ? "99+" : count}
          </Badge>
        ) : null}
      </span>
    </Button>
  );
}
