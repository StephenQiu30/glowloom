import { Typeset } from "@/components/ui/typeset";
import { RecordDetails, RecordFields } from "@/components/insights/shared";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { useMemo, type ReactNode, Fragment, useRef, useState } from "react";
import { Eye } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { displayStage, sources, outcomes, formatTime } from "./labels";

function Signal({ outcome }: { outcome: string }) {
  return (
    <Badge
      variant={
        ["error", "timeout"].includes(outcome) ? "destructive" : "secondary"
      }
    >
      {outcomes[outcome] ?? outcome}
    </Badge>
  );
}

export function EventList({
  events,
  emptyTitle,
  filters,
  compact,
  view,
  inspect,
}: {
  events: API.CenterEvent[];
  emptyTitle?: string;
  filters?: { source: ReactNode; result: ReactNode; duration: ReactNode };
  compact?: boolean;
  view: "events" | "timeline" | "requests";
  inspect?: (id: string) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const focus = useRef<HTMLButtonElement>(null);
  const requests = view === "requests";
  const items = view === "timeline" ? events.toReversed() : events;
  const recordLabel = requests ? "请求" : "日志事件";
  const detail = events.find((event) => event.seq === selected);
  const actionColumn = useMemo<DataTableColumn<API.CenterEvent>>(
    () => ({
      id: "actions",
      header: "操作",
      meta: { align: "right" },
      cell: ({ row: { original: event } }) => (
        <IconAction
          icon={Eye}
          label={`查看${recordLabel} ${event.seq}`}
          onClick={(e) => {
            focus.current = e.currentTarget;
            setSelected(event.seq);
          }}
        />
      ),
    }),
    [recordLabel],
  );
  return (
    <div className="min-w-0">
      <DataTable
        wrapCells
        label={
          requests ? "请求流水" : view === "timeline" ? "关联事件" : "日志事件"
        }
        emptyTitle={emptyTitle}
        columnVisibility={{
          time: !compact,
          duration: !compact,
          request: requests && !compact,
        }}
        data={items}
        getRowId={(event) => String(event.seq)}
        columns={[
          {
            id: "time",
            header: "时间",
            cell: ({ row: { original: event } }) => (
              <time
                dateTime={event.occurred_at}
                className="wrap-normal tabular-nums"
              >
                {formatTime(event.occurred_at)}
              </time>
            ),
          },
          {
            id: "source",
            header: requests ? "路由 / 操作" : "来源 / 操作",
            meta: { headerControl: filters?.source },
            cell: ({ row: { original: event } }) => (
              <>
                <div>
                  {requests && event.location
                    ? event.location
                    : displayStage(event.operation)}
                  {event.attempt_number != null &&
                    " · 第 " + event.attempt_number + " 次尝试"}
                </div>
                <Typeset as="div" variant="caption">
                  {sources[event.service] ?? event.service}
                  {!requests && event.location && " · " + event.location}
                </Typeset>
                {compact && (
                  <time
                    dateTime={event.occurred_at}
                    className="text-xs text-muted-foreground tabular-nums"
                  >
                    {formatTime(event.occurred_at)}
                  </time>
                )}
              </>
            ),
          },
          {
            id: "outcome",
            header: "结果",
            meta: { headerControl: filters?.result },
            cell: ({ row: { original: event } }) => (
              <>
                <Signal outcome={event.outcome} />
                {requests && event.status_code != null && (
                  <Typeset as="span" className="ml-1 text-xs tabular-nums">
                    {event.status_code}
                  </Typeset>
                )}
                {compact && event.duration_ms != null && (
                  <Typeset
                    as="div"
                    variant="caption"
                    className="whitespace-nowrap tabular-nums"
                  >
                    {event.duration_ms} ms
                  </Typeset>
                )}
              </>
            ),
          },
          {
            id: "duration",
            header: "耗时",
            meta: {
              headerControl: filters?.duration,
              align: "right",
            },
            cell: ({ row: { original: event } }) =>
              event.duration_ms != null ? event.duration_ms + " ms" : "—",
          },
          {
            id: "request",
            header: "请求 ID",
            meta: { cellClassName: "font-mono text-xs" },
            cell: ({ row: { original: event } }) => event.request_id || "—",
          },
          actionColumn,
        ]}
      />
      <Sheet
        open={Boolean(detail)}
        onOpenChange={(open) => !open && setSelected(null)}
      >
        <SheetContent
          className="overflow-y-auto"
          onCloseAutoFocus={(event) => {
            if (focus.current?.isConnected) {
              event.preventDefault();
              focus.current.focus();
            }
          }}
        >
          <SheetHeader>
            <SheetTitle>{recordLabel}详情</SheetTitle>
            <SheetDescription>
              {detail &&
                `${displayStage(detail.operation)} · ${outcomes[detail.outcome] ?? detail.outcome}`}
            </SheetDescription>
          </SheetHeader>
          {detail && (
            <RecordDetails>
              <RecordFields>
                <dt>时间（北京）</dt>
                <dd>{formatTime(detail.occurred_at)}</dd>
                {detail.location && (
                  <>
                    <dt>路由 / 位置</dt>
                    <dd className="wrap-anywhere">{detail.location}</dd>
                  </>
                )}
                {[
                  ["任务", detail.task_id],
                  ["请求", detail.request_id],
                  ["运行", detail.run_id],
                  ["尝试", detail.attempt_id],
                  ["追踪", detail.trace_id],
                ].map(([label, value]) =>
                  value ? (
                    <Fragment key={label}>
                      <dt>{label}</dt>
                      <dd>
                        {inspect ? (
                          <Button
                            variant="link"
                            size="sm"
                            className="h-auto px-0 text-left wrap-anywhere whitespace-normal"
                            onClick={() => {
                              setSelected(null);
                              inspect(value);
                            }}
                          >
                            {value}
                          </Button>
                        ) : (
                          <Typeset
                            as="span"
                            className="wrap-anywhere select-all"
                          >
                            {value}
                          </Typeset>
                        )}
                      </dd>
                    </Fragment>
                  ) : null,
                )}
                <dt>事件编号</dt>
                <dd>{detail.seq}</dd>
                {detail.instance_id && (
                  <>
                    <dt>实例</dt>
                    <dd>{detail.instance_id}</dd>
                  </>
                )}
                {detail.release_id && (
                  <>
                    <dt>版本</dt>
                    <dd>{detail.release_id}</dd>
                  </>
                )}
                {detail.status_code != null && (
                  <>
                    <dt>HTTP 状态</dt>
                    <dd>{detail.status_code}</dd>
                  </>
                )}
                {detail.duration_ms != null && (
                  <>
                    <dt>耗时</dt>
                    <dd>{detail.duration_ms} ms</dd>
                  </>
                )}
              </RecordFields>
            </RecordDetails>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
