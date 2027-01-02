"use client";

// assistant-ui Elements · Artifact Card, with explicit navigation actions.
import { Typeset } from "@/components/ui/typeset";
import type { ComponentProps, ReactNode } from "react";
import { FileTextIcon } from "lucide-react";
import { cn } from "cn";
import { Card, CardContent } from "@/components/ui/card";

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
    <Card
      size="sm"
      data-slot="artifact-card"
      className={cn("@container/artifact w-full min-w-0", className)}
      {...props}
    >
      <CardContent className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden className="shrink-0 @max-[14rem]/artifact:hidden">
          {icon}
        </span>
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
      </CardContent>
    </Card>
  );
}
