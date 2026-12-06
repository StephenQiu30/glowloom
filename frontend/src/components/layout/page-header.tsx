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
        <h1 className="sr-only">{title}</h1>
        {actions}
      </>
    );
  return (
    <header className={cn("workspace-page-header", className)}>
      {hideTitle ? <h1 className="sr-only">{title}</h1> : null}
      {!hideTitle || description ? (
        <div className="workspace-page-heading">
          {!hideTitle ? <h1>{title}</h1> : null}
          {description ? (
            <div className="workspace-page-description">{description}</div>
          ) : null}
        </div>
      ) : null}
      {actions}
    </header>
  );
}
