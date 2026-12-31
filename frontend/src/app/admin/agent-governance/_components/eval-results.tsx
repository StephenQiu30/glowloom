"use client";
import { Typeset } from "@/components/ui/typeset";
import { SimpleTable } from "@/components/layout/simple-table";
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
import { TableCell, TableRow } from "@/components/ui/table";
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
        <SimpleTable
          headers={["时间", "结果", "完成用例", "通过率", "平均分", ""]}
        >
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
        </SimpleTable>
      ) : (
        <Typeset variant="muted">暂无评测记录</Typeset>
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
            <Typeset variant="body">
              {status[data.run.status]} · {date(data.run.createdAt)}
            </Typeset>
            {gate.abortReason && (
              <Typeset variant="body" role="alert" className="text-destructive">
                {problems[gate.abortReason] ?? "评测中止，请核对用例和配置"}
              </Typeset>
            )}
            {gate.checks.length > 0 && (
              <SimpleTable headers={["指标", "实际值", "阈值", "结果"]}>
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
              </SimpleTable>
            )}
            {data.run.baselineRunId && (
              <Typeset variant="muted" className="break-all">
                基线 {data.run.baselineRunId}
              </Typeset>
            )}
            {gate.diff?.length ? (
              <SimpleTable headers={["用例", "变化", "原分", "本次", "差值"]}>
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
              </SimpleTable>
            ) : null}
            {data.results.length > 0 && (
              <SimpleTable
                headers={["用例 · 版本", "结果", "各项得分", "Token"]}
              >
                {data.results.map((item) => (
                  <TableRow key={item.caseId}>
                    <TableCell title={item.caseId}>
                      {item.caseId.slice(0, 8)} · {item.caseVersion}
                    </TableCell>
                    <TableCell>{item.passed ? "通过" : "未通过"}</TableCell>
                    <TableCell>
                      {Object.entries(item.scores).map(([name, score]) => (
                        <Typeset key={name}>
                          {name} {pct(score)}
                        </Typeset>
                      ))}
                    </TableCell>
                    <TableCell>{item.totalTokens}</TableCell>
                  </TableRow>
                ))}
              </SimpleTable>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
