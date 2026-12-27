"use client";

// assistant-ui Elements · Artifact Card, with explicit navigation actions.
import type { ComponentProps, ReactNode } from "react";
import { FileTextIcon } from "lucide-react";
import { cn } from "cn";
import { paper } from "./surfaces";

export function ArtifactCard({
  title,
  meta,
  icon = <FileTextIcon className="size-4" />,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  title: string;
  meta?: string;
  icon?: ReactNode;
}) {
  return (
    <div
      data-slot="artifact-card"
      className={cn(
        paper,
        "@container/artifact flex w-full min-w-0 items-center gap-2.5 rounded-2xl p-3",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.05] text-muted-foreground @max-[14rem]/artifact:hidden"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p title={title} className="truncate text-[13.5px] font-medium">
          {title}
        </p>
        {meta && (
          <p className="truncate text-xs text-muted-foreground">{meta}</p>
        )}
      </div>
      {children}
    </div>
  );
}
