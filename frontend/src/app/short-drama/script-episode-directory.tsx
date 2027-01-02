"use client";
import { Typeset } from "@/components/ui/typeset";
import { ChevronRight, CircleCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { episodeSubtitle } from "@/lib/script-labels";

export type EpisodeDirectoryProps = {
  episodes: (API.Episode & { id: string })[];
  sceneCounts?: ReadonlyMap<string, number>;
  current?: string;
  disabled?: boolean;
  select: (id: string) => void;
};
export function ScriptEpisodeDirectory({
  episodes,
  current,
  disabled,
  sceneCounts,
  select,
}: EpisodeDirectoryProps) {
  const [expanded, setExpanded] = useState(true);

  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (expanded && current)
      selected.current?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
  }, [current, expanded]);
  const entries = (
    <SidebarMenuSub
      aria-label="分集目录"
      className="mx-0 min-w-0 translate-x-0 gap-0 border-0 px-0"
    >
      {episodes.map((ep, i) => {
        const label = "第 " + (ep.seq_no ?? i + 1) + " 集";
        const title = episodeSubtitle(ep.title ?? "", ep.seq_no ?? i + 1);
        const picked = ep.id === current;
        const count = sceneCounts?.get(ep.id);
        return (
          <SidebarMenuSubItem key={ep.id} className="min-w-0">
            <SidebarMenuButton
              className="h-auto min-h-8 gap-1 rounded-sm px-1 py-1 text-sm text-muted-foreground data-[active=true]:bg-muted data-[active=true]:font-medium data-[active=true]:text-foreground pointer-coarse:min-h-11"
              ref={picked ? selected : undefined}
              isActive={picked}
              aria-current={picked ? "page" : undefined}
              disabled={disabled}
              title={[label, episodeSubtitle(ep.title ?? "")]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => select(ep.id)}
            >
              <Typeset as="span" className="shrink-0 tabular-nums">
                {label}
              </Typeset>
              {title && (
                <Typeset as="span" className="min-w-0 truncate">
                  {title}
                </Typeset>
              )}
              {count != null && count > 0 && (
                <Typeset
                  as="span"
                  variant="caption"
                  className="ml-auto shrink-0 pl-1 tabular-nums"
                  title="按正文场标统计"
                >
                  {count} 场
                </Typeset>
              )}
            </SidebarMenuButton>
          </SidebarMenuSubItem>
        );
      })}
    </SidebarMenuSub>
  );
  return (
    <Collapsible asChild open={expanded} onOpenChange={setExpanded}>
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton>
            <CircleCheck className="fill-primary text-primary-foreground" />
            <Typeset as="span">剧本正文</Typeset>
            <ChevronRight className="ml-auto group-data-[state=open]/menu-button:rotate-90" />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent>{entries}</CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}
