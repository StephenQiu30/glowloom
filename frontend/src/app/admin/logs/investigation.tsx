import { useState } from "react";
import { changeLogInvestigation, readLogCenter } from "@/api/logCenter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import dynamic from "next/dynamic";
import { Panel, ReadState, Loading } from "@/components/insights/shared";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { toast } from "@/components/feedback/notification";
import { displayStage, outcomes, states, sources, formatTime } from "./labels";
const ReportBars = dynamic(() =>
  import("@/components/insights/report-charts").then((m) => m.ReportBars),
);
const durationSeries = {
  current: { label: "耗时（毫秒）", color: "var(--chart-2)" },
};

export function Investigation({
  issue,
  inspect,
  open,
  refresh,
}: {
  issue: API.CenterIssue;
  inspect: (id: string) => void;
  open: () => void;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const next: Record<string, [string, string]> = {
    new: ["investigating", "认领调查"],
    reopened: ["investigating", "重新认领"],
    investigating: ["verifying", "提交恢复验证"],
    verifying: ["resolved", "验证恢复"],
  };
  async function change(state: string) {
    setBusy(true);
    try {
      await changeLogInvestigation({
        group: issue.fingerprint,
        state,
        revision: issue.revision,
      });
      toast.success("处置已记录");
    } catch (e) {
      toast.error(
        (e as { status?: number }).status === 409
          ? "处置版本已变化，或恢复观察窗与流量尚未达标"
          : "处置失败，请重新检查权限",
      );
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return (
    <article className="lc-issue">
      <div>
        <Button variant="link" size="sm" className="lc-title" onClick={open}>
          {displayStage(issue.operation)} · {outcomes[issue.outcome]}
        </Button>
        <p>
          {sources[issue.service]} · {issue.tasks} 个已关联任务 ·{" "}
          {issue.attempts} 次已关联尝试 · {issue.events} 条异常
        </p>
        <small>
          {formatTime(issue.first_at)} 至 {formatTime(issue.last_at)}
        </small>
      </div>
      <div className="lc-actions">
        <Badge variant="outline">{states[issue.state]}</Badge>
        {issue.state === "verifying" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => change("investigating")}
          >
            继续调查
          </Button>
        )}
        {next[issue.state] && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => change(next[issue.state][0])}
          >
            {next[issue.state][1]}
          </Button>
        )}
      </div>
      <div className="lc-actions">
        {issue.sample && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => inspect(issue.sample!)}
          >
            异常样本
          </Button>
        )}
        {issue.comparison ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => inspect(issue.comparison!)}
          >
            同操作成功样本
          </Button>
        ) : (
          <small>时段内无可比成功样本</small>
        )}
        {issue.owner_id && <small>负责人 {issue.owner_id}</small>}
      </div>
    </article>
  );
}
export function SampleComparison({
  query,
  issue,
  slow = false,
  onForbidden,
}: {
  query: Record<string, string>;
  slow?: boolean;
  issue: Pick<API.CenterIssue, "sample" | "comparison">;
  onForbidden: () => void;
}) {
  const ids = [issue.sample!, issue.comparison!];
  const read = useInsightRead(
    JSON.stringify([query, ...ids]),
    (signal) =>
      Promise.all(
        ids.map((lookup) => readLogCenter({ ...query, lookup }, { signal })),
      ),
    0,
    onForbidden,
  );
  if (read.error) return <ReadState error={read.error} retry={read.refresh} />;
  if (!read.data) return <Loading />;
  return (
    <div className="lc-compare">
      {read.data.map((page, index) => (
        <Panel
          key={index}
          title={
            index === 0
              ? slow
                ? "慢样本"
                : "异常样本"
              : slow
                ? "阈值内成功样本"
                : "同操作成功样本"
          }
          description={ids[index]}
        >
          {page.events.some((e) => e.duration_ms != null) && (
            <ReportBars
              config={durationSeries}
              horizontal
              rows={page.events
                .toReversed()
                .filter((e) => e.duration_ms != null)
                .map((e) => ({
                  key: String(e.seq),
                  label: displayStage(e.operation),
                  current: e.duration_ms,
                }))}
            />
          )}
          <ol>
            {page.events.toReversed().map((e) => (
              <li key={e.seq}>
                {displayStage(e.operation)} · {outcomes[e.outcome]}
                {e.duration_ms != null && " · " + e.duration_ms + " ms"}
              </li>
            ))}
          </ol>
        </Panel>
      ))}
    </div>
  );
}
