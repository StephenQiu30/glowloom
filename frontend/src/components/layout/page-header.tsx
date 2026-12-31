import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { cn } from "cn";
import { PageActionToolbar } from "./page-toolbar";
import { ToolbarGroup } from "@/components/ui/toolbar";

/** Shared page geometry; actions retain their business permissions and state. */
export function PageHeader({
  title,
  className,
  hideTitle = false,
  description,
  children,
}: {
  title: ReactNode;
  className?: string;
  hideTitle?: boolean;
  description?: ReactNode;
  children?: ReactNode;
}) {
  const actions = children ? (
    <PageActionToolbar local={!hideTitle || Boolean(description)}>
      <ToolbarGroup appearance="plain" className="max-w-full flex-wrap">
        {children}
      </ToolbarGroup>
    </PageActionToolbar>
  ) : null;
  if (hideTitle && !description)
    return (
      <>
        <Typeset as="h1" className="sr-only">
          {title}
        </Typeset>
        {actions}
      </>
    );
  return (
    <header className={cn("workspace-page-header", className)}>
      {hideTitle ? (
        <Typeset as="h1" className="sr-only">
          {title}
        </Typeset>
      ) : null}
      {!hideTitle || description ? (
        <div className="workspace-page-heading">
          {!hideTitle ? (
            <Typeset as="h1" variant="display">
              {title}
            </Typeset>
          ) : null}
          {description ? (
            <Typeset as="div" variant="muted" className="mt-2">
              {description}
            </Typeset>
          ) : null}
        </div>
      ) : null}
      {actions}
    </header>
  );
}
