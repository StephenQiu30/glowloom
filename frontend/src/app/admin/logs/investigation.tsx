import { useState } from "react";
import { changeLogInvestigation, readLogCenter } from "@/api/logCenter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import dynamic from "next/dynamic";
import { ReadState, Loading } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { toast } from "@/components/feedback/notification";
import { displayStage, outcomes, states, sources, formatTime } from "./labels";
const ReportBars = dynamic(() =>
  import("@/components/insights/report-charts").then((m) => m.ReportBars),
);
const durationSeries = {
  current: { label: "耗时（毫秒）", color: "var(--chart-2)" },
};

const issueTabs = [
  { id: "unclaimed", label: "待认领", states: ["new", "reopened"] },
  { id: "active", label: "处理中", states: ["investigating", "verifying"] },
  { id: "resolved", label: "已恢复", states: ["resolved"] },
];

type InvestigationActions = {
  inspect: (id: string) => void;
  open: (group: string) => void;
  refresh: () => void;
};

export function IssueInvestigations({
  issues,
  emptyText,
  ...actions
}: InvestigationActions & {
  issues: API.CenterIssue[];
  emptyText: string;
}) {
  const [selected, setSelected] = useState<string>();
  const tabs = issueTabs.map((tab) => ({
    ...tab,
    issues: issues.filter((issue) => tab.states.includes(issue.state)),
  }));
  const active =
    selected ?? tabs.find((tab) => tab.issues.length)?.id ?? issueTabs[0].id;
  return (
    <Tabs value={active} onValueChange={setSelected} className="min-w-0">
      <TabsList variant="line" aria-label="问题调查状态" className="max-w-full">
        {tabs.map(({ id, label }) => (
          <TabsTrigger key={id} value={id}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map(({ id, label, issues: visible }) => (
        <TabsContent key={id} value={id} className="min-w-0">
          {visible.length ? (
            <div className="insights-table">
              <Table aria-label={label + "问题"}>
                <TableHeader>
                  <TableRow>
                    <TableHead>问题 / 来源</TableHead>
                    <TableHead className="insights-secondary-col">
                      发生时段
                    </TableHead>
                    <TableHead>调查状态</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((issue) => (
                    <InvestigationRow
                      key={issue.fingerprint}
                      issue={issue}
                      {...actions}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <ContentState
              title={issues.length ? "此状态暂无问题" : emptyText}
            />
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}

const nextState: Record<string, [string, string]> = {
  new: ["investigating", "认领调查"],
  reopened: ["investigating", "重新认领"],
  investigating: ["verifying", "提交恢复验证"],
  verifying: ["resolved", "验证恢复"],
};

function InvestigationRow({
  issue,
  inspect,
  open,
  refresh,
}: InvestigationActions & { issue: API.CenterIssue }) {
  const [busy, setBusy] = useState(false);
  const next = nextState[issue.state];
  const { sample, comparison } = issue;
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
    <TableRow>
      <TableCell>
        <div className="grid gap-1">
          <Button
            variant="link"
            size="sm"
            className="h-auto justify-self-start px-0 text-left whitespace-normal"
            onClick={() => open(issue.fingerprint)}
          >
            {displayStage(issue.operation)} · {outcomes[issue.outcome]}
          </Button>
          <span className="text-xs text-muted-foreground">
            {sources[issue.service] ?? issue.service} · {issue.events} 条异常 ·{" "}
            {issue.tasks} 个任务 · {issue.attempts} 次尝试
          </span>
          {(sample || comparison) && (
            <div className="flex flex-wrap gap-1">
              {sample && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => inspect(sample)}
                >
                  异常样本
                </Button>
              )}
              {comparison && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => inspect(comparison)}
                >
                  同操作成功样本
                </Button>
              )}
            </div>
          )}
        </div>
      </TableCell>
      <TableCell className="insights-secondary-col">
        <div className="grid gap-1 text-xs text-muted-foreground tabular-nums">
          <time dateTime={issue.first_at}>{formatTime(issue.first_at)}</time>
          <time dateTime={issue.last_at}>{formatTime(issue.last_at)}</time>
        </div>
      </TableCell>
      <TableCell>
        <Badge variant="outline">{states[issue.state]}</Badge>
        {issue.owner_id && (
          <small className="mt-1 block">负责人 {issue.owner_id}</small>
        )}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex flex-wrap justify-end gap-1">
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
          {next && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => change(next[0])}
            >
              {next[1]}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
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
  const samples = [
    { id: "sample", label: slow ? "慢样本" : "异常样本" },
    { id: "comparison", label: slow ? "阈值内成功样本" : "同操作成功样本" },
  ];
  return (
    <Tabs defaultValue="sample" className="min-w-0">
      <TabsList variant="line" aria-label="样本对照">
        {samples.map(({ id, label }) => (
          <TabsTrigger key={id} value={id}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {read.data.map((page, index) => {
        const { id, label } = samples[index];
        const events = page.events.toReversed();
        const timed = events.filter((event) => event.duration_ms != null);
        return (
          <TabsContent key={id} value={id} className="grid min-w-0 gap-3">
            {timed.length > 0 && (
              <ReportBars
                config={durationSeries}
                horizontal
                rows={timed.map((event) => ({
                  key: String(event.seq),
                  label: displayStage(event.operation),
                  current: event.duration_ms,
                }))}
              />
            )}
            {events.length ? (
              <div className="insights-table">
                <Table aria-label={label + "事件"}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>操作</TableHead>
                      <TableHead>结果</TableHead>
                      <TableHead className="text-right">耗时</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {events.map((event) => (
                      <TableRow key={event.seq}>
                        <TableCell>{displayStage(event.operation)}</TableCell>
                        <TableCell>
                          {outcomes[event.outcome] ?? event.outcome}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {event.duration_ms != null
                            ? event.duration_ms + " ms"
                            : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <ContentState title="暂无可见样本事件" />
            )}
          </TabsContent>
        );
      })}
    </Tabs>
  );
}
