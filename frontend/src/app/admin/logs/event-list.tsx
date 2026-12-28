import { RecordDetails, RecordFields } from "@/components/insights/shared";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { useMemo, Fragment, useRef, useState } from "react";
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
  timeline,
  inspect,
}: {
  events: API.CenterEvent[];
  timeline: boolean;
  inspect: (id: string) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const focus = useRef<HTMLButtonElement>(null);
  const items = timeline ? events.toReversed() : events;
  const detail = events.find((event) => event.seq === selected);
  const actionColumn = useMemo<DataTableColumn<API.CenterEvent>>(
    () => ({
      id: "actions",
      header: "操作",
      meta: { align: "right" },
      cell: ({ row: { original: event } }) => (
        <IconAction
          icon={Eye}
          label={`查看日志事件 ${event.seq}`}
          onClick={(e) => {
            focus.current = e.currentTarget;
            setSelected(event.seq);
          }}
        />
      ),
    }),
    [],
  );
  return (
    <div className="min-w-0">
      <DataTable
        wrapCells
        label={timeline ? "关联事件" : "日志事件"}
        data={items}
        getRowId={(event) => String(event.seq)}
        columns={[
          {
            id: "time",
            header: "时间",
            cell: ({ row: { original: event } }) => (
              <time dateTime={event.occurred_at} className="tabular-nums">
                {formatTime(event.occurred_at)}
              </time>
            ),
          },
          {
            id: "source",
            header: "来源 / 操作",
            cell: ({ row: { original: event } }) => (
              <>
                <div>
                  {displayStage(event.operation)}
                  {event.attempt_number != null &&
                    " · 第 " + event.attempt_number + " 次尝试"}
                </div>
                <small>
                  {sources[event.service] ?? event.service}
                  {event.location && " · " + event.location}
                </small>
              </>
            ),
          },
          {
            id: "outcome",
            header: "结果",
            cell: ({ row: { original: event } }) => (
              <Signal outcome={event.outcome} />
            ),
          },
          {
            id: "duration",
            header: "耗时",
            meta: {
              hideOnMobile: true,
              align: "right",
            },
            cell: ({ row: { original: event } }) =>
              event.duration_ms != null ? event.duration_ms + " ms" : "—",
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
            <SheetTitle>日志事件详情</SheetTitle>
            <SheetDescription>
              {detail &&
                `${displayStage(detail.operation)} · ${outcomes[detail.outcome] ?? detail.outcome}`}
            </SheetDescription>
          </SheetHeader>
          {detail && (
            <RecordDetails>
              <RecordFields>
                <dt>时间（上海）</dt>
                <dd>{formatTime(detail.occurred_at)}</dd>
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
