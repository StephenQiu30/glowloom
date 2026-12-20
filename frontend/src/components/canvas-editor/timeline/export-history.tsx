"use client";

import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { listMediaExports } from "@/api/mediaExports";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { requireTimelineExport } from "./export-contract";

const kinds = {
  video: "视频",
  audio: "音频",
  fcpxml: "Final Cut Pro",
  xmeml: "XML 工程",
  jianying: "剪映草稿",
  media_bundle: "素材包",
} satisfies Record<NonNullable<API.ExportJobResponse["output_kind"]>, string>;

const statuses = {
  queued: "排队中",
  running: "导出中",
  cancel_requested: "取消中",
  cancelled: "已取消",
  failed: "失败",
  review_required: "待审核",
  succeeded: "完成",
} satisfies Record<API.MediatoolStatus, string>;

type Props = {
  projectID: string;
  canvasID: string;
  nodeID: string;
  disabled: boolean;
  onSelect: (item: API.ExportJobResponse) => void;
};

// Assemble only server-authorized pages for the exact saved timeline. No export
// inputs, media URLs or command receipts are persisted in the browser.
function ExportList({
  projectID,
  canvasID,
  nodeID,
  onSelect,
}: Omit<Props, "disabled">) {
  const [items, setItems] = useState<API.ExportJobResponse[]>([]);
  const [next, setNext] = useState<string | null>();
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void listMediaExports(
      {
        pid: projectID,
        canvas_id: canvasID,
        node_id: nodeID,
        limit: 20,
        ...request,
      },
      { signal: controller.signal },
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        const checked = (page.items ?? []).map((item) =>
          requireTimelineExport(item, projectID, canvasID, nodeID),
        );
        setItems((old) =>
          request.cursor
            ? [
                ...old,
                ...checked.filter((item) => !old.some((x) => x.id === item.id)),
              ]
            : checked,
        );
        setNext(
          page.next_cursor && page.next_cursor !== request.cursor
            ? page.next_cursor
            : null,
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [projectID, canvasID, nodeID, request]);
  return (
    <div className="grid max-h-[min(22rem,50dvh)] gap-1 overflow-y-auto">
      {items.map((item) => (
        <Button
          key={item.id}
          variant="ghost"
          size="sm"
          className="h-auto w-full min-w-0 justify-between gap-3 py-2 text-left"
          onClick={() => onSelect(item)}
        >
          <span className="min-w-0 truncate">
            {kinds[item.output_kind!]}
            {item.settings?.file_name && " · " + item.settings.file_name}
            {item.created_at && (
              <span className="block text-xs font-normal text-muted-foreground">
                {new Date(item.created_at).toLocaleString("zh-CN")}
              </span>
            )}
          </span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {statuses[item.status!]}
          </span>
        </Button>
      ))}
      {error ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setError(false);
            setRequest({ ...request });
          }}
        >
          读取失败，重试
        </Button>
      ) : next === undefined ? (
        <span role="status" className="p-2 text-xs text-muted-foreground">
          正在读取…
        </span>
      ) : next ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setNext(undefined);
            setRequest({ cursor: next });
          }}
        >
          加载更多
        </Button>
      ) : !items.length ? (
        <span className="p-2 text-xs text-muted-foreground">暂无导出记录</span>
      ) : null}
    </div>
  );
}

export function ExportHistory({ disabled, onSelect, ...scope }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="导出记录"
          disabled={disabled}
        >
          <History />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        data-canvas-shortcuts-ignore
        className="w-80 max-w-[calc(100vw-2rem)] p-2"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <PopoverHeader className="px-2 py-1">
          <PopoverTitle>导出记录</PopoverTitle>
        </PopoverHeader>
        {open && (
          <ExportList
            {...scope}
            onSelect={(item) => {
              setOpen(false);
              onSelect(item);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
