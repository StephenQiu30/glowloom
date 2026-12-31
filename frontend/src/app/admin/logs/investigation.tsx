import { Typeset } from "@/components/ui/typeset";
import { DataTable } from "@/components/layout/data-table";
import { useState } from "react";
import { changeLogInvestigation, readLogCenter } from "@/api/logCenter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import dynamic from "next/dynamic";
import { ReadState, Loading } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ListPagination } from "@/components/layout/list-pagination";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import { useListPage } from "@/components/layout/use-list-page";
import { PAGE_SIZE_OPTIONS } from "@/lib/pagination";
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
            <InvestigationTable
              label={label + "问题"}
              issues={visible}
              {...actions}
            />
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

function InvestigationTable({
  label,
  issues,
  open,
  inspect,
  refresh,
}: InvestigationActions & { label: string; issues: API.CenterIssue[] }) {
  const page = useListPage(issues);
  return (
    <div className="grid min-w-0 gap-3">
      <DataTable
        label={label}
        data={page.rows}
        getRowId={(issue) => issue.fingerprint}
        columns={[
          {
            id: "problem",
            header: "问题 / 来源",
            meta: { cellClassName: "whitespace-normal" },
            cell: ({ row: { original: issue } }) => (
              <InvestigationSummary
                issue={issue}
                open={open}
                inspect={inspect}
              />
            ),
          },
          {
            id: "period",
            header: "发生时段",
            meta: {
              hideOnMobile: true,
            },
            cell: ({ row: { original: issue } }) => (
              <div className="grid gap-1 text-xs text-muted-foreground">
                <time dateTime={issue.first_at}>
                  {formatTime(issue.first_at)}
                </time>
                {issue.last_at !== issue.first_at && (
                  <time dateTime={issue.last_at}>
                    {formatTime(issue.last_at)}
                  </time>
                )}
              </div>
            ),
          },
          {
            id: "status",
            header: "调查状态",
            cell: ({ row: { original: issue } }) => (
              <>
                <Badge variant="outline">{states[issue.state]}</Badge>
                {issue.owner_id && (
                  <Typeset
                    as="small"
                    className="mt-1 block max-w-48 wrap-anywhere whitespace-normal"
                  >
                    负责人 {issue.owner_id}
                  </Typeset>
                )}
              </>
            ),
          },
          {
            id: "actions",
            header: "操作",
            meta: { align: "right" },
            cell: ({ row: { original: issue } }) => (
              <InvestigationActionsCell issue={issue} refresh={refresh} />
            ),
          },
        ]}
      />
      {issues.length > PAGE_SIZE_OPTIONS[0] && (
        <ListPagination label={label + "分页"} {...page.pagination} />
      )}
    </div>
  );
}

function InvestigationSummary({
  issue,
  inspect,
  open,
}: Pick<InvestigationActions, "open" | "inspect"> & {
  issue: API.CenterIssue;
}) {
  const { sample, comparison } = issue;
  return (
    <div className="grid gap-1">
      <Button
        variant="link"
        size="sm"
        className="h-auto justify-self-start px-0 text-left whitespace-normal"
        onClick={() => open(issue.fingerprint)}
      >
        {displayStage(issue.operation)} · {outcomes[issue.outcome]}
      </Button>
      <Typeset as="span" variant="caption">
        {sources[issue.service] ?? issue.service} · {issue.events} 条异常 ·{" "}
        {issue.tasks} 个任务 · {issue.attempts} 次尝试
      </Typeset>
      {(sample || comparison) && (
        <div className="flex flex-wrap gap-1">
          {sample && (
            <Button size="sm" variant="ghost" onClick={() => inspect(sample)}>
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
  );
}

function InvestigationActionsCell({
  issue,
  refresh,
}: Pick<InvestigationActions, "refresh"> & { issue: API.CenterIssue }) {
  const [busy, setBusy] = useState(false);
  const next = nextState[issue.state];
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
  const samples = [
    { id: "sample", label: slow ? "慢样本" : "异常样本", lookup: issue.sample },
    {
      id: "comparison",
      label: slow ? "阈值内成功样本" : "同操作成功样本",
      lookup: issue.comparison,
    },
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
      {samples.map(({ id, label, lookup }) => (
        <TabsContent key={id} value={id} className="grid min-w-0 gap-3">
          {lookup && (
            <SampleEvents
              key={JSON.stringify([query, lookup])}
              label={label}
              query={query}
              lookup={lookup}
              onForbidden={onForbidden}
            />
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function SampleEvents({
  label,
  query,
  lookup,
  onForbidden,
}: {
  label: string;
  query: Record<string, string>;
  lookup: string;
  onForbidden: () => void;
}) {
  const { cursor, current, changePage } = useCursorPage();
  const read = useInsightRead(
    JSON.stringify([query, lookup, cursor]),
    (signal) => readLogCenter({ ...query, lookup, cursor }, { signal }),
    0,
    onForbidden,
  );
  if (read.error) return <ReadState error={read.error} retry={read.refresh} />;
  if (!read.data) return <Loading variant="table" />;
  const { events, cursor: next, anchor } = read.data;
  const items = events.toReversed();
  const timed = items.filter((event) => event.duration_ms != null);
  return (
    <>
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
      <DataTable
        label={label + "事件"}
        data={items}
        getRowId={(event) => String(event.seq)}
        emptyTitle="暂无可见样本事件"
        columns={[
          {
            id: "operation",
            header: "操作",
            cell: ({ row }) => displayStage(row.original.operation),
          },
          {
            id: "outcome",
            header: "结果",
            cell: ({ row }) =>
              outcomes[row.original.outcome] ?? row.original.outcome,
          },
          {
            id: "duration",
            header: "耗时",
            meta: { align: "right" },
            cell: ({ row }) =>
              row.original.duration_ms == null
                ? "—"
                : row.original.duration_ms + " ms",
          },
        ]}
      />
      {(current > 1 || next) && (
        <ListPagination
          label={label + "分页"}
          mode="cursor"
          current={current}
          pageSize={50}
          itemCount={items.length}
          hasNextPage={Boolean(next)}
          onPageChange={(page) => changePage(page, next, anchor)}
        />
      )}
    </>
  );
}
