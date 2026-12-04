import { Fragment, useRef, useState } from "react";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  return (
    <div className="insights-table">
      <Table aria-label={timeline ? "关联事件" : "日志事件"}>
        <TableHeader>
          <TableRow>
            <TableHead>时间</TableHead>
            <TableHead>来源 / 操作</TableHead>
            <TableHead>结果</TableHead>
            <TableHead className="insights-secondary-col text-right">
              耗时
            </TableHead>
            <TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((event) => (
            <TableRow key={event.seq}>
              <TableCell>
                <time dateTime={event.occurred_at} className="tabular-nums">
                  {formatTime(event.occurred_at)}
                </time>
              </TableCell>
              <TableCell>
                <div>
                  {displayStage(event.operation)}
                  {event.attempt_number != null &&
                    " · 第 " + event.attempt_number + " 次尝试"}
                </div>
                <small>
                  {sources[event.service] ?? event.service}
                  {event.location && " · " + event.location}
                </small>
              </TableCell>
              <TableCell>
                <Signal outcome={event.outcome} />
              </TableCell>
              <TableCell className="insights-secondary-col text-right tabular-nums">
                {event.duration_ms != null ? event.duration_ms + " ms" : "—"}
              </TableCell>
              <TableCell className="text-right">
                <IconAction
                  icon={Eye}
                  label={`查看日志事件 ${event.seq}`}
                  onClick={(e) => {
                    focus.current = e.currentTarget;
                    setSelected(event.seq);
                  }}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Sheet
        open={Boolean(detail)}
        onOpenChange={(open) => !open && setSelected(null)}
      >
        <SheetContent
          className="insights-detail"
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
            <div className="insights-detail-content">
              <dl>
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
              </dl>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
