"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import { Typeset } from "@/components/ui/typeset";

// Quoted excerpt from assistant-ui Quote Reply. The host resolves the source.
export function QuoteReply({
  className,
  ...props
}: ComponentProps<"blockquote">) {
  return (
    <Typeset
      as="blockquote"
      variant="caption"
      data-slot="quote-reply"
      className={cn(
        "min-w-0 border-s-2 ps-2.5 leading-relaxed wrap-anywhere",
        className,
      )}
      {...props}
    />
  );
}
