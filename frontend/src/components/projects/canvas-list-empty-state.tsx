import type { ReactNode } from "react";
import { PanelsTopLeft } from "lucide-react";
import { ContentState } from "@/components/layout/content-state";

export type CanvasListEmptyKind =
  "search" | "filtered" | "active" | "archived" | "deleted";

export const canvasEmptyTitles: Record<CanvasListEmptyKind, string> = {
  search: "没有匹配的画布",
  filtered: "没有匹配的画布",
  active: "还没有画布",
  archived: "没有已归档的画布",
  deleted: "回收站为空",
};

export function CanvasListEmptyState({
  kind,
  actions,
  className,
}: {
  kind: CanvasListEmptyKind;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <ContentState
      className={className}
      icon={PanelsTopLeft}
      title={canvasEmptyTitles[kind]}
      actions={actions}
    />
  );
}
