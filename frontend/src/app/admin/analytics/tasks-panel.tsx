"use client";

import dynamic from "next/dynamic";
import useSWR from "swr";
import { getCreationAnalytics } from "@/api/analytics";
import {
  originName,
  statusName,
  numberValue,
  rateValue,
} from "@/components/insights/contracts";
import { Metric, Panel } from "@/components/insights/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { getSessionGeneration } from "@/lib/request";
import {
  Adoption,
  Finance,
  Funnel,
  Groups,
  Outcomes,
  Overview,
  Performance,
  Trend,
  type Href,
  type Report,
} from "./report-tables";

const CreationChart = dynamic(
  () => import("@/components/insights/creation-chart"),
  { loading: () => <Skeleton className="h-56" /> },
);

const ReportBars = dynamic(
  () =>
    import("@/components/insights/report-charts").then((m) => ({
      default: m.ReportBars,
    })),
  { loading: () => <Skeleton className="h-52" /> },
);

export function TasksAnalyticsPanel({
  actorID,
  report,
  href,
}: {
  actorID: string;
  report: Report;
  href: Href;
}) {
  const { data: liveCreation } = useSWR(
    ["platform-creation-summary", actorID, getSessionGeneration()],
    () => getCreationAnalytics({ scope: "all" }),
    { shouldRetryOnError: false },
  );

  return (
    <div className="grid min-w-0 gap-4">
      <Overview r={report} href={href} />

      {!report.suppressed && (
        <>
          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
            <Outcomes r={report} href={href} />
            <Groups r={report} href={href} />
          </div>
          <Performance r={report} href={href} />
          <Finance r={report} href={href} />
          <Trend r={report} href={href} />
          <Funnel r={report} href={href} />
          <Adoption r={report} href={href} />
        </>
      )}

      {liveCreation && (
        <>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              label="实时受理任务"
              value={numberValue(liveCreation.accepted_operations)}
              hint={`已登记产物 ${numberValue(liveCreation.outputs)}`}
            />
            <Metric
              label="已完成任务"
              value={numberValue(liveCreation.completed_operations)}
              hint={`尝试次数 ${numberValue(liveCreation.attempts)}`}
            />
            <Metric
              label="实时终态成功率"
              value={rateValue(liveCreation.terminal_success_rate)}
              hint={liveCreation.timezone}
            />
            <Metric
              label="覆盖来源数"
              value={liveCreation.entries.length.toLocaleString("zh-CN")}
              hint="创作与工作室入口"
            />
          </div>

          {liveCreation.daily.length > 0 && (
            <Panel title="实时创作任务趋势">
              <CreationChart daily={liveCreation.daily} />
            </Panel>
          )}

          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
            <Panel title="按入口来源">
              <ReportBars
                horizontal
                config={{
                  current: { label: "任务数", color: "var(--chart-2)" },
                }}
                rows={liveCreation.entries.map((entry, idx) => ({
                  key: `${entry.key}-${idx}`,
                  label: originName[entry.key] ?? entry.key,
                  current: entry.operations,
                }))}
              />
            </Panel>
            <Panel title="按实时执行状态">
              <ReportBars
                horizontal
                config={{
                  current: { label: "任务数", color: "var(--chart-1)" },
                }}
                rows={liveCreation.statuses.map((st, idx) => ({
                  key: `${st.key}-${idx}`,
                  label: statusName[st.key] ?? st.key,
                  current: st.operations,
                }))}
              />
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
