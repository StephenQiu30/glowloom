"use client";
import { Typeset } from "@/components/ui/typeset";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useEffect, useState } from "react";
import { getCanvasInformation } from "@/api/canvases";
import { captureRequestContext } from "@/lib/request";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import { flowError } from "@/components/generation/contracts";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";

import type { CanvasNodeData } from "../types/canvas.ts";
import { canvasNodeStatistics, formatCanvasCharge } from "./node-statistics.ts";
function requiredInformation(
  value: API.CanvasInformation,
  canvasID: string,
  projectID: string,
) {
  if (
    value.id !== canvasID ||
    value.project_id !== projectID ||
    !value.created_at ||
    !value.updated_at ||
    !Number.isFinite(Date.parse(value.created_at)) ||
    !Number.isFinite(Date.parse(value.updated_at)) ||
    value.usage?.currency !== "CNY" ||
    !/^\d+$/.test(value.usage.settled_micros ?? "") ||
    !/^\d+$/.test(value.usage.task_count ?? "") ||
    !Array.isArray(value.usage.entries)
  )
    throw new Error("项目信息数据无效");
  for (const entry of value.usage.entries)
    if (
      !entry.id ||
      !entry.operation_id ||
      !/^\d+$/.test(entry.amount_micros ?? "") ||
      !entry.created_at ||
      !Number.isFinite(Date.parse(entry.created_at))
    )
      throw new Error("费用明细数据无效");
  return value as API.CanvasInformation & {
    created_at: string;
    updated_at: string;
    usage: API.CanvasUsage & {
      settled_micros: string;
      task_count: string;
      entries: API.CanvasCharge[];
    };
  };
}
type Information = ReturnType<typeof requiredInformation>;
const time = (value: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
export function CanvasInformationDialog({
  canvasID,
  projectID,
  nodes,
  onClose,
  initialTab = "basic",
  onCloseAutoFocus,
}: {
  canvasID: string;
  projectID: string;
  nodes: CanvasNodeData[];
  initialTab?: "basic" | "usage";
  onCloseAutoFocus?: (event: Event) => void;
  onClose: () => void;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const { context: dialogContext, current: dialogCurrent } =
    useRequestDialogContext(onClose);
  const [tab, setTab] = useState<string>(initialTab),
    [page, setPage] = useState(1),
    [retry, setRetry] = useState(0),
    [details, setDetails] = useState(initialTab === "usage");
  const requestKey = `${canvasID}:${projectID}:${page}:${pageSize}:${retry}`;
  const [completion, setCompletion] = useState<{
    key: string;
    data?: Information;
    error?: string;
  } | null>(null);
  const current = completion?.key === requestKey ? completion : null;
  const data = current?.data,
    error = current?.error,
    loading = !current;
  useEffect(() => {
    if (!dialogContext.isCurrent()) return;
    const controller = new AbortController();
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    getCanvasInformation(
      { id: canvasID, page, page_size: pageSize },
      { signal },
    )
      .then((value) => {
        if (!isCurrent()) return;
        setCompletion({
          key: requestKey,
          data: requiredInformation(value, canvasID, projectID),
        });
      })
      .catch((reason: unknown) => {
        if (isCurrent()) {
          setCompletion({ key: requestKey, error: flowError(reason) });
        }
      });
    return () => controller.abort();
  }, [canvasID, projectID, page, requestKey, pageSize, dialogContext]);
  if (!dialogCurrent) return null;
  const all = canvasNodeStatistics(nodes);
  const distribution = [
    ...all.slice(0, 6),
    { type: "other", label: "其他", count: all[6].count + all[7].count },
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-1.5rem)] min-h-[min(546px,calc(100dvh-1.5rem))] w-[calc(100dvw-1.5rem)] flex-col gap-4 overflow-y-auto rounded-2xl [--border:color-mix(in_srgb,var(--canvas-reference-foreground)_10%,transparent)] [--foreground:var(--canvas-reference-foreground)] [--muted-foreground:color-mix(in_srgb,var(--canvas-reference-foreground)_48%,transparent)] [--muted:var(--canvas-reference-text-start)] [--popover-foreground:var(--canvas-reference-foreground)] [--popover:var(--canvas-text-editor)] sm:max-w-[800px]"
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>项目信息</DialogTitle>
        </DialogHeader>
        <Tabs
          className="min-h-0 flex-1 gap-4"
          value={tab}
          onValueChange={(value) => {
            setTab(value);
            setDetails(false);
          }}
        >
          <TabsList aria-label="画布信息视图">
            <TabsTrigger value="basic">基础信息</TabsTrigger>
            <TabsTrigger value="usage">积分消耗</TabsTrigger>
          </TabsList>
          {loading && (
            <Typeset role="status" className="py-10 text-center">
              正在读取项目信息…
            </Typeset>
          )}
          {error && (
            <Alert role="alert">
              <AlertDescription>
                <Typeset>{error}</Typeset>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (dialogContext.isCurrent()) setRetry((v) => v + 1);
                  }}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {data && (
            <>
              <TabsContent value="basic">
                <dl className="grid grid-cols-1 gap-4 py-2 sm:grid-cols-3">
                  {[
                    ["所有者", data.owner_name || "所有者信息不可用"],
                    ["创建时间", time(data.created_at)],
                    ["最新修改", time(data.updated_at)],
                  ].map(([label, value]) => (
                    <div key={label} className="space-y-4">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <div className="pt-7">
                  <Typeset as="h3" variant="muted" className="mb-2">
                    节点分布
                  </Typeset>
                  <dl className="grid grid-cols-2 gap-1 sm:grid-cols-4">
                    <div className="rounded-lg bg-muted p-6">
                      <dt className="text-xs text-muted-foreground">
                        全部节点
                      </dt>
                      <dd className="mt-3 text-xl tabular-nums">
                        {nodes.length}
                      </dd>
                    </div>
                    {distribution.map((item) => (
                      <div
                        key={item.type}
                        className="rounded-lg bg-[var(--canvas-reference-text-start)] p-6"
                      >
                        <dt className="text-muted-foreground">{item.label}</dt>
                        <dd className="mt-3 text-xl tabular-nums">
                          {item.count}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </TabsContent>
              <TabsContent value="usage">
                <dl className="flex gap-12 py-5">
                  <div>
                    <dt className="text-muted-foreground">
                      实际费用（人民币）
                    </dt>
                    <dd className="mt-2 text-2xl tabular-nums">
                      {formatCanvasCharge(data.usage.settled_micros)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">任务数</dt>
                    <dd className="mt-2 text-2xl tabular-nums">
                      {data.usage.task_count}
                    </dd>
                  </div>
                </dl>
                <Typeset variant="caption">
                  当前按人民币结算，未配置积分兑换。仅统计本画布已确认的生成任务；AI
                  对话费用暂未归入。
                </Typeset>
                <section aria-label="积分消耗" className="mt-4 min-h-32">
                  {data.usage.entries.length === 0 ? (
                    <Typeset className="py-10 text-center text-muted-foreground">
                      暂无数据
                    </Typeset>
                  ) : details ? (
                    <>
                      <ul className="max-h-60 divide-y overflow-y-auto">
                        {data.usage.entries.map((entry) => (
                          <li
                            key={entry.id}
                            className="flex justify-between gap-4 py-3 text-sm"
                          >
                            <div>
                              <Typeset>{entry.model_key || "生成任务"}</Typeset>
                              <Typeset variant="caption">
                                {time(entry.created_at!)} · {entry.operation_id}
                              </Typeset>
                            </div>
                            <span className="shrink-0 tabular-nums">
                              {formatCanvasCharge(entry.amount_micros!)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <PageSizeSelect
                          label="费用明细每页数量"
                          value={pageSize}
                          onChange={(size) => {
                            if (!dialogContext.isCurrent()) return;
                            setPageSize(size);
                            setPage(1);
                          }}
                        />
                        <Button
                          variant="ghost"
                          disabled={page === 1}
                          onClick={() => {
                            if (dialogContext.isCurrent())
                              setPage((v) => v - 1);
                          }}
                        >
                          上一页
                        </Button>
                        <Typeset as="span" variant="body">
                          第 {page} 页
                        </Typeset>
                        <Button
                          variant="ghost"
                          disabled={!data.usage.next_page}
                          onClick={() => {
                            if (dialogContext.isCurrent())
                              setPage(data.usage.next_page!);
                          }}
                        >
                          下一页
                        </Button>
                      </div>
                    </>
                  ) : (
                    <Typeset className="py-8 text-center text-muted-foreground">
                      已有费用记录，可查看明细
                    </Typeset>
                  )}
                </section>
              </TabsContent>
            </>
          )}
        </Tabs>
        <div className="mt-auto flex justify-end pt-3">
          <Button
            variant="ghost"
            onClick={() => {
              setTab("usage");
              setDetails(true);
            }}
          >
            查看积分明细
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
