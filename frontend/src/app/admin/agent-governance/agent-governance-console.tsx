"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  createEvalCase,
  createEvalDataset,
  createEvalSuite,
  getHitlMetrics,
  getMemoryHealthOverview,
  listEvalCases,
  listEvalDatasets,
  listEvalRuns,
  listEvalSuites,
  listHitlInterrupts,
  listHitlPolicies,
  listKnowledgeAudits,
  listKnowledgeProjects,
  listRegisteredGraders,
  previewKnowledgeAudit,
  runEvalSuite,
  upsertHitlPolicy,
  type EvalCaseView,
  type EvalDatasetView,
  type EvalRunView,
  type EvalSuiteView,
  type HitlInterruptView,
  type HitlMetricsView,
  type HitlPolicyView,
  type KnowledgeIngestionAudit,
  type KnowledgeProjectSummary,
  type KnowledgeSampleChunk,
  type MemoryHealthOverview,
  type RegisteredGraderInfo,
} from "@/api/agentGovernance";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useOptionalSession } from "@/components/auth/session";
import { toast } from "@/components/feedback/notification";
import { AdminHeading } from "@/components/governance/admin-layout";
import { Metric, Panel } from "@/components/insights/shared";
import { ContentState } from "@/components/layout/content-state";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

function statusVariant(
  status: string,
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "passed":
    case "approved":
    case "resolved":
      return "default";
    case "warned":
    case "pending":
      return "secondary";
    case "rejected":
    case "failed":
    case "timed_out":
    case "cancelled":
      return "destructive";
    default:
      return "outline";
  }
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function AgentGovernanceConsole() {
  const session = useOptionalSession();
  const [activeTab, setActiveTab] = useState<string>("knowledge");
  const [loading, setLoading] = useState(false);

  // Tab 1: Knowledge & Ingestion Quality
  const [projects, setProjects] = useState<KnowledgeProjectSummary[]>([]);
  const [audits, setAudits] = useState<KnowledgeIngestionAudit[]>([]);
  const [previewTitle, setPreviewTitle] = useState("示例设定集.md");
  const [previewText, setPreviewText] = useState(
    "# 世界观\n\n## 主角设定\n阿渡是古董修复师，保留祖传铜铃作为信物。",
  );
  const [previewResult, setPreviewResult] = useState<{
    status: string;
    detectedStructure: string;
    chunkCount: number;
    charLenP50: number;
    charLenP95: number;
    orphanChunkRatio: number;
    duplicateRatio: number;
    headingCoverage: number;
    entityCount: number;
    failureCode?: string;
    sampleChunks: KnowledgeSampleChunk[];
  } | null>(null);

  // Tab 2: Memory & Context Health
  const [memoryOverview, setMemoryOverview] =
    useState<MemoryHealthOverview | null>(null);

  // Tab 3: Dynamic Evals
  const [graders, setGraders] = useState<RegisteredGraderInfo[]>([]);
  const [datasets, setDatasets] = useState<EvalDatasetView[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>("");
  const [cases, setCases] = useState<EvalCaseView[]>([]);
  const [suites, setSuites] = useState<EvalSuiteView[]>([]);
  const [evalRuns, setEvalRuns] = useState<EvalRunView[]>([]);
  const [newDatasetSlug, setNewDatasetSlug] = useState("");
  const [newDatasetName, setNewDatasetName] = useState("");
  const [newDatasetDomain, setNewDatasetDomain] =
    useState<EvalDatasetView["domain"]>("ingestion");
  const [newCaseTitle, setNewCaseTitle] = useState("");
  const [newCaseInput, setNewCaseInput] = useState('{"text":""}');
  const [newCaseExpectations, setNewCaseExpectations] = useState("{}");
  const [newSuiteSlug, setNewSuiteSlug] = useState("");
  const [newSuiteName, setNewSuiteName] = useState("");
  const [newSuiteGraderId, setNewSuiteGraderId] = useState(
    "ingestion.chunk_quality",
  );
  const [newSuiteThreshold, setNewSuiteThreshold] = useState("0.85");

  // Tab 4: HITL Interrupts & Policies
  const [hitlMetrics, setHitlMetrics] = useState<HitlMetricsView | null>(null);
  const [interrupts, setInterrupts] = useState<HitlInterruptView[]>([]);
  const [policies, setPolicies] = useState<HitlPolicyView[]>([]);
  const [policyMode, setPolicyMode] =
    useState<HitlPolicyView["mode"]>("balanced");
  const [policyMinSteps, setPolicyMinSteps] = useState("3");
  const [policyTimeoutSec, setPolicyTimeoutSec] = useState("1800");

  const fetchGovernanceSnapshot = useCallback(async () => {
    const [
      projRes,
      auditRes,
      memRes,
      graderRes,
      dsRes,
      suiteRes,
      runRes,
      hitlMetricRes,
      hitlIntRes,
      hitlPolRes,
    ] = await Promise.all([
      listKnowledgeProjects(),
      listKnowledgeAudits({ limit: 50 }),
      getMemoryHealthOverview(),
      listRegisteredGraders(),
      listEvalDatasets(),
      listEvalSuites(),
      listEvalRuns({ limit: 20 }),
      getHitlMetrics(),
      listHitlInterrupts({ limit: 50 }),
      listHitlPolicies(),
    ]);
    return {
      projects: projRes.items ?? [],
      audits: auditRes.items ?? [],
      memoryOverview: memRes,
      graders: graderRes.items ?? [],
      datasets: dsRes.items ?? [],
      suites: suiteRes.items ?? [],
      evalRuns: runRes.items ?? [],
      hitlMetrics: hitlMetricRes,
      interrupts: hitlIntRes.items ?? [],
      policies: hitlPolRes.items ?? [],
    };
  }, []);

  const applyGovernanceSnapshot = useCallback(
    (snapshot: Awaited<ReturnType<typeof fetchGovernanceSnapshot>>) => {
      setProjects(snapshot.projects);
      setAudits(snapshot.audits);
      setMemoryOverview(snapshot.memoryOverview);
      setGraders(snapshot.graders);
      setDatasets(snapshot.datasets);
      if (snapshot.datasets.length > 0) {
        setSelectedDatasetId((prev) => prev || snapshot.datasets[0]!.id);
      }
      setSuites(snapshot.suites);
      setEvalRuns(snapshot.evalRuns);
      setHitlMetrics(snapshot.hitlMetrics);
      setInterrupts(snapshot.interrupts);
      setPolicies(snapshot.policies);
      const globalPol = snapshot.policies.find(
        (p) => p.scopeType === "global" && p.scopeId === "default",
      );
      if (globalPol) {
        setPolicyMode(globalPol.mode);
        setPolicyMinSteps(String(globalPol.requirePlanReviewMinSteps));
        setPolicyTimeoutSec(String(globalPol.interruptTimeoutSec));
      }
    },
    [],
  );

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const snapshot = await fetchGovernanceSnapshot();
      applyGovernanceSnapshot(snapshot);
    } catch {
      toast.error("加载 Agent 治理数据失败，请确认 Agent 服务在线");
    } finally {
      setLoading(false);
    }
  }, [applyGovernanceSnapshot, fetchGovernanceSnapshot]);

  useEffect(() => {
    if (!session || !isPlatformAdmin(session.actor.platform_role)) {
      return;
    }
    let active = true;
    void fetchGovernanceSnapshot()
      .then((snapshot) => {
        if (active) {
          applyGovernanceSnapshot(snapshot);
        }
      })
      .catch(() => {
        if (active) {
          toast.error("加载 Agent 治理数据失败，请确认 Agent 服务在线");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [applyGovernanceSnapshot, fetchGovernanceSnapshot, session]);

  useEffect(() => {
    if (!selectedDatasetId) {
      return;
    }
    let active = true;
    void listEvalCases(selectedDatasetId)
      .then((res) => {
        if (active) {
          setCases(res.items ?? []);
        }
      })
      .catch(() => {
        if (active) {
          setCases([]);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedDatasetId]);

  const visibleCases = selectedDatasetId ? cases : [];

  if (!session || !isPlatformAdmin(session.actor.platform_role)) {
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="此页面仅向平台管理员开放。"
      />
    );
  }

  const handleRunPreview = async () => {
    if (!previewText.trim()) {
      toast.warning("请先输入待检测文本内容");
      return;
    }
    try {
      const res = await previewKnowledgeAudit({
        sourceTitle: previewTitle.trim() || "未命名文档",
        sourceKind: "text_document",
        text: previewText,
        persist: false,
      });
      setPreviewResult(res.report);
      toast.success("入库质量检测完成");
    } catch {
      toast.error("入库质量检测失败");
    }
  };

  const handleCreateDataset = async () => {
    if (!newDatasetSlug.trim() || !newDatasetName.trim()) {
      toast.warning("请填写数据集标识（slug）与名称");
      return;
    }
    try {
      const created = await createEvalDataset({
        slug: newDatasetSlug.trim(),
        name: newDatasetName.trim(),
        domain: newDatasetDomain,
      });
      setNewDatasetSlug("");
      setNewDatasetName("");
      setSelectedDatasetId(created.id);
      toast.success(`已创建动态评测集 ${created.name}`);
      await refreshAll();
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "创建评测集失败，请检查权限、服务连接或 slug 格式（小写字母/数字/短横线）";
      toast.error(msg);
    }
  };

  const handleCreateCase = async () => {
    if (!selectedDatasetId || !newCaseTitle.trim()) {
      toast.warning("请先选择评测集并填写用例标题");
      return;
    }
    try {
      const parsedInput = JSON.parse(newCaseInput) as Record<string, unknown>;
      const parsedExpectations = JSON.parse(newCaseExpectations) as Record<
        string,
        unknown
      >;
      await createEvalCase({
        datasetId: selectedDatasetId,
        title: newCaseTitle.trim(),
        input: parsedInput,
        expectations: parsedExpectations,
      });
      setNewCaseTitle("");
      toast.success("已添加动态评测用例");
      const listRes = await listEvalCases(selectedDatasetId);
      setCases(listRes.items ?? []);
      await refreshAll();
    } catch {
      toast.error("添加用例失败，请检查输入/期望是否为合法 JSON 对象");
    }
  };

  const handleCreateSuite = async () => {
    if (!selectedDatasetId || !newSuiteSlug.trim() || !newSuiteName.trim()) {
      toast.warning("请先选择评测集并填写套件 slug 与名称");
      return;
    }
    const thresholdNum = Number(newSuiteThreshold);
    if (!Number.isFinite(thresholdNum) || thresholdNum < 0) {
      toast.warning("门槛阈值须为有效非负数");
      return;
    }
    try {
      await createEvalSuite({
        slug: newSuiteSlug.trim(),
        name: newSuiteName.trim(),
        datasetId: selectedDatasetId,
        graders: [{ id: newSuiteGraderId, weight: 1 }],
        thresholds: { avg_score: thresholdNum },
      });
      setNewSuiteSlug("");
      setNewSuiteName("");
      toast.success("已创建动态评测套件");
      await refreshAll();
    } catch {
      toast.error("创建评测套件失败");
    }
  };

  const handleRunSuite = async (suiteIdOrSlug: string) => {
    try {
      const run = await runEvalSuite(suiteIdOrSlug);
      toast.success(
        `评测完成：${run.status === "passed" ? "通过门禁" : "未达门禁"}`,
      );
      await refreshAll();
    } catch {
      toast.error("执行评测套件失败");
    }
  };

  const handleSaveGlobalPolicy = async () => {
    const minSteps = Number(policyMinSteps);
    const timeoutSec = Number(policyTimeoutSec);
    if (
      !Number.isFinite(minSteps) ||
      minSteps < 1 ||
      !Number.isFinite(timeoutSec) ||
      timeoutSec < 30
    ) {
      toast.warning("请填写有效的步数与超时配置");
      return;
    }
    try {
      await upsertHitlPolicy({
        scopeType: "global",
        scopeId: "default",
        mode: policyMode,
        requirePlanReviewMinSteps: Math.round(minSteps),
        autoApproveToolNames: [],
        forceInterruptToolNames: [],
        interruptTimeoutSec: Math.round(timeoutSec),
      });
      toast.success("已更新全局 HITL 默认策略");
      await refreshAll();
    } catch {
      toast.error("保存 HITL 策略失败");
    }
  };

  const totalPassedAudits = audits.filter((a) => a.status === "passed").length;
  const totalWarnedAudits = audits.filter((a) => a.status === "warned").length;
  const totalRejectedAudits = audits.filter(
    (a) => a.status === "rejected",
  ).length;

  return (
    <div className="admin-page">
      <h1 className="sr-only">Agent 治理</h1>
      <PageActionToolbar label="Agent 治理工具栏">
        <IconAction
          label="刷新数据"
          icon={RefreshCw}
          variant="outline"
          disabled={loading}
          onClick={() => void refreshAll()}
        />
      </PageActionToolbar>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0">
        <HeaderNavigation label="Agent 治理视图" active={activeTab}>
          <TabsList variant="pill" aria-label="Agent 治理视图">
            <TabsTrigger value="knowledge">知识库与入库质量</TabsTrigger>
            <TabsTrigger value="memory">记忆与上下文健康</TabsTrigger>
            <TabsTrigger value="evals">动态 Evals 评测</TabsTrigger>
            <TabsTrigger value="hitl">HITL 中断与策略</TabsTrigger>
          </TabsList>
        </HeaderNavigation>

        <TabsContent value="knowledge" className="mt-0 space-y-5">
          <AdminHeading
            title="知识库与入库质量"
            description="监控 TXT、Markdown、非宏 DOCX、剧本与画布笔记的写前清洗、结构化切分与向量复用效率。"
          />

          <div className="insights-metrics">
            <Metric label="覆盖项目数" value={String(projects.length)} />
            <Metric label="质检通过" value={String(totalPassedAudits)} />
            <Metric label="带警告入库" value={String(totalWarnedAudits)} />
            <Metric label="拦截拒收" value={String(totalRejectedAudits)} />
          </div>

          <div className="insights-panels">
            <Panel
              title="在线入库清洗与结构切分试测"
              description="实时预览纯文本与 Markdown 的结构识别、Contextual Header 增强与字符偏移回源校验。"
              actions={
                <Button size="sm" onClick={() => void handleRunPreview()}>
                  运行写入质量检测
                </Button>
              }
            >
              <div className="space-y-4">
                <Field>
                  <FieldLabel>文档标题</FieldLabel>
                  <Input
                    value={previewTitle}
                    onChange={(e) => setPreviewTitle(e.target.value)}
                    placeholder="文档标题（用于 Contextual Header）"
                  />
                </Field>
                <Field>
                  <FieldLabel>待检测正文（TXT / Markdown / 剧本）</FieldLabel>
                  <Textarea
                    rows={5}
                    value={previewText}
                    onChange={(e) => setPreviewText(e.target.value)}
                    placeholder="输入剧本、设定集或 Markdown 文本"
                  />
                </Field>
                {previewResult ? (
                  <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={statusVariant(previewResult.status)}>
                        {previewResult.status}
                      </Badge>
                      <span className="text-muted-foreground tabular-nums">
                        结构：{previewResult.detectedStructure} · 分块：
                        {previewResult.chunkCount} · P50：
                        {previewResult.charLenP50} · 标题覆盖：
                        {pct(previewResult.headingCoverage)}
                      </span>
                    </div>
                    {previewResult.failureCode ? (
                      <div className="text-destructive">
                        拦截原因：{previewResult.failureCode}
                      </div>
                    ) : null}
                    {previewResult.sampleChunks.slice(0, 2).map((c) => (
                      <div
                        key={`${c.part}-${c.startOffset}`}
                        className="rounded border border-border bg-background p-2"
                      >
                        <div className="insights-code text-muted-foreground">
                          #{c.part} [{c.startOffset}:{c.endOffset}]
                        </div>
                        <div className="mt-1 font-medium text-foreground">
                          {c.contextualHeader}
                        </div>
                        <div className="mt-0.5 text-muted-foreground">
                          {c.preview}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </Panel>

            <Panel
              title="项目知识库质量全景"
              description="按项目聚合最近入库切分指标与内容指纹复用情况。"
            >
              <div className="insights-table">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>项目 ID</TableHead>
                      <TableHead>审计次数</TableHead>
                      <TableHead>通过 / 警告</TableHead>
                      <TableHead>总分块</TableHead>
                      <TableHead>向量复用率</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {projects.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={5}
                          className="text-center text-muted-foreground"
                        >
                          暂无项目知识入库审计记录
                        </TableCell>
                      </TableRow>
                    ) : (
                      projects.map((p) => (
                        <TableRow key={p.projectId}>
                          <TableCell className="insights-code">
                            {p.projectId.slice(0, 8)}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {p.totalAudits}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {p.passedCount} / {p.warnedCount}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {p.totalChunks}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {pct(p.avgReusedVectorRatio)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </Panel>
          </div>

          <Panel
            title="入库质检明细台账"
            description="展示最近 50 条写前文本清洗、分块长度 P50/P95、碎片率与复用向量统计。"
          >
            <div className="insights-table">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>文档</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>分块</TableHead>
                    <TableHead>P50 / P95</TableHead>
                    <TableHead>碎片率</TableHead>
                    <TableHead>复用向量</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {audits.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="text-center text-muted-foreground"
                      >
                        暂无入库审计记录
                      </TableCell>
                    </TableRow>
                  ) : (
                    audits.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="font-medium">
                          {item.sourceTitle}
                        </TableCell>
                        <TableCell>{item.sourceKind}</TableCell>
                        <TableCell>
                          <Badge variant={statusVariant(item.status)}>
                            {item.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {item.chunkCount}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {item.charLenP50} / {item.charLenP95}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {pct(item.orphanChunkRatio)}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {item.reusedVectorCount}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </Panel>
        </TabsContent>

        <TabsContent value="memory" className="mt-0 space-y-5">
          <AdminHeading
            title="记忆与上下文健康"
            description="观测 L1 区间摘要压缩状态、L2 用户显式偏好以及每次 Run 的上下文 Token 装配成本。"
          />

          <div className="insights-metrics">
            <Metric
              label="L1 活跃区间摘要"
              value={String(memoryOverview?.activeSummaries ?? 0)}
            />
            <Metric
              label="L1 换版失效待清理"
              value={String(memoryOverview?.invalidatedSummaries ?? 0)}
            />
            <Metric
              label="L2 活跃显式偏好"
              value={String(memoryOverview?.activePreferences ?? 0)}
            />
            <Metric
              label="近期建议压缩 Run"
              value={String(memoryOverview?.compactionRecommendedCount ?? 0)}
            />
          </div>

          <Panel
            title="近期上下文装配观测"
            description="最近 20 次对话 Run 的模型选择、推理强度、输入 Token 预估与证据引用数。"
          >
            <div className="insights-table">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Run ID</TableHead>
                    <TableHead>模型</TableHead>
                    <TableHead>推理强度</TableHead>
                    <TableHead>预估输入 Token</TableHead>
                    <TableHead>证据引用数</TableHead>
                    <TableHead>建议压缩</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(memoryOverview?.recentManifestSamples ?? []).length ===
                  0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="text-center text-muted-foreground"
                      >
                        暂无上下文装配记录
                      </TableCell>
                    </TableRow>
                  ) : (
                    (memoryOverview?.recentManifestSamples ?? []).map(
                      (item) => (
                        <TableRow key={item.runId}>
                          <TableCell className="insights-code">
                            {item.runId.slice(0, 8)}
                          </TableCell>
                          <TableCell>{item.modelKey}</TableCell>
                          <TableCell>{item.reasoningEffort}</TableCell>
                          <TableCell className="tabular-nums">
                            {item.estimatedInputTokens}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {item.evidenceCitations}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                item.compactionRecommended
                                  ? "secondary"
                                  : "outline"
                              }
                            >
                              {item.compactionRecommended ? "是" : "否"}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ),
                    )
                  )}
                </TableBody>
              </Table>
            </div>
          </Panel>
        </TabsContent>

        <TabsContent value="evals" className="mt-0 space-y-5">
          <AdminHeading
            title="动态 Evals 评测"
            description="零静态 JSON 硬编码：数据集、用例、Rubric 与门禁阈值全部动态存储于 Agent PostgreSQL。"
          />

          <div className="insights-panels">
            <Panel
              title="动态评测集"
              description="按业务域创建并维护评测集，支持从真实生产 Run 一键捕获回归样本。"
              actions={
                <Button size="sm" onClick={() => void handleCreateDataset()}>
                  新建动态评测集
                </Button>
              }
            >
              <div className="space-y-4">
                <div className="insights-field-grid">
                  <Field>
                    <FieldLabel>标识 (slug)</FieldLabel>
                    <Input
                      placeholder="如 kb-quality"
                      value={newDatasetSlug}
                      onChange={(e) => setNewDatasetSlug(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>评测集名称</FieldLabel>
                    <Input
                      placeholder="输入中文名称"
                      value={newDatasetName}
                      onChange={(e) => setNewDatasetName(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>评测域</FieldLabel>
                    <Select
                      value={newDatasetDomain}
                      onValueChange={(v) =>
                        setNewDatasetDomain(v as EvalDatasetView["domain"])
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ingestion">ingestion</SelectItem>
                        <SelectItem value="routing">routing</SelectItem>
                        <SelectItem value="retrieval">retrieval</SelectItem>
                        <SelectItem value="hitl">hitl</SelectItem>
                        <SelectItem value="e2e">e2e</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                </div>

                <div className="insights-table">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>名称</TableHead>
                        <TableHead>域</TableHead>
                        <TableHead>用例数</TableHead>
                        <TableHead>操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {datasets.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={4}
                            className="text-center text-muted-foreground"
                          >
                            暂无动态评测集
                          </TableCell>
                        </TableRow>
                      ) : (
                        datasets.map((ds) => (
                          <TableRow key={ds.id}>
                            <TableCell className="font-medium">
                              {ds.name}
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline">{ds.domain}</Badge>
                            </TableCell>
                            <TableCell className="tabular-nums">
                              {ds.caseCount ?? 0}
                            </TableCell>
                            <TableCell>
                              <Button
                                size="sm"
                                variant={
                                  selectedDatasetId === ds.id
                                    ? "default"
                                    : "outline"
                                }
                                onClick={() => setSelectedDatasetId(ds.id)}
                              >
                                {selectedDatasetId === ds.id
                                  ? "当前选中"
                                  : "管理"}
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </div>
            </Panel>

            <Panel
              title="动态用例与评测套件配置"
              description={`已注册 ${graders.length} 个插件 Grader；阈值与用例动态入库管理。`}
            >
              <div className="space-y-4">
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      向当前评测集添加动态用例（现有 {visibleCases.length} 条）
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleCreateCase()}
                    >
                      保存用例
                    </Button>
                  </div>
                  <Field>
                    <FieldLabel>用例标题</FieldLabel>
                    <Input
                      placeholder="用例标题"
                      value={newCaseTitle}
                      onChange={(e) => setNewCaseTitle(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>输入载荷 Input (JSON)</FieldLabel>
                    <Textarea
                      rows={2}
                      placeholder='输入对象，例如 {"goal":"生成一张分镜"}'
                      value={newCaseInput}
                      onChange={(e) => setNewCaseInput(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>期望结果 Expectations (JSON)</FieldLabel>
                    <Textarea
                      rows={2}
                      placeholder='期望对象，例如 {"primaryDomain":"media_generation"}'
                      value={newCaseExpectations}
                      onChange={(e) => setNewCaseExpectations(e.target.value)}
                    />
                  </Field>
                </div>

                <div className="space-y-3 rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      创建评测套件并绑定动态门槛
                    </span>
                    <Button size="sm" onClick={() => void handleCreateSuite()}>
                      创建套件
                    </Button>
                  </div>
                  <div className="insights-field-grid">
                    <Field>
                      <FieldLabel>套件 slug</FieldLabel>
                      <Input
                        placeholder="如 kb-suite"
                        value={newSuiteSlug}
                        onChange={(e) => setNewSuiteSlug(e.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel>套件名称</FieldLabel>
                      <Input
                        placeholder="输入中文名称"
                        value={newSuiteName}
                        onChange={(e) => setNewSuiteName(e.target.value)}
                      />
                    </Field>
                  </div>
                  <div className="insights-field-grid">
                    <Field>
                      <FieldLabel>评估器 Grader</FieldLabel>
                      <Select
                        value={newSuiteGraderId}
                        onValueChange={setNewSuiteGraderId}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {graders.map((g) => (
                            <SelectItem key={g.id} value={g.id}>
                              {g.id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel>avg_score 门槛</FieldLabel>
                      <Input
                        placeholder="如 0.85"
                        value={newSuiteThreshold}
                        onChange={(e) => setNewSuiteThreshold(e.target.value)}
                      />
                    </Field>
                  </div>
                </div>
              </div>
            </Panel>
          </div>

          <Panel
            title="评测套件与运行历史"
            description="触发动态套件运行，实时校验通过率、平均得分与门槛门禁。"
          >
            <div className="space-y-5">
              <div className="flex flex-wrap gap-2">
                {suites.map((suite) => (
                  <Button
                    key={suite.id}
                    size="sm"
                    variant="outline"
                    onClick={() => void handleRunSuite(suite.slug)}
                  >
                    运行评测：{suite.name}
                  </Button>
                ))}
              </div>

              <div className="insights-table">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Run ID</TableHead>
                      <TableHead>来源</TableHead>
                      <TableHead>结论</TableHead>
                      <TableHead>通过率</TableHead>
                      <TableHead>平均分</TableHead>
                      <TableHead>门禁校验</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {evalRuns.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={6}
                          className="text-center text-muted-foreground"
                        >
                          暂无评测运行记录
                        </TableCell>
                      </TableRow>
                    ) : (
                      evalRuns.map((run) => (
                        <TableRow key={run.id}>
                          <TableCell className="insights-code">
                            {run.id.slice(0, 8)}
                          </TableCell>
                          <TableCell>{run.triggerSource}</TableCell>
                          <TableCell>
                            <Badge variant={statusVariant(run.status)}>
                              {run.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {pct(run.summaryMetrics.pass_rate ?? 0)}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {(run.summaryMetrics.avg_score ?? 0).toFixed(3)}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {run.gateResult.passed ? "通过" : "拦截"}（
                            {run.gateResult.checks?.length ?? 0} 项门槛）
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          </Panel>
        </TabsContent>

        <TabsContent value="hitl" className="mt-0 space-y-5">
          <AdminHeading
            title="HITL 中断与策略"
            description="统一管理多轮执行中断、人机确认采纳率以及全局 / 项目级 HITL 审批策略。"
          />

          <div className="insights-metrics">
            <Metric
              label="挂起等待中"
              value={String(hitlMetrics?.pending ?? 0)}
            />
            <Metric
              label="批准 / 采纳率"
              value={pct(hitlMetrics?.approvalRate ?? 0)}
            />
            <Metric
              label="改参续跑率"
              value={pct(hitlMetrics?.editRate ?? 0)}
            />
            <Metric
              label="反馈重规划率"
              value={pct(hitlMetrics?.feedbackRate ?? 0)}
            />
          </div>

          <div className="insights-panels">
            <Panel
              title="全局默认 HITL 策略"
              description={`当前已配置 ${policies.length} 条策略；Tier 2 计费与发布动作由服务端强制保护，不可自动放行。`}
              actions={
                <Button size="sm" onClick={() => void handleSaveGlobalPolicy()}>
                  保存全局策略
                </Button>
              }
            >
              <div className="insights-field-grid">
                <Field>
                  <FieldLabel>默认档位</FieldLabel>
                  <Select
                    value={policyMode}
                    onValueChange={(v) =>
                      setPolicyMode(v as HitlPolicyView["mode"])
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="strict">strict（严格审批）</SelectItem>
                      <SelectItem value="balanced">
                        balanced（平衡默认）
                      </SelectItem>
                      <SelectItem value="autonomous">
                        autonomous（高自治，仍锁 Tier 2）
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>计划审阅最小步数</FieldLabel>
                  <Input
                    value={policyMinSteps}
                    onChange={(e) => setPolicyMinSteps(e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel>中断超时（秒）</FieldLabel>
                  <Input
                    value={policyTimeoutSec}
                    onChange={(e) => setPolicyTimeoutSec(e.target.value)}
                  />
                </Field>
              </div>
            </Panel>

            <Panel
              title="HITL 中断台账"
              description="最近 50 次工具确认、计划审阅与澄清等待的人机交互记录。"
            >
              <div className="insights-table">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>类型</TableHead>
                      <TableHead>标题</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>动作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {interrupts.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={4}
                          className="text-center text-muted-foreground"
                        >
                          暂无人工介入记录
                        </TableCell>
                      </TableRow>
                    ) : (
                      interrupts.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>
                            <Badge variant="outline">{item.kind}</Badge>
                          </TableCell>
                          <TableCell className="font-medium">
                            {item.title}
                          </TableCell>
                          <TableCell>
                            <Badge variant={statusVariant(item.status)}>
                              {item.status}
                            </Badge>
                          </TableCell>
                          <TableCell>{item.resolutionAction ?? "—"}</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </Panel>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
