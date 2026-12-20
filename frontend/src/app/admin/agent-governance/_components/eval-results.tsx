"use client";
import useSWR from "swr";
import { getEvalRun } from "@/api/agentGovernance";
import { Panel } from "@/components/insights/shared";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { date, pct, QueryState } from "./common";

const status = {
  passed: "通过",
  failed: "未通过",
  error: "中止",
  queued: "排队中",
  running: "评测中",
};
const diff = {
  improved: "提升",
  regressed: "下降",
  unchanged: "持平",
  changed: "用例已换版",
  new: "新增",
  removed: "移除",
};
const problems: Record<string, string> = {
  unknown_grader: "评分器不可用",
  invalid_baseline: "基线不可用",
  invalid_graders: "评分器配置无效",
  missing_metric: "缺少阈值对应的指标",
  judge_unavailable: "评判服务不可用",
  budget_exceeded: "超出评判预算",
  empty_dataset: "没有可评测用例",
  result_persistence_failed: "未能保存完整结果",
};
export function Results({
  runs,
  open,
}: {
  runs: API.EvalRunView[];
  open: (id: string) => void;
}) {
  return (
    <Panel title="评测趋势" description="按时间倒序显示当前套件的近期记录。">
      {runs.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              {["时间", "结果", "完成用例", "通过率", "平均分", ""].map((n) => (
                <TableHead key={n}>{n}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((r) => (
              <TableRow key={r.id}>
                <TableCell>{date(r.createdAt)}</TableCell>
                <TableCell>{status[r.status]}</TableCell>
                <TableCell>
                  {String(r.summaryMetrics.evaluated_cases ?? "—")} /{" "}
                  {String(r.summaryMetrics.total_cases ?? "—")}
                </TableCell>
                <TableCell>{pct(r.summaryMetrics.pass_rate)}</TableCell>
                <TableCell>{pct(r.summaryMetrics.avg_score)}</TableCell>
                <TableCell>
                  <Button size="sm" variant="ghost" onClick={() => open(r.id)}>
                    查看详情
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-sm text-muted-foreground">暂无评测记录</p>
      )}
    </Panel>
  );
}

export function EvalDetails({ id, close }: { id: string; close: () => void }) {
  const { data, error, mutate } = useSWR(
    ["run", id],
    () => getEvalRun({ id }),
    {
      refreshInterval: (result) =>
        result && ["queued", "running"].includes(result.run.status) ? 2500 : 0,
    },
  );
  const gate = data?.run.gateResult;
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
    >
      <SheetContent className="w-full overflow-auto sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>评测详情</SheetTitle>
          <SheetDescription>{id}</SheetDescription>
        </SheetHeader>
        {error || !data || !gate ? (
          <QueryState error={error} retry={mutate} />
        ) : (
          <div className="grid min-w-0 gap-4 px-4 pb-4">
            <p className="text-sm">
              {status[data.run.status]} · {date(data.run.createdAt)}
            </p>
            {gate.abortReason && (
              <p role="alert" className="text-sm text-destructive">
                {problems[gate.abortReason] ?? "评测中止，请核对用例和配置"}
              </p>
            )}
            {gate.checks.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>指标</TableHead>
                    <TableHead>实际值</TableHead>
                    <TableHead>阈值</TableHead>
                    <TableHead>结果</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {gate.checks.map((c) => (
                    <TableRow key={c.metric}>
                      <TableCell>{c.metric}</TableCell>
                      <TableCell>{c.actual}</TableCell>
                      <TableCell>
                        {c.operator} {c.threshold}
                      </TableCell>
                      <TableCell>{c.passed ? "通过" : "未通过"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {data.run.baselineRunId && (
              <p className="text-sm break-all text-muted-foreground">
                基线 {data.run.baselineRunId}
              </p>
            )}
            {gate.diff?.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用例</TableHead>
                    <TableHead>变化</TableHead>
                    <TableHead>原分</TableHead>
                    <TableHead>本次</TableHead>
                    <TableHead>差值</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {gate.diff.map((item) => (
                    <TableRow key={item.caseId}>
                      <TableCell title={item.caseId}>
                        {item.caseId.slice(0, 8)}
                      </TableCell>
                      <TableCell>{diff[item.status]}</TableCell>
                      <TableCell>{pct(item.baselineScore)}</TableCell>
                      <TableCell>{pct(item.candidateScore)}</TableCell>
                      <TableCell>{pct(item.delta)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
            {data.results.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用例 · 版本</TableHead>
                    <TableHead>结果</TableHead>
                    <TableHead>各项得分</TableHead>
                    <TableHead>Token</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.results.map((item) => (
                    <TableRow key={item.caseId}>
                      <TableCell title={item.caseId}>
                        {item.caseId.slice(0, 8)} · {item.caseVersion}
                      </TableCell>
                      <TableCell>{item.passed ? "通过" : "未通过"}</TableCell>
                      <TableCell>
                        {Object.entries(item.scores).map(([name, score]) => (
                          <p key={name}>
                            {name} {pct(score)}
                          </p>
                        ))}
                      </TableCell>
                      <TableCell>{item.totalTokens}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
