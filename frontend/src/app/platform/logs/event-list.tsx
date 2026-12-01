import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { displayStage, sources, outcomes, formatTime } from "./labels";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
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
  const items = timeline ? events.toReversed() : events;
  return (
    <ol className="lc-events">
      {items.map((e) => (
        <li key={e.seq}>
          <Collapsible>
            <CollapsibleTrigger className="lc-event-trigger">
              <time>{formatTime(e.occurred_at)}</time>
              <span>
                <strong>
                  {displayStage(e.operation)}
                  {e.attempt_number != null &&
                    " · 第 " + e.attempt_number + " 次尝试"}
                </strong>
                <small>
                  {sources[e.service] ?? e.service}
                  {e.location && " · " + e.location}
                </small>
              </span>
              <Signal outcome={e.outcome} />
              {e.duration_ms != null && <span>{e.duration_ms} ms</span>}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <dl>
                {[
                  ["任务", e.task_id],
                  ["请求", e.request_id],
                  ["运行", e.run_id],
                  ["尝试", e.attempt_id],
                  ["追踪", e.trace_id],
                ]
                  .filter(([, v]) => !!v)
                  .map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => inspect(v!)}
                        >
                          {v}
                        </Button>
                      </dd>
                    </div>
                  ))}
                <div>
                  <dt>事件编号</dt>
                  <dd>{e.seq}</dd>
                </div>
                {e.instance_id && (
                  <div>
                    <dt>实例</dt>
                    <dd>{e.instance_id}</dd>
                  </div>
                )}
                {e.release_id && (
                  <div>
                    <dt>版本</dt>
                    <dd>{e.release_id}</dd>
                  </div>
                )}
                {e.status_code != null && (
                  <div>
                    <dt>HTTP 状态</dt>
                    <dd>{e.status_code}</dd>
                  </div>
                )}
              </dl>
            </CollapsibleContent>
          </Collapsible>
        </li>
      ))}
    </ol>
  );
}
