"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { field } from "./surfaces";

export function ChatPanelUserMessage({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="chat-panel-user-message"
      className={cn(
        field,
        "animate-in self-end rounded-2xl px-3 py-1.5 text-xs duration-300 fade-in slide-in-from-bottom-1 motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  );
}
