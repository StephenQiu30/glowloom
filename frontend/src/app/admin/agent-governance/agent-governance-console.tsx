"use client";

import { useCallback, useEffect, useState } from "react";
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
import { toast } from "@/components/feedback/notification";
import {
  AdminHeaderTitle,
  AdminHeading,
  AdminWorkspace,
} from "@/components/governance/admin-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

function percentText(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

function statusBadgeVariant(
  status: string,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "passed" || status === "resolved") return "default";
  if (status === "warned" || status === "pending" || status === "running") {
    return "secondary";
  }
  if (status === "rejected" || status === "failed" || status === "error") {
    return "destructive";
  }
  return "outline";
}

export function AgentGovernanceConsole() {
  const [activeTab, setActiveTab] = useState("knowledge");
  const [loading, setLoading] = useState(false);

  // Tab 1: Knowledge Base & Ingestion Quality
  const [projects, setProjects] = useState<KnowledgeProjectSummary[]>([]);
  const [audits, setAudits] = useState<KnowledgeIngestionAudit[]>([]);
  const [selectedAudit, setSelectedAudit] =
    useState<KnowledgeIngestionAudit | null>(null);
  const [previewTitle, setPreviewTitle] = useState("未命名设定文档");
  const [previewText, setPreviewText] = useState("");
  const [previewResult, setPreviewResult] = useState<{
    status: string;
    detectedStructure: string;
    chunkCount: number;
    orphanChunkRatio: number;
    duplicateRatio: number;
    headingCoverage: number;
    failureCode?: string;
    sampleChunks: KnowledgeSampleChunk[];
  } | null>(null);

  // Tab 2: Memory & Context
  const [memoryOverview, setMemoryOverview] =
    useState<MemoryHealthOverview | null>(null);

  // Tab 3: Dynamic Evals (Zero Hardcoded JSON)
  const [graders, setGraders] = useState<RegisteredGraderInfo[]>([]);
  const [datasets, setDatasets] = useState<EvalDatasetView[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState("");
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
  }, [applyGovernanceSnapshot, fetchGovernanceSnapshot]);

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
      const inputObj = JSON.parse(newCaseInput || "{}") as Record<
        string,
        unknown
      >;
      const expObj = JSON.parse(newCaseExpectations || "{}") as Record<
        string,
        unknown
      >;
      await createEvalCase({
        datasetId: selectedDatasetId,
        title: newCaseTitle.trim(),
        input: inputObj,
        expectations: expObj,
      });
      setNewCaseTitle("");
      const refreshed = await listEvalCases(selectedDatasetId);
      setCases(refreshed.items ?? []);
      toast.success("已新增动态评测用例");
    } catch {
      toast.error("创建用例失败，请检查输入参数格式");
    }
  };

  const handleCreateSuite = async () => {
    if (!selectedDatasetId || !newSuiteSlug.trim() || !newSuiteName.trim()) {
      toast.warning("请填写套件标识、名称并选择评测集");
      return;
    }
    const minScore = Number(newSuiteThreshold);
    try {
      await createEvalSuite({
        slug: newSuiteSlug.trim(),
        name: newSuiteName.trim(),
        datasetId: selectedDatasetId,
        graders: [{ id: newSuiteGraderId, weight: 1 }],
        thresholds: Number.isFinite(minScore) ? { avg_score: minScore } : {},
      });
      setNewSuiteSlug("");
      setNewSuiteName("");
      toast.success("已创建动态评测套件");
      await refreshAll();
    } catch {
      toast.error("创建评测套件失败");
    }
  };

  const handleRunSuite = async (slug: string) => {
    try {
      const run = await runEvalSuite(slug);
      toast.success(
        `评测完成：${run.status === "passed" ? "通过门禁" : "未通过门禁"}`,
      );
      await refreshAll();
    } catch {
      toast.error("触发评测套件失败");
    }
  };

  const handleSaveGlobalPolicy = async () => {
    try {
      await upsertHitlPolicy({
        scopeType: "global",
        scopeId: "default",
        mode: policyMode,
        requirePlanReviewMinSteps: Math.max(1, Number(policyMinSteps) || 3),
        autoApproveToolNames: [],
        forceInterruptToolNames: [],
        interruptTimeoutSec: Math.max(60, Number(policyTimeoutSec) || 1800),
      });
      toast.success("已更新全局 HITL 默认策略");
      await refreshAll();
    } catch {
      toast.error("保存 HITL 策略失败");
    }
  };

  return (
    <AdminWorkspace>
      <AdminHeaderTitle title="Agent 治理" />
      <AdminHeading
        title="Agent 知识库、动态 Evals 与 HITL 治理中心"
        description="由 Agent 服务独立自治提供：查看各项目知识库写入质量（无 PDF/OCR）、记忆健康度、零硬编码动态评测与人工介入态势。"
      >
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void refreshAll()}
        >
          {loading ? "刷新中..." : "刷新数据"}
        </Button>
      </AdminHeading>

      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        className="space-y-4"
      >
        <TabsList>
          <TabsTrigger value="knowledge">知识库与入库质量</TabsTrigger>
          <TabsTrigger value="memory">记忆与上下文健康</TabsTrigger>
          <TabsTrigger value="evals">动态 Evals 评测</TabsTrigger>
          <TabsTrigger value="hitl">HITL 中断与策略</TabsTrigger>
        </TabsList>

        <TabsContent value="knowledge" className="space-y-4">
          <div className="grid gap-4 md:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>已纳管项目数</CardDescription>
                <CardTitle className="text-2xl">{projects.length}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>近期入库质检批次</CardDescription>
                <CardTitle className="text-2xl">{audits.length}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>告警批次</CardDescription>
                <CardTitle className="text-2xl">
                  {audits.filter((a) => a.status === "warned").length}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>拦截/失败批次</CardDescription>
                <CardTitle className="text-2xl">
                  {
                    audits.filter(
                      (a) => a.status === "rejected" || a.status === "failed",
                    ).length
                  }
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">项目知识库质量全景</CardTitle>
              <CardDescription>
                汇总各项目文档/剧本的入库分片数、碎片率、重复率、结构头覆盖率与跨版本向量复用率。
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>项目 ID</TableHead>
                    <TableHead>源数量</TableHead>
                    <TableHead>模式</TableHead>
                    <TableHead>总分片</TableHead>
                    <TableHead>通过 / 告警 / 拦截</TableHead>
                    <TableHead>平均头覆盖</TableHead>
                    <TableHead>平均碎片 / 重复</TableHead>
                    <TableHead>向量复用</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {projects.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={8}
                        className="text-center text-muted-foreground"
                      >
                        暂无项目入库质检记录
                      </TableCell>
                    </TableRow>
                  ) : (
                    projects.map((p) => (
                      <TableRow key={p.projectId}>
                        <TableCell className="font-mono text-xs">
                          {p.projectId.slice(0, 8)}
                        </TableCell>
                        <TableCell>{p.distinctSources}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{p.latestIndexMode}</Badge>
                        </TableCell>
                        <TableCell>{p.totalChunks}</TableCell>
                        <TableCell>
                          {p.passedCount} / {p.warnedCount} /{" "}
                          {p.rejectedCount + p.failedCount}
                        </TableCell>
                        <TableCell>
                          {percentText(p.avgHeadingCoverage)}
                        </TableCell>
                        <TableCell>
                          {percentText(p.avgOrphanRatio)} /{" "}
                          {percentText(p.avgDuplicateRatio)}
                        </TableCell>
                        <TableCell>
                          {percentText(p.avgReusedVectorRatio)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">入库质检明细台账</CardTitle>
              <CardDescription>
                点击「查看分片」可检查 Contextual Header 上下文头与精确偏移。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>源标题</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>分片数</TableHead>
                    <TableHead>P50 / P95 长度</TableHead>
                    <TableHead>告警数</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {audits.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="text-center text-muted-foreground"
                      >
                        暂无入库台账记录
                      </TableCell>
                    </TableRow>
                  ) : (
                    audits.map((audit) => (
                      <TableRow key={audit.id}>
                        <TableCell className="font-medium">
                          {audit.sourceTitle}
                        </TableCell>
                        <TableCell>{audit.sourceKind}</TableCell>
                        <TableCell>
                          <Badge variant={statusBadgeVariant(audit.status)}>
                            {audit.status}
                          </Badge>
                        </TableCell>
                        <TableCell>{audit.chunkCount}</TableCell>
                        <TableCell>
                          {audit.charLenP50} / {audit.charLenP95}
                        </TableCell>
                        <TableCell>{audit.warnings.length}</TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedAudit(audit)}
                          >
                            查看分片
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>

              {selectedAudit && (
                <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-medium text-foreground">
                      质检详情：{selectedAudit.sourceTitle}（
                      {selectedAudit.parserVersion}）
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelectedAudit(null)}
                    >
                      收起
                    </Button>
                  </div>
                  {selectedAudit.warnings.map((w, idx) => (
                    <div key={idx} className="text-xs text-destructive">
                      [{w.code}] {w.message}
                    </div>
                  ))}
                  <div className="grid gap-2 md:grid-cols-2">
                    {selectedAudit.sampleChunks.map((chunk) => (
                      <div
                        key={chunk.part}
                        className="rounded border border-border bg-card p-2 text-xs"
                      >
                        <div className="font-medium text-primary">
                          #{chunk.part} [{chunk.startOffset}..{chunk.endOffset}]{" "}
                          {chunk.contextualHeader}
                        </div>
                        <p className="mt-1 text-muted-foreground">
                          {chunk.preview}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                在线入库清洗与结构切分试测（TXT / Markdown / 剧本）
              </CardTitle>
              <CardDescription>
                在正式发布前预览清洗门禁、结构感知切分与 Contextual Header
                效果。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="preview-title">文档标题</Label>
                <Input
                  id="preview-title"
                  value={previewTitle}
                  onChange={(e) => setPreviewTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="preview-text">文档正文</Label>
                <Textarea
                  id="preview-text"
                  rows={4}
                  value={previewText}
                  placeholder="粘贴 Markdown、纯文本或剧本正文..."
                  onChange={(e) => setPreviewText(e.target.value)}
                />
              </div>
              <Button size="sm" onClick={() => void handleRunPreview()}>
                运行写入质量检测
              </Button>
              {previewResult && (
                <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={statusBadgeVariant(previewResult.status)}>
                      {previewResult.status}
                    </Badge>
                    <span>结构：{previewResult.detectedStructure}</span>
                    <span>分片数：{previewResult.chunkCount}</span>
                    <span>
                      头覆盖：{percentText(previewResult.headingCoverage)}
                    </span>
                    <span>
                      碎片率：{percentText(previewResult.orphanChunkRatio)}
                    </span>
                    <span>
                      重复率：{percentText(previewResult.duplicateRatio)}
                    </span>
                  </div>
                  {previewResult.sampleChunks.map((chunk) => (
                    <div
                      key={chunk.part}
                      className="rounded border border-border bg-card p-2"
                    >
                      <div className="font-medium text-primary">
                        #{chunk.part} [{chunk.startOffset}..{chunk.endOffset}]{" "}
                        {chunk.contextualHeader}
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        {chunk.preview}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="memory" className="space-y-4">
          <div className="grid gap-4 md:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>L1 活跃区间摘要</CardDescription>
                <CardTitle className="text-2xl">
                  {memoryOverview?.activeSummaries ?? 0}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>L1 换版失效待清理</CardDescription>
                <CardTitle className="text-2xl">
                  {memoryOverview?.invalidatedSummaries ?? 0}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>L2 活跃显式偏好</CardDescription>
                <CardTitle className="text-2xl">
                  {memoryOverview?.activePreferences ?? 0}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>近期建议压缩 Run</CardDescription>
                <CardTitle className="text-2xl">
                  {memoryOverview?.compactionRecommendedCount ?? 0}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">近期上下文装配观测</CardTitle>
              <CardDescription>
                仅展示脱敏统计指标与证据引用计数，不暴露私密对话正文。
              </CardDescription>
            </CardHeader>
            <CardContent>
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
                          <TableCell className="font-mono text-xs">
                            {item.runId.slice(0, 8)}
                          </TableCell>
                          <TableCell>{item.modelKey}</TableCell>
                          <TableCell>{item.reasoningEffort}</TableCell>
                          <TableCell>{item.estimatedInputTokens}</TableCell>
                          <TableCell>{item.evidenceCitations}</TableCell>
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
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="evals" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  动态评测集（零 JSON 硬编码）
                </CardTitle>
                <CardDescription>
                  所有数据集、用例、Rubric 与门槛均动态存储于 Agent 数据库。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-3">
                  <Input
                    placeholder="slug 如 kb-quality"
                    value={newDatasetSlug}
                    onChange={(e) => setNewDatasetSlug(e.target.value)}
                  />
                  <Input
                    placeholder="评测集名称"
                    value={newDatasetName}
                    onChange={(e) => setNewDatasetName(e.target.value)}
                  />
                  <Select
                    value={newDatasetDomain}
                    onValueChange={(v) =>
                      setNewDatasetDomain(v as EvalDatasetView["domain"])
                    }
                  >
                    <SelectTrigger>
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
                </div>
                <Button size="sm" onClick={() => void handleCreateDataset()}>
                  新建动态评测集
                </Button>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称</TableHead>
                      <TableHead>域</TableHead>
                      <TableHead>用例数</TableHead>
                      <TableHead>选择</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {datasets.map((ds) => (
                      <TableRow key={ds.id}>
                        <TableCell className="font-medium">{ds.name}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{ds.domain}</Badge>
                        </TableCell>
                        <TableCell>{ds.caseCount ?? 0}</TableCell>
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
                            {selectedDatasetId === ds.id ? "当前选中" : "管理"}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  动态用例与评测套件配置
                </CardTitle>
                <CardDescription>
                  已注册 {graders.length} 个插件
                  Grader；阈值与用例动态入库管理。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-2 rounded-md border border-border p-3">
                  <div className="text-xs font-medium text-foreground">
                    向当前评测集添加动态用例（现有 {visibleCases.length} 条）
                  </div>
                  <Input
                    placeholder="用例标题"
                    value={newCaseTitle}
                    onChange={(e) => setNewCaseTitle(e.target.value)}
                  />
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      输入载荷 Input (JSON)
                    </Label>
                    <Textarea
                      rows={2}
                      placeholder='输入对象，例如 {"goal":"生成一张分镜"}'
                      value={newCaseInput}
                      onChange={(e) => setNewCaseInput(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      期望结果 Expectations (JSON)
                    </Label>
                    <Textarea
                      rows={2}
                      placeholder='期望对象，例如 {"primaryDomain":"media_generation"}'
                      value={newCaseExpectations}
                      onChange={(e) => setNewCaseExpectations(e.target.value)}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleCreateCase()}
                  >
                    保存用例
                  </Button>
                </div>

                <div className="space-y-2 rounded-md border border-border p-3">
                  <div className="text-xs font-medium text-foreground">
                    创建评测套件并绑定动态门槛
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      placeholder="套件 slug"
                      value={newSuiteSlug}
                      onChange={(e) => setNewSuiteSlug(e.target.value)}
                    />
                    <Input
                      placeholder="套件名称"
                      value={newSuiteName}
                      onChange={(e) => setNewSuiteName(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Select
                      value={newSuiteGraderId}
                      onValueChange={setNewSuiteGraderId}
                    >
                      <SelectTrigger>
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
                    <Input
                      placeholder="avg_score 门槛 (如 0.85)"
                      value={newSuiteThreshold}
                      onChange={(e) => setNewSuiteThreshold(e.target.value)}
                    />
                  </div>
                  <Button size="sm" onClick={() => void handleCreateSuite()}>
                    创建套件
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">评测套件与运行历史</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>套件</TableHead>
                    <TableHead>Grader</TableHead>
                    <TableHead>动态门槛</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {suites.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="text-center text-muted-foreground"
                      >
                        尚未创建动态评测套件
                      </TableCell>
                    </TableRow>
                  ) : (
                    suites.map((suite) => (
                      <TableRow key={suite.id}>
                        <TableCell className="font-medium">
                          {suite.name} ({suite.slug})
                        </TableCell>
                        <TableCell>
                          {suite.graders.map((g) => g.id).join(", ")}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {JSON.stringify(suite.thresholds)}
                        </TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            onClick={() => void handleRunSuite(suite.slug)}
                          >
                            运行评测
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>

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
                  {evalRuns.map((run) => (
                    <TableRow key={run.id}>
                      <TableCell className="font-mono text-xs">
                        {run.id.slice(0, 8)}
                      </TableCell>
                      <TableCell>{run.triggerSource}</TableCell>
                      <TableCell>
                        <Badge variant={statusBadgeVariant(run.status)}>
                          {run.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {percentText(run.summaryMetrics.pass_rate ?? 0)}
                      </TableCell>
                      <TableCell>
                        {(run.summaryMetrics.avg_score ?? 0).toFixed(3)}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {run.gateResult.checks.length} 项门槛
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hitl" className="space-y-4">
          <div className="grid gap-4 md:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>挂起等待中</CardDescription>
                <CardTitle className="text-2xl">
                  {hitlMetrics?.pending ?? 0}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>批准 / 采纳率</CardDescription>
                <CardTitle className="text-2xl">
                  {percentText(hitlMetrics?.approvalRate ?? 0)}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>改参续跑率</CardDescription>
                <CardTitle className="text-2xl">
                  {percentText(hitlMetrics?.editRate ?? 0)}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>反馈重规划率</CardDescription>
                <CardTitle className="text-2xl">
                  {percentText(hitlMetrics?.feedbackRate ?? 0)}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">全局默认 HITL 策略</CardTitle>
              <CardDescription>
                Tier
                2（计费与不可逆删除）硬护栏在任何档位下均不可绕过。当前已配置{" "}
                {policies.length} 条策略。
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-4">
              <div className="space-y-1.5">
                <Label>默认档位</Label>
                <Select
                  value={policyMode}
                  onValueChange={(v) =>
                    setPolicyMode(v as HitlPolicyView["mode"])
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="strict">strict（严格确认）</SelectItem>
                    <SelectItem value="balanced">
                      balanced（平衡默认）
                    </SelectItem>
                    <SelectItem value="autonomous">
                      autonomous（自用挂机，保留计费护栏）
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hitl-min-steps">计划审阅最小步数</Label>
                <Input
                  id="hitl-min-steps"
                  type="number"
                  value={policyMinSteps}
                  onChange={(e) => setPolicyMinSteps(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hitl-timeout">中断超时（秒）</Label>
                <Input
                  id="hitl-timeout"
                  type="number"
                  value={policyTimeoutSec}
                  onChange={(e) => setPolicyTimeoutSec(e.target.value)}
                />
              </div>
              <div className="flex items-end">
                <Button onClick={() => void handleSaveGlobalPolicy()}>
                  保存全局策略
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">HITL 中断台账</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>类型</TableHead>
                    <TableHead>标题</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>处置动作</TableHead>
                    <TableHead>Run ID</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {interrupts.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={5}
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
                          <Badge variant={statusBadgeVariant(item.status)}>
                            {item.status}
                          </Badge>
                        </TableCell>
                        <TableCell>{item.resolutionAction ?? "—"}</TableCell>
                        <TableCell className="font-mono text-xs">
                          {item.runId.slice(0, 8)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </AdminWorkspace>
  );
}
