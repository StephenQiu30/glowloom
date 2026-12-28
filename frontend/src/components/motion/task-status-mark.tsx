"use client";

import { cn } from "cn";
import StatusMark, {
  type StatusMarkStatus,
} from "@/components/ui/react-bits/StatusMark";

/** Single-responsibility morphing task status glyph powered by React Bits StatusMark. */
export function TaskStatusMark({
  status,
  size = 15,
  progress,
  className,
}: {
  status: StatusMarkStatus;
  size?: number;
  progress?: number;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0", className)}>
      <StatusMark
        status={status}
        progress={progress}
        size={size}
        strokeWidth={2.2}
        color="var(--muted-foreground)"
        doneColor="var(--primary)"
        errorColor="var(--destructive)"
        strike={false}
      />
    </span>
  );
}
