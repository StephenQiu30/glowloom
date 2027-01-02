"use client";

import { cn } from "cn";
import { useState } from "react";
import { Boxes, MapPin, UserRound, X } from "lucide-react";
import {
  assetLabels,
  type AssetKind,
} from "@/components/projects/project-definitions";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useProductionEntries } from "@/components/projects/use-production-entries";

const icons = { character: UserRound, location: MapPin, prop: Boxes };

export function ProductionLinks({
  counts,
  label,
  stretch,
  onLibrary,
}: {
  stretch?: boolean;
  counts: Record<AssetKind, number>;
  label: string;
  onLibrary: (kind: AssetKind) => void;
}) {
  const keys = (Object.keys(icons) as AssetKind[]).filter(
    (kind) => counts[kind] > 0,
  );
  if (!keys.length) return null;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap items-center justify-center gap-1.5"
    >
      {keys.map((kind) => {
        const Icon = icons[kind];
        return (
          <Button
            key={kind}
            size="sm"
            variant="secondary"
            className={cn("min-h-8 gap-1.5 tabular-nums", stretch && "flex-1")}
            onClick={() => onLibrary(kind)}
          >
            <Icon aria-hidden data-icon="inline-start" />
            {assetLabels[kind]} {counts[kind]}
          </Button>
        );
      })}
    </div>
  );
}

function confirmed(kind: AssetKind, entries?: API.Summary[]) {
  const ids = new Set<string>();
  for (const { head } of entries ?? []) {
    if (
      head?.kind === kind &&
      head.id &&
      !head.deleted &&
      !head.redirect_id &&
      head.confirmed_version_id &&
      head.current_version_id === head.confirmed_version_id
    )
      ids.add(head.id);
  }
  return ids.size;
}

export function ProductionStart({
  owner,
  projectID,
  onLibrary,
  onBook,
}: {
  owner: string;
  projectID: string;
  onLibrary: (kind: AssetKind) => void;
  onBook: () => void;
}) {
  const [hidden, setHidden] = useState(false);
  const groups = useProductionEntries(owner, projectID, !hidden);
  if (hidden) return null;
  const lists = Object.values(groups);
  const failed = lists.some((list) => list.error);
  const counts = {
    character: confirmed("character", groups.character.data?.entries),
    location: confirmed("location", groups.location.data?.entries),
    prop: confirmed("prop", groups.prop.data?.entries),
  };
  const ready = Object.values(counts).some(Boolean);
  return (
    <div className="pointer-events-none absolute inset-x-0 top-16 bottom-20 z-10 flex items-center justify-center px-4">
      <section
        aria-label="制作资产引导"
        className="pointer-events-auto relative max-h-full w-full max-w-md overflow-auto overscroll-contain rounded-xl bg-background/90"
      >
        <Button
          className="absolute top-1 right-1"
          size="icon-sm"
          variant="ghost"
          aria-label="关闭资产引导"
          onClick={() => setHidden(true)}
        >
          <X />
        </Button>
        <Empty className="px-3 py-8">
          {failed ? (
            <>
              <EmptyTitle>暂时无法读取资产库</EmptyTitle>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  for (const list of lists) if (list.error) void list.mutate();
                }}
              >
                重新加载
              </Button>
            </>
          ) : lists.some((list) => !list.data) ? (
            <Spinner aria-label="正在读取资产库" />
          ) : (
            <>
              <EmptyHeader>
                <EmptyTitle className="text-lg">
                  {ready ? "从资产库开始制作" : "从剧本中提取资产"}
                </EmptyTitle>
                <EmptyDescription>
                  {ready
                    ? "选择分类，在资产详情中打开角色、场景或道具。已加入画布的资产会直接定位。"
                    : "在助手中核对角色、场景和道具。选择要制作的资产后再加入画布。"}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                {ready ? (
                  <ProductionLinks
                    counts={counts}
                    label="已确认资产"
                    onLibrary={onLibrary}
                  />
                ) : (
                  <Button onClick={onBook}>全剧拆解</Button>
                )}
              </EmptyContent>
            </>
          )}
        </Empty>
      </section>
    </div>
  );
}
