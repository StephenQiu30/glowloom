"use client";

import dynamic from "next/dynamic";
import { useId, useMemo, useState, type FormEvent } from "react";
import { readPlatformTaskUsage, readTeamTaskUsage } from "@/api/dataCenter";
import { RequestError } from "@/lib/request";
import { useOptionalSession } from "@/components/auth/session";
import { ContentState } from "@/components/layout/content-state";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { Button } from "@/components/ui/button";
import type { ChartConfig } from "@/components/ui/chart";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/controls/workspace-select";
import { statusName } from "./contracts";
import { useInsightRead } from "./use-insight-read";
import "./insights.css";

const TrendChart = dynamic(() =>
  import("./report-charts").then((module) => module.OutputTrendChart),
);
const categories = ["image", "video", "text"] as const;
const series = {
  image: { label: "生图", color: "var(--chart-1)" },
  video: { label: "生视频", color: "var(--chart-2)" },
  text: { label: "文本对话", color: "var(--chart-3)" },
} satisfies ChartConfig;

type Category = (typeof categories)[number];
type PlatformSelection = API.readPlatformTaskUsageParams;
type Selection =
  | { teamID: string; platform?: never }
  | { teamID?: never; platform: PlatformSelection };

function isCategory(value?: string): value is Category {
  return categories.includes(value as Category);
}

function chartData(report: API.TaskUsageReport) {
  const points = new Map<
    string,
    { day: string; image: number; video: number; text: number }
  >();
  const last = Date.parse(report.to ?? "");
  for (let day = Date.parse(report.from ?? ""); day <= last; day += 86400000) {
    const key = new Date(day).toISOString().slice(0, 10);
    points.set(key, { day: key, image: 0, video: 0, text: 0 });
  }
  const totals = { image: 0, video: 0, text: 0 };
  for (const { day, kind, count = 0 } of report.buckets ?? []) {
    if (!day || !isCategory(kind)) continue;
    const point = points.get(day);
    if (!point) continue;
    point[kind] = count;
    totals[kind] += count;
  }
  return { points: Array.from(points.values()), totals };
}

function reference(name?: string, id?: string) {
  if (name)
    return (
      <span className="break-words" title={id}>
        {name}
      </span>
    );
  return id ? <span title={id}>{id.slice(0, 8)}</span> : "—";
}

export function TaskUsageFilterFields({
  search,
  kind,
}: {
  search?: string;
  kind?: string;
}) {
  const id = useId();
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${id}-kind`}>任务类型</FieldLabel>
        <Select name="kind" defaultValue={kind || "all"}>
          <SelectTrigger id={`${id}-kind`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部类型</SelectItem>
            {categories.map((value) => (
              <SelectItem value={value} key={value}>
                {series[value].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-search`}>执行人、项目或画布</FieldLabel>
        <Input
          id={`${id}-search`}
          name="search"
          type="search"
          defaultValue={search}
          maxLength={100}
        />
      </Field>
    </>
  );
}

export function readTaskUsageFilters(data: FormData) {
  const kind = data.get("kind");
  return {
    search: String(data.get("search") ?? "").trim(),
    kind: typeof kind === "string" && isCategory(kind) ? kind : "",
  };
}

export function TaskUsage(selection: Selection) {
  const { teamID, platform } = selection;
  const session = useOptionalSession();
  const id = useId();
  const [criteria, setCriteria] = useState({
    search: "",
    kind: "",
    from: "",
    to: "",
  });
  const [paging, setPaging] = useState({
    page: 1,
    generation: undefined as number | undefined,
  });
  const filters = {
    ...platform,
    search: platform?.search || criteria.search || undefined,
    kind: platform?.kind || criteria.kind || undefined,
    from: platform?.from || criteria.from || undefined,
    to: platform?.to || criteria.to || undefined,
    generation: platform?.generation ?? paging.generation,
    page: paging.page - 1,
  };
  const read = useInsightRead(
    JSON.stringify([
      session?.session_id,
      session?.actor.revision,
      teamID,
      filters,
    ]),
    async (signal) => {
      try {
        const report = teamID
          ? await readTeamTaskUsage({ id: teamID, ...filters }, { signal })
          : await readPlatformTaskUsage(filters, { signal });
        return { report };
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        const descriptions: Record<string, string> = {
          publication_pending: "等待新快照发布。",
          snapshot_expired: "此快照已过期，请刷新页面。",
          report_limit_exceeded: "任务过多，请缩小筛选范围。",
          invalid_request: "请核对筛选条件，日期范围最多 93 天。",
        };
        const description = descriptions[error.code];
        if (!description) throw error;
        return { description };
      }
    },
  );
  const report = read.data?.report;
  const zone = report?.zone ?? "Asia/Shanghai";
  const columns = useMemo<DataTableColumn<API.TaskUsageRow>[]>(() => {
    const time = new Intl.DateTimeFormat("zh-CN", {
      timeZone: zone,
      dateStyle: "medium",
      timeStyle: "short",
    });
    return [
      {
        id: "at",
        header: "提交时间",
        cell: ({ row }) => {
          const at = row.original.at;
          return at ? (
            <time dateTime={at} className="whitespace-nowrap">
              {time.format(new Date(at))}
            </time>
          ) : (
            "—"
          );
        },
      },
      {
        id: "kind",
        header: "类型",
        cell: ({ row }) => {
          const kind = row.original.kind;
          return isCategory(kind) ? series[kind].label : "—";
        },
      },
      {
        id: "actor",
        header: "执行人",
        cell: ({ row: { original: item } }) =>
          reference(item.actor_name, item.actor_id),
      },
      {
        id: "project",
        header: "项目",
        cell: ({ row: { original: item } }) =>
          reference(item.project_name, item.project_id),
      },
      {
        id: "canvas",
        header: "画布",
        cell: ({ row: { original: item } }) =>
          reference(item.canvas_name, item.canvas_id),
      },
      {
        id: "status",
        header: "状态",
        cell: ({ row }) => {
          const status = row.original.status ?? "";
          return (
            {
              sending: "提交中",
              pending: "处理中",
              received: "登记中",
              released: "已结束",
              waiting_approval: "待审批",
              ...statusName,
            }[status] ?? "—"
          );
        },
      },
    ];
  }, [zone]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setCriteria({
      ...readTaskUsageFilters(data),
      from: String(data.get("from") ?? ""),
      to: String(data.get("to") ?? ""),
    });
    setPaging({ page: 1, generation: undefined });
    read.refresh();
  }

  const chart = report ? chartData(report) : null;
  return (
    <section className="grid min-w-0 grid-cols-1 gap-4" aria-label="任务用量">
      {teamID && (
        <PageActionToolbar
          label="任务用量操作"
          local
          filters={
            <PageToolPanel
              label="筛选任务"
              active={Boolean(
                criteria.search ||
                criteria.kind ||
                criteria.from ||
                criteria.to,
              )}
              inlineWithoutHeader={false}
            >
              {(close) => (
                <form
                  className="grid gap-4"
                  aria-label="筛选任务"
                  onSubmit={(event) => {
                    apply(event);
                    close();
                  }}
                >
                  <div className="insights-field-grid">
                    <Field className="min-w-0">
                      <FieldLabel htmlFor={`${id}-from`}>开始日期</FieldLabel>
                      <Input
                        id={`${id}-from`}
                        type="date"
                        name="from"
                        defaultValue={criteria.from || report?.from}
                      />
                    </Field>
                    <Field className="min-w-0">
                      <FieldLabel htmlFor={`${id}-to`}>结束日期</FieldLabel>
                      <Input
                        id={`${id}-to`}
                        type="date"
                        name="to"
                        defaultValue={criteria.to || report?.to}
                      />
                    </Field>
                  </div>
                  <TaskUsageFilterFields
                    search={criteria.search}
                    kind={criteria.kind}
                  />
                  <Button type="submit" className="justify-self-end">
                    筛选
                  </Button>
                </form>
              )}
            </PageToolPanel>
          }
        />
      )}
      {read.error || read.data?.description ? (
        <ContentState
          state="error"
          title={
            read.error === "forbidden"
              ? "无权查看任务用量"
              : "任务用量暂时无法读取"
          }
          description={read.data?.description}
          actions={
            read.error !== "forbidden" && (
              <Button onClick={read.refresh}>重试</Button>
            )
          }
        />
      ) : read.pending || !report || !chart ? (
        <ContentState state="loading" title="正在读取任务用量" />
      ) : (
        <>
          <dl
            className="insights-usage-counts grid gap-3 rounded-xl bg-muted/30 px-4 py-3"
            aria-label="任务次数"
          >
            {categories.map((kind) => (
              <div key={kind}>
                <dt className="text-muted-foreground">{series[kind].label}</dt>
                <dd className="text-xl tabular-nums">
                  {chart.totals[kind].toLocaleString("zh-CN")}
                </dd>
              </div>
            ))}
          </dl>
          {Boolean(report.total) && (
            <TrendChart points={chart.points} series={series} />
          )}
          <DataTable
            label="任务明细"
            getRowId={(task) => task.key ?? ""}
            columns={columns}
            data={report.rows ?? []}
            emptyTitle="所选范围暂无任务"
          />
          {Boolean(report.total) && (
            <ListPagination
              label="任务明细分页"
              current={paging.page}
              pageSize={report.page_size ?? 25}
              total={report.total ?? 0}
              onPageChange={(page) =>
                setPaging({ page, generation: report.generation })
              }
            />
          )}
        </>
      )}
    </section>
  );
}
