"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { Typeset } from "@/components/ui/typeset";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message } from "@/components/ui/message";

// Standalone Chat Panel. The thread owns scrolling and turn identity.
export function ChatPanelUserMessage({
  className,
  children,
  text,
  pending,
  after,
  ...props
}: ComponentProps<"div"> & {
  text: React.ReactNode;
  pending?: boolean;
  after?: React.ReactNode;
}) {
  return (
    <Message align="end">
      <Bubble
        data-slot="chat-panel-user-message"
        {...props}
        align="end"
        variant="muted"
        className={cn("max-w-[85%]", className)}
      >
        <BubbleContent className="px-3.5 py-2.5 wrap-anywhere">
          {children}
          <Typeset
            className={cn("whitespace-pre-wrap", pending && "line-clamp-6")}
          >
            {text}
          </Typeset>
          {after}
        </BubbleContent>
      </Bubble>
    </Message>
  );
}

// An answer can contain block content, including tables and live controls.
export function ChatPanelAssistantMessage({
  className,
  ...props
}: ComponentProps<"article">) {
  return (
    <Message>
      <Bubble variant="ghost" className="w-full">
        <BubbleContent asChild className="w-full overflow-visible">
          <article
            data-slot="chat-panel-assistant-message"
            className={cn("w-full min-w-0 wrap-anywhere", className)}
            {...props}
          />
        </BubbleContent>
      </Bubble>
    </Message>
  );
}
