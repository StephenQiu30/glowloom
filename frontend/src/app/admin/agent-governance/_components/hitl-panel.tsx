"use client";
import { Typeset } from "@/components/ui/typeset";
import { SimpleTable } from "@/components/layout/simple-table";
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
import { DataTable } from "@/components/layout/data-table";
import {
  ChoiceFilter,
  QueryBar,
  TextFilter,
} from "@/components/governance/query-controls";
import { useIsMobile } from "@/hooks/use-mobile";
import { Metric, Panel } from "@/components/insights/shared";
import { isProjectID } from "@/components/projects/project";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  date,
  pct,
  QueryState,
  SaveForm,
  TextField,
  value,
  GovernanceToolbar,
  ProjectFilter,
} from "./common";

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
      <Typeset>
        {data.cost
          ? `本轮冻结 ${money(data.cost.pendingMicros)} · 已结算 ${money(data.cost.settledMicros)}`
          : "暂无可核对的账务记录"}
      </Typeset>
      {data.decisions.length ? (
        <SimpleTable
          headers={["修订", "用户决定", "投递", "执行修订", "业务确认"]}
        >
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
        </SimpleTable>
      ) : (
        <Typeset>本轮暂无业务决定</Typeset>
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
  const mobile = useIsMobile();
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
  const statusFilter = (
    <ChoiceFilter
      label="处理状态"
      title="状态"
      compact
      value={status}
      onChange={setStatus}
      options={[["", "全部状态"], ...Object.entries(states)]}
    />
  );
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
      <Panel title="人工介入记录" actions={error ? statusFilter : undefined}>
        {error ? (
          <QueryState error={error} retry={mutate} />
        ) : (
          <DataTable
            label="人工介入记录"
            wrapCells
            loading={!data}
            data={data?.items ?? []}
            emptyTitle="暂无介入记录"
            columnVisibility={{ time: !mobile, reply: !mobile, run: !mobile }}
            columns={[
              {
                id: "time",
                header: "时间",
                cell: ({ row }) => (
                  <time
                    dateTime={row.original.createdAt}
                    className="wrap-normal tabular-nums"
                  >
                    {date(row.original.createdAt)}
                  </time>
                ),
              },
              {
                id: "request",
                header: "请求",
                cell: ({ row }) => (
                  <>
                    {row.original.title}
                    {mobile && (
                      <div className="text-xs text-muted-foreground">
                        <time
                          className="wrap-normal tabular-nums"
                          dateTime={row.original.createdAt}
                        >
                          {date(row.original.createdAt)}
                        </time>
                        <div className="select-all">{row.original.runId}</div>
                      </div>
                    )}
                  </>
                ),
              },
              {
                id: "state",
                header: "状态",
                meta: { headerControl: statusFilter },
                cell: ({ row }) => (
                  <>
                    {states[row.original.status]}
                    {mobile && row.original.resolutionAction && (
                      <Typeset as="div" variant="caption">
                        {actions[row.original.resolutionAction] ?? "—"}
                      </Typeset>
                    )}
                  </>
                ),
              },
              {
                id: "reply",
                header: "回复",
                cell: ({ row }) =>
                  actions[row.original.resolutionAction ?? ""] ?? "—",
              },
              {
                id: "run",
                header: "运行 ID",
                accessorKey: "runId",
                meta: { cellClassName: "font-mono text-xs select-all" },
              },
            ]}
          />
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
  return (
    <>
      <GovernanceToolbar
        filters={
          <QueryBar
            label="介入范围"
            onReset={
              scope.projectId
                ? () => setScope({ projectId: "", runId: "" })
                : undefined
            }
          >
            <ProjectFilter
              project={scope.projectId}
              onApply={(projectId) => {
                if (projectId !== scope.projectId)
                  setScope({ projectId, runId: "" });
              }}
            />
            <TextFilter
              label="运行 ID"
              value={scope.runId}
              validate={(id) =>
                id && !scope.projectId
                  ? "请先指定项目 ID"
                  : id && !isProjectID(id)
                    ? "请填写有效的运行 ID"
                    : undefined
              }
              onApply={(runId) =>
                setScope({ ...scope, runId: runId.toLowerCase() })
              }
            />
          </QueryBar>
        }
      />
      {scope.projectId && (
        <AdminHeading
          title="HITL 与策略"
          hideTitle
          description={`当前项目 · ${scope.projectId}`}
        />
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
