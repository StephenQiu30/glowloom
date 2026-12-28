"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "cn";
import LatticeLoader, {
  type LatticeStatus,
} from "@/components/ui/react-bits/LatticeLoader";
import RefineFrame, {
  type RefineFrameStatus,
} from "@/components/ui/react-bits/RefineFrame";

/** Single-responsibility AI generation lattice indicator powered by React Bits LatticeLoader. */
export function GenerationProgress({
  label,
  status = "working",
  showTimer = false,
  className,
  ...props
}: {
  label: string;
  status?: LatticeStatus;
  showTimer?: boolean;
  className?: string;
} & Omit<ComponentProps<"div">, "children" | "color">) {
  return (
    <div
      data-slot="generation-progress"
      className={cn("flex items-center justify-center", className)}
      {...props}
    >
      <LatticeLoader
        label={label}
        doneLabel={label}
        errorLabel={label}
        status={status}
        pattern="orbit"
        grid={3}
        shape="round"
        color="var(--foreground)"
        doneColor="var(--foreground)"
        errorColor="var(--destructive)"
        cellSize={6}
        gap={3}
        fontSize={13}
        showTimer={showTimer}
      />
    </div>
  );
}

/** Single-responsibility media generation frame powered by React Bits RefineFrame. */
export function MediaRefineFrame({
  status,
  aspectRatio,
  labels,
  onRetry,
  children,
  className,
}: {
  status: RefineFrameStatus;
  aspectRatio?: string;
  labels?: Partial<Record<RefineFrameStatus, string>>;
  onRetry?: () => void;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <RefineFrame
      status={status}
      aspectRatio={aspectRatio}
      background="var(--muted)"
      color="var(--foreground)"
      radius={12}
      labels={{
        queued: "排队中",
        generating: "正在生成",
        refining: "正在精修",
        complete: "已完成",
        error: "生成失败",
        ...labels,
      }}
      retryLabel="重试"
      onRetry={onRetry}
      className={cn("w-full", className)}
    >
      {children}
    </RefineFrame>
  );
}
