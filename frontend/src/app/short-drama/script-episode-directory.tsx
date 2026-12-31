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
      className="mx-0 min-w-0 gap-0 border-0 px-0"
    >
      {episodes.map((ep, i) => {
        const label = "第 " + (ep.seq_no ?? i + 1) + " 集";
        const title = episodeSubtitle(ep.title ?? "");
        const picked = ep.id === current;
        return (
          <SidebarMenuSubItem key={ep.id} className="min-w-0">
            <SidebarMenuButton
              className="h-auto min-h-8 gap-1 rounded-sm px-1 py-1 text-sm text-muted-foreground data-[active=true]:bg-transparent data-[active=true]:text-foreground pointer-coarse:min-h-11"
              ref={picked ? selected : undefined}
              isActive={picked}
              aria-current={picked ? "page" : undefined}
              disabled={disabled}
              title={[label, title].filter(Boolean).join(" · ")}
              onClick={() => select(ep.id)}
            >
              <Typeset as="span" className="shrink-0 tabular-nums">
                {label}
              </Typeset>
              {title && (
                <Typeset
                  as="span"
                  aria-hidden={
                    Number(englishEpisode.exec(title)?.[1]) ===
                      (ep.seq_no ?? i + 1) || undefined
                  }
                  className="min-w-0 wrap-anywhere whitespace-normal! text-muted-foreground"
                >
                  {title}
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

const englishEpisode = /^EP(?:ISODE)?\.?\s*(\d+)$/iu;
export function episodeSubtitle(raw: string) {
  const title = layoutLine(raw);
  if (englishEpisode.test(title)) return title;
  return title.replace(
    /^(?:第\s*[零〇一二三四五六七八九十百两\d]+\s*集|EP(?:ISODE)?\.?\s*\d+)(?=$|[\s:：、.-])[\s:：、.-]*/iu,
    "",
  );
}

export function episodeLabel(episode: API.Episode, index: number) {
  return [
    "第 " + (episode.seq_no ?? index + 1) + " 集",
    episodeSubtitle(episode.title ?? ""),
  ]
    .filter(Boolean)
    .join(" · ");
}
