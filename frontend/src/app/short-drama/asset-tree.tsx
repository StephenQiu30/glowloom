"use client";
import { useState } from "react";
import {
  ChevronDown,
  FolderOpen,
  PanelLeft,
  LayoutGrid,
  List,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
export function AssetTree({
  context,
  focus,
  locked,
}: {
  context?: CanvasMentionContext;
  focus: (id: string) => void;
  locked: boolean;
}) {
  const [open, setOpen] = useState(true),
    [search, setSearch] = useState(""),
    [view, setView] = useState("list");
  const groups = new Map<string, string[]>();
  const nodes = context?.nodes ?? [];
  for (const node of nodes)
    if (
      (node.title + node.kind)
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    ) {
      const ids = groups.get(node.kind ?? "未分组") ?? [];
      ids.push(node.id);
      groups.set(node.kind ?? "未分组", ids);
    }
  return (
    <aside
      aria-label="画布资产库"
      className="absolute top-2 left-2 z-10 max-h-[calc(100%-5rem)] max-w-[80%] overflow-auto rounded-2xl bg-popover p-2 text-popover-foreground"
    >
      <div className="flex items-center gap-2">
        {open && (
          <>
            <h2 className="mr-auto pl-2 text-sm font-semibold">资产库</h2>
            <ToggleGroup
              type="single"
              size="sm"
              value={view}
              onValueChange={(v) => v && setView(v)}
              aria-label="资产展示方式"
            >
              <ToggleGroupItem value="list" aria-label="树形列表">
                <List />
              </ToggleGroupItem>
              <ToggleGroupItem value="grid" aria-label="网格">
                <LayoutGrid />
              </ToggleGroupItem>
            </ToggleGroup>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={open ? "收起资产库" : "展开资产库"}
          onClick={() => setOpen(!open)}
        >
          <PanelLeft />
        </Button>
      </div>
      {open && (
        <div className="mt-3 grid w-72 max-w-full gap-2">
          <Input
            type="search"
            aria-label="搜索画布资产"
            placeholder="搜索资产"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {Array.from(groups, ([kind, ids]) => (
            <Collapsible key={kind} defaultOpen>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" className="w-full justify-start">
                  <ChevronDown />
                  <FolderOpen />
                  {kind} {ids.length}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent
                className={
                  view === "grid" ? "grid grid-cols-2 gap-1" : "grid pl-5"
                }
              >
                {ids.map((id) => (
                  <Button
                    key={id}
                    disabled={locked}
                    variant={view === "grid" ? "secondary" : "ghost"}
                    className="min-w-0 justify-start"
                    onClick={() => focus(id)}
                  >
                    <span className="truncate">
                      {nodes.find((n) => n.id === id)?.title || kind}
                    </span>
                  </Button>
                ))}
              </CollapsibleContent>
            </Collapsible>
          ))}
          {context && !groups.size && (
            <p className="p-2 text-xs text-muted-foreground">
              {search ? "没有匹配的资产" : "暂无资产"}
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
