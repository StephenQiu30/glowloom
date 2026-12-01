import type { ComponentProps } from "react";
import { UserRound } from "lucide-react";
import { cn } from "cn";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

export function AccountAvatar({
  size = "default",
  className,
  ...props
}: ComponentProps<typeof Avatar>) {
  return (
    <Avatar
      aria-hidden="true"
      size={size}
      className={cn(size === "sm" && "after:border-border/60", className)}
      {...props}
    >
      <AvatarFallback
        className={cn(size === "sm" && "bg-secondary text-foreground/85")}
      >
        <UserRound
          className={size === "sm" ? "size-3.5" : "size-(--ui-icon-size)"}
        />
      </AvatarFallback>
    </Avatar>
  );
}
