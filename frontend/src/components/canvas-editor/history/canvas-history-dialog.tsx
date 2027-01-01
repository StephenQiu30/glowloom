"use client";

import { Typeset } from "@/components/ui/typeset";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { useContext, useState, type ReactNode } from "react";
import useSWRInfinite from "swr/infinite";
import { ChevronDown } from "lucide-react";
import { listProjectOperations } from "@/api/operations";
import {
  activeTask,
  generationStatusLabel,
  requireTask,
} from "@/components/generation/contracts";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { GenerationStatusBadge } from "@/components/generation/generation-placeholder";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { CanvasMediaContext } from "../lib/canvas-media-context.ts";

const categories = {
  all: "全部",
  image: "图片",
  video: "视频",
  audio: "音频",
} as const;
type Category = keyof typeof categories;
const time = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
});
type Locate = (nodeID: string) => void;

export function CanvasHistoryDialog({
  children,
  onUsage,
  onLocate,
}: {
  children: ReactNode;
  onUsage?: () => void;
  onLocate?: Locate;
}) {
  const [open, setOpen] = useState(false);
  const context = useContext(CanvasMediaContext);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="center"
        sideOffset={12}
        collisionPadding={12}
        aria-label="生成历史"
        className="canvas-header-popup w-80 gap-0 p-0"
        data-canvas-wheel-scroll
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
      >
        {open &&
          (context?.projectId && context.canvasId ? (
            <CanvasGenerationHistory
              key={context.projectId + context.canvasId}
              projectID={context.projectId}
              canvasID={String(context.canvasId)}
              onUsage={
                onUsage &&
                (() => {
                  setOpen(false);
                  onUsage();
                })
              }
              onLocate={
                onLocate &&
                ((id) => {
                  onLocate(id);
                  setOpen(false);
                })
              }
            />
          ) : (
            <Typeset
              role="alert"
              className="py-4 text-center text-muted-foreground"
            >
              无法读取生成历史
            </Typeset>
          ))}
      </PopoverContent>
    </Popover>
  );
}
export function CanvasGenerationHistory({
  projectID,
  canvasID,
  onUsage,
  onLocate,
}: {
  projectID: string;
  canvasID: string;
  onUsage?: () => void;
  onLocate?: Locate;
}) {
  const [category, setCategory] = useState<Category>("all");
  return (
    <>
      <header className="mx-4 mt-4 flex h-9 items-center justify-between">
        <Typeset as="h2" variant="label">
          生成历史
        </Typeset>
        {onUsage && (
          <Button onClick={onUsage} variant="ghost" size="sm">
            积分明细
          </Button>
        )}
      </header>
      <Tabs
        className="mt-1 gap-3"
        value={category}
        onValueChange={(v) => setCategory(v as Category)}
      >
        <TabsList
          variant="line"
          aria-label="生成历史类型"
          className="canvas-history-tabs"
        >
          {(Object.keys(categories) as Category[]).map((k) => (
            <TabsTrigger key={k} value={k}>
              {categories[k]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={category} className="mx-4 mb-4">
          <HistoryList
            key={category}
            {...{ projectID, canvasID, category, onLocate }}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}
function HistoryList({
  projectID,
  canvasID,
  category,
  onLocate,
}: {
  projectID: string;
  canvasID: string;
  category: Category;
  onLocate?: Locate;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const query = useSWRInfinite<API.TaskPageResponse>(
    (index, previous) =>
      index && !previous?.next_cursor
        ? null
        : [
            "canvas-generation-history",
            projectID,
            canvasID,
            category,
            previous?.next_cursor ?? "",
            pageSize,
          ],
    async ([, project, canvas, kind, cursor, limit]: [
      string,
      string,
      string,
      Category,
      string,
      number,
    ]) => {
      const page = await listProjectOperations({
        pid: project,
        canvas_id: canvas,
        capability: kind === "all" ? undefined : kind + ".generate",
        cursor: cursor || undefined,
        limit,
      });
      if (
        !Array.isArray(page.items) ||
        (page.next_cursor != null &&
          (typeof page.next_cursor !== "string" || page.next_cursor === cursor))
      )
        throw Error("生成历史暂时无法读取");
      for (const item of page.items) {
        requireTask(item, project);
        if (item.source?.canvas_id !== canvas)
          throw Error("生成历史来源不匹配");
      }
      return page;
    },
    {
      shouldRetryOnError: false,
      refreshInterval: (pages) =>
        pages?.some((p) =>
          p.items?.some(
            (t) =>
              activeTask(t.status) ||
              (t.status === "manual" && !t.failure_code),
          ),
        )
          ? 10000
          : 0,
    },
  );
  const items = [
    ...new Map(
      (query.data ?? []).flatMap((p) =>
        (p.items ?? []).map((t) => [t.id, t] as const),
      ),
    ).values(),
  ];
  return (
    <div
      className="max-h-[min(60dvh,var(--radix-popover-content-available-height))] overflow-y-auto"
      data-canvas-wheel-scroll
    >
      {query.error && (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 py-4 text-muted-foreground"
        >
          生成历史暂时无法读取
          <Button
            variant="outline"
            size="sm"
            onClick={() => void query.mutate()}
          >
            重新读取
          </Button>
        </div>
      )}
      {query.isLoading && (
        <Typeset
          role="status"
          className="grid min-h-[91px] place-items-center text-center text-muted-foreground"
        >
          正在读取历史
        </Typeset>
      )}
      {!query.isLoading && !query.error && !items.length && (
        <Typeset className="grid min-h-[91px] place-items-center text-center text-muted-foreground">
          暂无生成历史
        </Typeset>
      )}
      <ul aria-label="生成记录" className="divide-y divide-border">
        {items.map((item) => (
          <li key={item.id}>
            <HistoryItem
              item={item}
              projectID={projectID}
              onLocate={onLocate}
            />
          </li>
        ))}
      </ul>
      {items.length > 0 && (
        <PageSizeSelect
          label="画布生成历史每页数量"
          value={pageSize}
          disabled={query.isValidating}
          onChange={setPageSize}
        />
      )}
      {query.data?.at(-1)?.next_cursor && (
        <Button
          variant="ghost"
          size="sm"
          disabled={query.isValidating}
          onClick={() => void query.setSize(query.size + 1)}
        >
          更多记录
        </Button>
      )}
    </div>
  );
}
function HistoryItem({
  item,
  projectID,
  onLocate,
}: {
  item: API.TaskSummary;
  projectID: string;
  onLocate?: Locate;
}) {
  const date = item.create_time && new Date(item.create_time);
  const results = item.canvas_results ?? [];
  const nodeID = item.source?.node_id;
  return (
    <article className="grid gap-2 py-2">
      <Collapsible>
        <header className="flex items-center justify-between gap-2">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 px-1"
              aria-label={`${item.model_name || "生成任务"}详情`}
            >
              <Typeset as="span" className="truncate">
                {item.model_name || "生成任务"}
              </Typeset>
              <ChevronDown />
            </Button>
          </CollapsibleTrigger>
          {date && Number.isFinite(date.getTime()) && (
            <time
              className="text-xs text-muted-foreground"
              dateTime={item.create_time}
              title={date.toLocaleString("zh-CN")}
            >
              {time.format(date)}
            </time>
          )}
        </header>
        <CollapsibleContent className="px-1 text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {item.canvas_prompt_preview || generationStatusLabel(item)}
        </CollapsibleContent>
      </Collapsible>
      {results.length ? (
        <div className="grid grid-cols-3 gap-1.5">
          {results.map((out, i) => (
            <Button
              key={out.asset_id + ":" + i}
              variant="ghost"
              disabled={!onLocate || !nodeID}
              onClick={() => nodeID && onLocate?.(nodeID)}
              aria-label={`定位${item.model_name ?? ""}结果 ${i + 1} 的节点`}
              className="relative aspect-square h-auto overflow-hidden p-0"
            >
              <ProjectMediaPreview
                projectID={projectID}
                id={out.asset_id!}
                kind={out.kind}
                compact
                interactive={false}
              />
            </Button>
          ))}
        </div>
      ) : activeTask(item.status) ? (
        <GenerationStatusBadge task={item} />
      ) : (
        <Typeset as="span" variant="caption" className="px-1">
          {generationStatusLabel(item)}
        </Typeset>
      )}
    </article>
  );
}
