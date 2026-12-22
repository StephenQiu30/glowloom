"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  getMemoryHealthOverview,
  getProjectParsingQuality,
} from "@/api/agentGovernance";
import { AdminHeading } from "@/components/governance/admin-layout";
import { Metric, Panel } from "@/components/insights/shared";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { date, QueryState, TextField, value } from "./common";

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
  const [invalid, setInvalid] = useState(false);
  const { data, error, mutate } = useSWR(pid ? ["quality", pid] : null, () =>
    getProjectParsingQuality({ pid }),
  );
  return (
    <>
      <AdminHeading
        title="解析质量"
        hideTitle
        description="查看有权访问的项目。集数按当前草稿计算，导入按每个任务的最新状态计算。"
      />
      <form
        className="flex max-w-xl items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const next = value(new FormData(event.currentTarget), "project");
          setInvalid(!isProjectID(next));
          if (next === pid) void mutate();
          setProject(isProjectID(next) ? next : "");
        }}
      >
        <TextField
          label="项目 ID"
          name="project"
          autoComplete="off"
          required
          onChange={() => {
            setInvalid(false);
            setProject("");
          }}
        />
        <Button type="submit">查看项目</Button>
      </form>
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          请填写有效的项目 ID
        </p>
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
              <p className="text-sm">
                未归场 {data.unassignedLines} 行 · 未绑定角色{" "}
                {data.unboundSpeakers} 行
              </p>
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
  const { data, error, mutate } = useSWR("memory", () =>
    getMemoryHealthOverview({}),
  );
  if (error || !data) return <QueryState error={error} retry={mutate} />;
  return (
    <>
      <AdminHeading
        title="记忆与上下文"
        hideTitle
        description="仅显示摘要、显式偏好和最近的上下文用量。"
      />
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
        {data.recentManifestSamples.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                {["时间", "模型", "预估输入 Token", "证据引用", "建议压缩"].map(
                  (s) => (
                    <TableHead key={s}>{s}</TableHead>
                  ),
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.recentManifestSamples.map((sample, index) => (
                <TableRow key={index}>
                  <TableCell>{date(sample.createdAt)}</TableCell>
                  <TableCell>{sample.modelKey}</TableCell>
                  <TableCell>{sample.estimatedInputTokens}</TableCell>
                  <TableCell>{sample.evidenceCitations}</TableCell>
                  <TableCell>
                    {sample.compactionRecommended ? "是" : "否"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">暂无记录</p>
        )}
      </Panel>
    </>
  );
}
