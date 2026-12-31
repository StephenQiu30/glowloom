"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ComponentProps } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

export function EmptyState({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex w-full max-w-md flex-col items-center gap-7",
        className,
      )}
      {...props}
    />
  );
}

export function EmptyStateGreeting({
  className,
  ...props
}: ComponentProps<"h2">) {
  return (
    <Typeset
      as="h2"
      data-slot="empty-state-greeting"
      className={cn(
        "animate-in text-center text-2xl font-medium tracking-tight duration-(--ui-motion-duration-layout) fill-mode-both fade-in slide-in-from-bottom-1 motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  );
}

export function EmptyStateSuggestions({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-state-suggestions"
      className={cn("flex flex-wrap justify-center gap-2", className)}
      {...props}
    />
  );
}

export function EmptyStateSuggestion({
  index = 0,
  className,
  style,
  ...props
}: ComponentProps<typeof Button> & { index?: number }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-slot="empty-state-suggestion"
      style={{ animationDelay: `${Math.min(index, 4) * 30}ms`, ...style }}
      className={cn(
        "animate-in rounded-full px-4 font-normal duration-(--ui-motion-duration-layout) fill-mode-both fade-in slide-in-from-bottom-2 motion-safe:hover:-translate-y-px motion-safe:active:scale-[0.96] motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  );
}
