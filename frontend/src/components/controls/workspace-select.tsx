"use client";

import type { ComponentProps } from "react";
import { cn } from "cn";
import {
  SelectContent as BaseSelectContent,
  SelectItem as BaseSelectItem,
  SelectTrigger as BaseSelectTrigger,
} from "@/components/ui/select";
import styles from "./workspace-select.module.css";

export { Select, SelectGroup, SelectValue } from "@/components/ui/select";

export function SelectTrigger({
  className,
  variant,
  ...props
}: ComponentProps<typeof BaseSelectTrigger> & { variant?: "quiet" }) {
  return (
    <BaseSelectTrigger
      className={cn(
        styles.trigger,
        variant === "quiet" && styles.quiet,
        className,
      )}
      {...props}
    />
  );
}

export function SelectContent({
  className,
  position = "popper",
  align = "start",
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: ComponentProps<typeof BaseSelectContent>) {
  return (
    <BaseSelectContent
      className={cn(styles.content, className)}
      position={position}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      {...props}
    />
  );
}

export function SelectItem({
  className,
  ...props
}: ComponentProps<typeof BaseSelectItem>) {
  return <BaseSelectItem className={cn(styles.item, className)} {...props} />;
}
