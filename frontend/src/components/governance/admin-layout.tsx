"use client";
import { Typeset } from "@/components/ui/typeset";
import { IconAction } from "@/components/ui/icon-action";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ButtonGroup } from "@/components/ui/button-group";
import { ToolbarGroup } from "@/components/ui/toolbar";

/** Selected actions occupy the same space as the default page actions. */
export function SelectionToolbar({ children }: { children: ReactNode }) {
  return <ButtonGroup data-toolbar-default>{children}</ButtonGroup>;
}

/** Owned by the persistent application shell, outside route loading boundaries. */
export function AdminWorkspace({ children }: { children: ReactNode }) {
  return <div className="admin-workspace">{children}</div>;
}
export function AdminHeading({
  title,
  hideTitle = false,
  description,
  children,
}: {
  title: string;
  hideTitle?: boolean;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <PageHeader
      title={title}
      hideTitle={hideTitle}
      className="admin-heading"
      description={description}
    >
      {children}
    </PageHeader>
  );
}
export function SelectionBar({
  count,
  total,
  disabled,
  inToolbar = false,
  onClear,
  children,
}: {
  count: number;
  total?: number;
  disabled?: boolean;
  inToolbar?: boolean;
  onClear: () => void;
  children: ReactNode;
}) {
  if (!count) return null;
  const controls = (
    <ToolbarGroup
      appearance="plain"
      separated
      className="flex-wrap"
      data-toolbar-selection
    >
      <Typeset as="span" variant="body" aria-live="polite">
        已选 {count}
        {total === undefined ? "" : ` / ${total}`} 项
      </Typeset>
      <IconAction
        variant="ghost"
        disabled={disabled}
        onClick={onClear}
        icon={X}
        label="清除选择"
      />
      <ToolbarGroup
        appearance="plain"
        className="sm:ml-auto"
        aria-label="所选项操作"
      >
        {children}
      </ToolbarGroup>
    </ToolbarGroup>
  );
  return inToolbar ? (
    controls
  ) : (
    <PageActionToolbar label="批量操作" selection>
      {controls}
    </PageActionToolbar>
  );
}
