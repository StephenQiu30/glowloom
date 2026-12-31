"use client";
import { Typeset } from "@/components/ui/typeset";
import { useId, useRef, useState } from "react";
import {
  BookOpen,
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
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
export function AssetTree({
  script,
  context,
  focus,
  locked,
}: {
  script?: { title: string; show: () => void };
  context?: CanvasMentionContext;
  focus: (id: string) => void;
  locked: boolean;
}) {
  const [open, setOpen] = useState(false),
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
  const showScript =
    script &&
    ("剧本" + script.title).toLowerCase().includes(search.trim().toLowerCase());
  const panelID = useId();
  const restoreFocus = useRef(false);
  function toggle() {
    restoreFocus.current = true;
    setOpen(!open);
  }
  function focusToggle(button: HTMLButtonElement | null) {
    if (button && restoreFocus.current) {
      button.focus();
      restoreFocus.current = false;
    }
  }
  if (!open) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="absolute start-4 top-[calc(var(--drama-canvas-header-height,0px)+0.5rem)] z-20"
        data-canvas-asset-library
        aria-label="打开资产库"
        aria-expanded={false}
        aria-controls={panelID}
        ref={focusToggle}
        onClick={toggle}
      >
        资产库{" "}
        <PanelLeft data-icon="inline-end" className="text-muted-foreground" />
      </Button>
    );
  }
  return (
    <aside
      id={panelID}
      data-canvas-asset-library
      aria-label="画布资产库"
      className="absolute start-2 top-[calc(var(--drama-canvas-header-height,0px)+0.25rem)] bottom-16 z-20 w-[21.25rem] max-w-[calc(100%-1rem)]"
    >
      <Card size="sm" className="h-full min-h-0 gap-2">
        <CardHeader className="flex flex-col items-stretch gap-2">
          <div className="flex items-center justify-between gap-2">
            <Typeset as="h2" variant="body" className="font-semibold">
              资产库
            </Typeset>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="收起资产库"
              aria-expanded={true}
              aria-controls={panelID}
              ref={focusToggle}
              onClick={toggle}
            >
              <PanelLeft />
            </Button>
          </div>
          <Input
            type="search"
            aria-label="搜索画布资产"
            placeholder="搜索资产库"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ToggleGroup
            type="single"
            size="sm"
            value={view}
            onValueChange={(v) => v && setView(v)}
            aria-label="资产展示方式"
            className="self-end"
          >
            <ToggleGroupItem value="list" aria-label="树形列表">
              <List />
            </ToggleGroupItem>
            <ToggleGroupItem value="grid" aria-label="网格">
              <LayoutGrid />
            </ToggleGroupItem>
          </ToggleGroup>
        </CardHeader>
        <CardContent className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {showScript && (
            <Button
              variant="ghost"
              className="w-full justify-start"
              title={script.title}
              onClick={() => {
                toggle();
                script.show();
              }}
            >
              <BookOpen />
              <Typeset as="span" className="truncate">
                剧本 · {script.title}
              </Typeset>
            </Button>
          )}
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
                    <Typeset as="span" className="truncate">
                      {nodes.find((n) => n.id === id)?.title || kind}
                    </Typeset>
                  </Button>
                ))}
              </CollapsibleContent>
            </Collapsible>
          ))}
          {context && !showScript && !groups.size && (
            <Typeset variant="caption" className="p-2">
              {search ? "没有匹配的资产" : "暂无资产"}
            </Typeset>
          )}
        </CardContent>
      </Card>
    </aside>
  );
}
