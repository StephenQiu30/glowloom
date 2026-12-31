"use client";

// assistant-ui Elements · Artifact Card, with explicit navigation actions.
import { Typeset } from "@/components/ui/typeset";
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
      <Typeset
        as="span"
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.05] text-muted-foreground @max-[14rem]/artifact:hidden"
      >
        {icon}
      </Typeset>
      <div className="min-w-0 flex-1">
        <Typeset title={title} variant="label" className="truncate">
          {title}
        </Typeset>
        {meta && (
          <Typeset variant="caption" className="truncate">
            {meta}
          </Typeset>
        )}
      </div>
      {children}
    </div>
  );
}
