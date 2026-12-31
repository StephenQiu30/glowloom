"use client";

import { Typeset } from "@/components/ui/typeset";
import { DataTable } from "@/components/layout/data-table";
import { QueryBar } from "@/components/governance/query-controls";
import { useIsMobile } from "@/hooks/use-mobile";
import { useState } from "react";
import useSWR from "swr";
import {
  getMemoryHealthOverview,
  getProjectParsingQuality,
} from "@/api/agentGovernance";
import { AdminHeading } from "@/components/governance/admin-layout";
import { Metric, Panel } from "@/components/insights/shared";
import { date, QueryState, GovernanceToolbar, ProjectFilter } from "./common";

const failures: Record<string, string> = {
  import_actor_forbidden: "权限失效",
  script_revision_conflict: "剧本版本已变更",
  import_object_mismatch: "文件校验不符",
  import_object_unknown: "文件状态待核对",
  import_interrupted: "导入中断",
  import_content_invalid: "内容无效",
  source_extraction_failed: "原文提取失败",
  import_failed: "导入失败",
};
export function QualityPanel() {
  const [pid, setProject] = useState("");
  const { data, error, mutate } = useSWR(pid ? ["quality", pid] : null, () =>
    getProjectParsingQuality({ pid }),
  );
  return (
    <>
      <GovernanceToolbar
        filters={
          <QueryBar
            label="解析质量筛选"
            onReset={pid ? () => setProject("") : undefined}
          >
            <ProjectFilter
              project={pid}
              onApply={(next) => {
                if (next && next === pid) void mutate();
                setProject(next);
              }}
            />
          </QueryBar>
        }
      />
      {!pid && (
        <AdminHeading
          title="解析质量"
          hideTitle
          description="输入项目 ID 查看解析质量。"
        />
      )}
      {pid &&
        (error ||
        !data ||
        data.projectId.toLowerCase() !== pid.toLowerCase() ? (
          <QueryState error={error || (data && new Error())} retry={mutate} />
        ) : (
          <>
            <div className="insights-metrics">
              <Metric label="未处理集数" value={String(data.unprocessed)} />
              <Metric label="待确认集数" value={String(data.candidates)} />
              <Metric label="已确认集数" value={String(data.confirmed)} />
              <Metric label="场次数" value={String(data.scenes)} />
            </div>
            <Panel
              title={data.versionId ? "草稿修订 " + data.revision : "暂无草稿"}
              description="未绑定角色的台词按行计数，供创作者核对。"
            >
              <Typeset variant="body">
                未归场 {data.unassignedLines} 行 · 未绑定角色{" "}
                {data.unboundSpeakers} 行
              </Typeset>
            </Panel>
            <Panel
              title="导入异常"
              description={`失败 ${data.failedImports} 个 · 部分成功 ${data.partialImports} 个`}
            >
              <ul className="grid gap-2 text-sm">
                {Object.entries(data.failureCounts).map(([code, count]) => (
                  <li key={code}>
                    {failures[code] ?? "其他失败"} · {String(count)}
                  </li>
                ))}
              </ul>
            </Panel>
          </>
        ))}
    </>
  );
}
export function MemoryPanel() {
  const mobile = useIsMobile();
  const { data, error, mutate } = useSWR("memory", () =>
    getMemoryHealthOverview({}),
  );
  if (error || !data) return <QueryState error={error} retry={mutate} />;
  return (
    <>
      <GovernanceToolbar />
      <div className="insights-metrics">
        <Metric
          label="有效摘要"
          value={String(data.activeSummaries)}
          hint={`已失效 ${data.invalidatedSummaries}`}
        />
        <Metric label="个人偏好" value={String(data.actorScopedPreferences)} />
        <Metric
          label="项目偏好"
          value={String(data.projectScopedPreferences)}
        />
        <Metric
          label="建议压缩"
          value={String(data.compactionRecommendedCount)}
          hint={`最近 ${data.recentManifests} 次运行`}
        />
      </div>
      <Panel title="最近的上下文用量">
        <DataTable
          label="最近的上下文用量"
          wrapCells
          data={data.recentManifestSamples.map((sample, id) => ({
            ...sample,
            id,
          }))}
          columnVisibility={{
            time: !mobile,
            evidence: !mobile,
            recommendation: !mobile,
          }}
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
              id: "model",
              header: "模型",
              cell: ({ row }) => (
                <>
                  {row.original.modelKey}
                  {mobile && (
                    <time
                      className="block text-xs wrap-normal text-muted-foreground tabular-nums"
                      dateTime={row.original.createdAt}
                    >
                      {date(row.original.createdAt)}
                    </time>
                  )}
                </>
              ),
            },
            {
              id: "tokens",
              header: "预估输入 Token",
              meta: { align: "right" },
              cell: ({ row }) => (
                <>
                  {row.original.estimatedInputTokens}
                  {mobile && (
                    <Typeset as="div" variant="caption">
                      引用 {row.original.evidenceCitations} ·{" "}
                      {row.original.compactionRecommended
                        ? "建议压缩"
                        : "无需压缩"}
                    </Typeset>
                  )}
                </>
              ),
            },
            {
              id: "evidence",
              header: "证据引用",
              accessorKey: "evidenceCitations",
              meta: { align: "right" },
            },
            {
              id: "recommendation",
              header: "建议压缩",
              cell: ({ row }) =>
                row.original.compactionRecommended ? "是" : "否",
            },
          ]}
        />
      </Panel>
    </>
  );
}
