"use client";
import { useState } from "react";
import useSWR from "swr";
import {
  getEffectiveHitlPolicy,
  getHitlMetrics,
  listHitlInterrupts,
  reviewAgentRun,
  upsertHitlPolicy,
} from "@/api/agentGovernance";
import { AdminHeading } from "@/components/governance/admin-layout";
import { Metric, Panel } from "@/components/insights/shared";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { date, pct, QueryState, SaveForm, TextField, value } from "./common";

const states = {
  pending: "待回复",
  resolved: "已回复",
  expired: "已过期",
  cancelled: "已取消",
};
const actions: Record<string, string> = {
  approve: "批准",
  reject: "拒绝",
  pause: "暂停",
  resume: "继续",
  stop: "停止",
  edit: "调整计划",
  cancel: "取消",
  reject_with_feedback: "退回修改",
  provide_input: "补充信息",
};
const delivery = {
  pending: "投递中",
  applied: "已处理",
  superseded: "已被新决定替代",
};
const receipt = {
  in_flight: "受理中",
  completed: "确认完成",
  failed: "确认失败",
  unknown: "待核对",
};
const modes = { strict: "严格", balanced: "平衡", autonomous: "自主" };
type Mode = keyof typeof modes;
const money = (part: number) =>
  (part / 1_000_000).toLocaleString("zh-CN", {
    style: "currency",
    currency: "CNY",
    maximumFractionDigits: 6,
  });

function Review({ projectId, runId }: { projectId: string; runId: string }) {
  const { data, error, mutate } = useSWR(["review", projectId, runId], () =>
    reviewAgentRun({ projectId, runId }),
  );
  if (error || !data || data.runId !== runId)
    return <QueryState error={error || (data && new Error())} retry={mutate} />;
  return (
    <div className="grid gap-2 text-sm">
      <p>
        {data.cost
          ? `本轮冻结 ${money(data.cost.pendingMicros)} · 已结算 ${money(data.cost.settledMicros)}`
          : "暂无可核对的账务记录"}
      </p>
      {data.decisions.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>修订</TableHead>
              <TableHead>用户决定</TableHead>
              <TableHead>投递</TableHead>
              <TableHead>执行修订</TableHead>
              <TableHead>业务确认</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.decisions.map((d) => (
              <TableRow key={d.id}>
                <TableCell>{d.revision}</TableCell>
                <TableCell>{actions[d.action]}</TableCell>
                <TableCell>{delivery[d.delivery]}</TableCell>
                <TableCell>{d.executionRevision ?? "—"}</TableCell>
                <TableCell>
                  {d.confirmation ? receipt[d.confirmation] : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p>本轮暂无业务决定</p>
      )}
    </div>
  );
}

function names(form: FormData, name: string) {
  return value(form, name)
    .split(/[,，\s]+/)
    .filter(Boolean);
}

function Policy({ projectId }: { projectId: string }) {
  const { data, error, mutate } = useSWR(["policy", projectId], () =>
    getEffectiveHitlPolicy(projectId ? { projectId } : {}),
  );
  if (error || !data) return <QueryState error={error} retry={mutate} />;
  const inherited = !!projectId && data.scopeType === "global";
  return (
    <Panel
      title={projectId ? "项目策略" : "全局默认策略"}
      description={`${inherited ? "当前沿用全局策略。" : ""}收费和不可逆操作始终需要确认。`}
    >
      <SaveForm
        key={data.id + data.updatedAt}
        done={() => void mutate()}
        submitLabel="保存策略"
        save={(form) =>
          upsertHitlPolicy({
            scopeType: projectId ? "project" : "global",
            scopeId: projectId || "default",
            mode: value(form, "mode") as Mode,
            requirePlanReviewMinSteps: Number(value(form, "min")),
            interruptTimeoutSec: Number(value(form, "timeout")),
            autoApproveToolNames: names(form, "auto"),
            forceInterruptToolNames: names(form, "force"),
            expectedUpdatedAt:
              inherited || Date.parse(data.updatedAt) === 0
                ? null
                : data.updatedAt,
          })
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="hitl-mode">模式</FieldLabel>
            <NativeSelect id="hitl-mode" name="mode" defaultValue={data.mode}>
              {Object.entries(modes).map(([key, name]) => (
                <NativeSelectOption key={key} value={key}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <TextField
            label="计划审核最少步数"
            name="min"
            required
            type="number"
            min="1"
            max="20"
            defaultValue={data.requirePlanReviewMinSteps}
          />
          <TextField
            label="等待时限（秒）"
            name="timeout"
            required
            type="number"
            min="60"
            max="86400"
            defaultValue={data.interruptTimeoutSec}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="自动通过工具"
            name="auto"
            defaultValue={data.autoApproveToolNames.join(", ")}
            placeholder="多个工具用逗号分隔"
          />
          <TextField
            label="必须确认工具"
            name="force"
            defaultValue={data.forceInterruptToolNames.join(", ")}
            placeholder="多个工具用逗号分隔"
          />
        </div>
      </SaveForm>
    </Panel>
  );
}

function Records({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState("");
  const options = projectId ? { projectId } : {};
  const { data, error, mutate } = useSWR(
    ["interventions", projectId, status],
    async () => {
      const [metrics, interrupts] = await Promise.all([
        getHitlMetrics(options),
        listHitlInterrupts({
          ...options,
          ...(status ? { status } : {}),
          limit: 100,
        }),
      ]);
      return { metrics, items: interrupts.items };
    },
    { refreshInterval: 15000 },
  );
  const m = data?.metrics;
  return (
    <>
      {m && !error && (
        <div className="insights-metrics">
          <Metric
            label="待回复"
            value={String(m.pending)}
            hint={`最近 ${m.total} 条记录`}
          />
          <Metric label="采纳率" value={pct(m.approvalRate)} />
          <Metric label="调整率" value={pct(m.editRate)} />
          <Metric label="退回率" value={pct(m.feedbackRate)} />
        </div>
      )}
      <Panel
        title="人工介入记录"
        actions={
          <NativeSelect
            aria-label="处理状态"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <NativeSelectOption value="">全部状态</NativeSelectOption>
            {Object.entries(states).map(([key, label]) => (
              <NativeSelectOption value={key} key={key}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        }
      >
        {error || !data ? (
          <QueryState error={error} retry={mutate} />
        ) : data.items.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                {["时间", "请求", "状态", "回复", "运行 ID"].map((n) => (
                  <TableHead key={n}>{n}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{date(row.createdAt)}</TableCell>
                  <TableCell>{row.title}</TableCell>
                  <TableCell>{states[row.status]}</TableCell>
                  <TableCell>
                    {actions[row.resolutionAction ?? ""] ?? "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs select-all">
                    {row.runId}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">暂无介入记录</p>
        )}
      </Panel>
    </>
  );
}

export function HitlPanel() {
  const [scope, setScope] = useState<{ projectId: string; runId: string }>({
    projectId: "",
    runId: "",
  });
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <AdminHeading
        title="HITL 与策略"
        hideTitle
        description="留空查看全局记录。填写项目和运行 ID 可核对本人有权访问的业务决定与费用。"
      />
      <form
        className="grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const projectId = value(form, "project").toLowerCase(),
            runId = value(form, "run").toLowerCase();
          if (
            (projectId && !isProjectID(projectId)) ||
            (runId && (!projectId || !isProjectID(runId)))
          ) {
            setInvalid(true);
            return;
          }
          setScope({ projectId, runId });
          setInvalid(false);
        }}
      >
        <TextField
          name="project"
          label="项目 ID"
          placeholder="全部项目"
          autoComplete="off"
        />
        <TextField
          name="run"
          label="运行 ID"
          placeholder="可选"
          autoComplete="off"
        />
        <Button type="submit">查询</Button>
      </form>
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          请输入有效的项目和运行 ID
        </p>
      )}
      {scope.runId && (
        <Panel title="业务决定与费用" description={scope.runId}>
          <Review {...scope} />
        </Panel>
      )}
      <Records projectId={scope.projectId} />
      <Policy key={scope.projectId} projectId={scope.projectId} />
    </>
  );
}
