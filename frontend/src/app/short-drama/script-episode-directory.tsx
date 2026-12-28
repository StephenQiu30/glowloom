"use client";
import { ChevronRight, ListTree } from "lucide-react";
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
import { layoutLine } from "./script-assets";

export type EpisodeDirectoryProps = {
  episodes: (API.Episode & { id: string })[];
  current?: string;
  disabled?: boolean;
  select: (id: string) => void;
};
export function ScriptEpisodeDirectory({
  episodes,
  current,
  disabled,
  select,
}: EpisodeDirectoryProps) {
  const active = episodes.findIndex((e) => e.id === current);
  const [expanded, setExpanded] = useState(true);
  const activeGroup = Math.max(0, Math.floor(active / 10));
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (expanded && current)
      selected.current?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
  }, [current, expanded]);
  function entries(start: number) {
    return (
      <SidebarMenuSub
        aria-label={`第 ${start + 1} 至 ${Math.min(start + 10, episodes.length)} 集`}
        className="mr-0 min-w-0 pr-0"
      >
        {episodes.slice(start, start + 10).map((ep, i) => {
          const label = "第 " + (ep.seq_no ?? start + i + 1) + " 集";
          const title = layoutLine(ep.title ?? "").replace(
            /^(?:第\s*[零〇一二三四五六七八九十百两\d]+\s*集|EP(?:ISODE)?\.?\s*\d+)(?=$|[\s:：、.-])[\s:：、.-]*/iu,
            "",
          );
          const picked = ep.id === current;
          return (
            <SidebarMenuSubItem key={ep.id} className="min-w-0">
              <SidebarMenuButton
                ref={picked ? selected : undefined}
                isActive={picked}
                aria-current={picked ? "page" : undefined}
                disabled={disabled}
                title={[label, title].filter(Boolean).join(" · ")}
                onClick={() => select(ep.id)}
              >
                <span className="shrink-0 tabular-nums">{label}</span>
                {title && (
                  <span className="truncate text-muted-foreground">
                    {title}
                  </span>
                )}
              </SidebarMenuButton>
            </SidebarMenuSubItem>
          );
        })}
      </SidebarMenuSub>
    );
  }
  return (
    <Collapsible asChild open={expanded} onOpenChange={setExpanded}>
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton>
            <ListTree />
            <span>分集目录</span>
            <span className="ml-auto text-xs text-muted-foreground">
              {episodes.length}
            </span>
            <ChevronRight className="group-data-[state=open]/menu-button:rotate-90" />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent>
          {episodes.length <= 10
            ? entries(0)
            : Array.from(
                { length: Math.ceil(episodes.length / 10) },
                (_, n) => (
                  <Collapsible
                    key={n === activeGroup ? "active" + n : n}
                    defaultOpen={n === activeGroup}
                  >
                    <CollapsibleTrigger asChild>
                      <SidebarMenuButton className="pl-5 text-xs text-muted-foreground">
                        <ChevronRight className="group-data-[state=open]/menu-button:rotate-90" />
                        第 {n * 10 + 1}–{Math.min(n * 10 + 10, episodes.length)}{" "}
                        集
                      </SidebarMenuButton>
                    </CollapsibleTrigger>
                    <CollapsibleContent>{entries(n * 10)}</CollapsibleContent>
                  </Collapsible>
                ),
              )}
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}
