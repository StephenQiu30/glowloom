"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { outputKindName } from "@/components/insights/contracts";
import { Metric, Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Adoption,
  Finance,
  Funnel,
  Groups,
  Outcomes,
  Overview,
  Performance,
  ReportTable,
  Trend,
  fmt,
  type Href,
  type Report,
} from "./report-tables";

const OutputTrendChart = dynamic(
  () =>
    import("@/components/insights/report-charts").then(
      (m) => m.OutputTrendChart,
    ),
  { loading: () => <Skeleton className="h-60" /> },
);

const TrendChart = dynamic(
  () => import("@/components/insights/report-charts").then((m) => m.TrendChart),
  { loading: () => <Skeleton className="h-60" /> },
);

export function OutputMetrics({
  stats,
}: {
  stats: API.DataCenterExecutionStats;
}) {
  return (
    <div className="grid min-w-0 grid-cols-2 gap-3 xl:grid-cols-4">
      {stats.outputs?.map(({ key, current, previous }) => (
        <Metric
          key={key}
          label={outputKindName[key ?? ""] ?? key ?? "产出"}
          value={fmt(current)}
          hint={`上期 ${fmt(previous)}`}
        />
      ))}
    </div>
  );
}

function OutputAnalysis({ stats }: { stats: API.DataCenterExecutionStats }) {
  return (
    <div className="grid min-w-0 gap-4">
      <OutputMetrics stats={stats} />
      <Panel title="有效产出趋势">
        <div className="grid min-w-0 gap-3">
          <OutputTrendChart points={stats.output_trend ?? []} />
          <ReportTable
            heads={["日期", "图片", "视频", "文本", "音频"]}
            rows={(stats.output_trend ?? []).map((day) => [
              day.day,
              fmt(day.image),
              fmt(day.video),
              fmt(day.text),
              fmt(day.audio),
            ])}
          />
        </div>
      </Panel>
    </div>
  );
}

function SkillAnalysis({ stats }: { stats: API.DataCenterExecutionStats }) {
  const skills = stats.skill_calls ?? [];
  if (skills.length === 0) {
    return (
      <ContentState
        title="所选范围暂无 Skill 调用回执"
        description="历史统计仅覆盖已保存的调用回执。"
      />
    );
  }
  return (
    <Panel
      title={`Skill 调用 ${fmt(stats.skill_total?.current)} 次`}
      description="按实际加载、显式使用与完成的工作流节点统计。"
    >
      <div className="grid min-w-0 gap-3">
        <TrendChart
          isRate={false}
          points={(stats.skill_trend ?? []).map(
            ({ day, current, previous }) => ({
              day,
              current: current ?? 0,
              previous: previous ?? 0,
            }),
          )}
        />
        <ReportTable
          heads={["Skill", "本期调用", "上期调用"]}
          rows={skills.map(({ key, current, previous }) => [
            key,
            fmt(current),
            fmt(previous),
          ])}
        />
      </div>
    </Panel>
  );
}

export function TasksAnalyticsPanel({
  report,
  href,
  toolbar,
}: {
  report: Report;
  href: Href;
  toolbar?: ReactNode;
}) {
  const [selectedTab, setSelectedTab] = useState("outputs");
  const canViewCosts = Boolean(report.authority?.finance);
  const activeTab =
    selectedTab === "cost" && !canViewCosts ? "outputs" : selectedTab;

  return (
    <div className="grid min-w-0 gap-4">
      {report.suppressed ? (
        <Overview r={report} href={href} />
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={setSelectedTab}
          className="min-w-0"
        >
          <div className="dc-task-toolbar-row">
            <TabsList
              variant="pill"
              aria-label="任务执行分析"
              className="dc-task-tab-list"
            >
              <TabsTrigger value="outputs">创作产出</TabsTrigger>
              <TabsTrigger value="skills">Skill 调用</TabsTrigger>
              <TabsTrigger value="status">任务状态</TabsTrigger>
              <TabsTrigger value="models">模型表现</TabsTrigger>
              <TabsTrigger value="groups">变化拆解</TabsTrigger>
              <TabsTrigger value="trend">任务趋势</TabsTrigger>
              <TabsTrigger value="delivery">创作到交付</TabsTrigger>
              <TabsTrigger value="adoption">产物采用</TabsTrigger>
              {canViewCosts && <TabsTrigger value="cost">采购成本</TabsTrigger>}
            </TabsList>
            {toolbar}
          </div>

          <TabsContent value="outputs">
            {report.execution ? (
              <OutputAnalysis stats={report.execution} />
            ) : (
              <ContentState
                title="此快照暂无有效产出统计"
                description="刷新后查看最新数据。"
              />
            )}
          </TabsContent>
          <TabsContent value="skills">
            {report.criteria?.model || report.criteria?.modality ? (
              <ContentState
                title="Skill 回执不包含模型维度"
                description="清除模型或能力筛选后可查看 Skill 调用。"
              />
            ) : report.execution ? (
              <SkillAnalysis stats={report.execution} />
            ) : (
              <ContentState
                title="此快照暂无 Skill 调用统计"
                description="刷新后查看最新回执。"
              />
            )}
          </TabsContent>
          <TabsContent value="status">
            <Outcomes r={report} href={href} />
          </TabsContent>
          <TabsContent value="models">
            <Performance r={report} href={href} />
          </TabsContent>
          <TabsContent value="groups">
            <Groups r={report} href={href} showDetails />
          </TabsContent>
          <TabsContent value="trend">
            <Trend r={report} href={href} showDetails />
          </TabsContent>
          <TabsContent value="delivery">
            <Funnel r={report} href={href} />
          </TabsContent>
          <TabsContent value="adoption">
            <Adoption r={report} href={href} />
          </TabsContent>
          {canViewCosts && (
            <TabsContent value="cost">
              <Finance r={report} />
            </TabsContent>
          )}
        </Tabs>
      )}
    </div>
  );
}
