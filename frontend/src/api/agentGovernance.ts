/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

export interface KnowledgeProjectSummary {
  projectId: string;
  orgId: string;
  totalAudits: number;
  distinctSources: number;
  passedCount: number;
  warnedCount: number;
  rejectedCount: number;
  failedCount: number;
  totalChunks: number;
  avgOrphanRatio: number;
  avgDuplicateRatio: number;
  avgHeadingCoverage: number;
  avgReusedVectorRatio: number;
  latestGeneration?: string;
  latestIndexMode: "lexical" | "semantic";
  lastAuditedAt: string;
}

export interface KnowledgeAuditWarning {
  code: string;
  message: string;
  chunkIndices?: number[];
}

export interface KnowledgeSampleChunk {
  part: number;
  startOffset: number;
  endOffset: number;
  headingPath: string[];
  contextualHeader: string;
  preview: string;
  isDuplicate: boolean;
  isOrphan: boolean;
}

export interface KnowledgeIngestionAudit {
  id: string;
  orgId: string;
  projectId: string;
  sourceId: string;
  sourceKind: "script" | "text_document" | "canvas_note";
  sourceTitle: string;
  sourceVersion: string;
  generation?: string;
  indexMode: "lexical" | "semantic";
  status: "passed" | "warned" | "rejected" | "failed";
  failureCode?: string;
  parserVersion: string;
  chunkCount: number;
  totalChars: number;
  charLenP50: number;
  charLenP95: number;
  orphanChunkCount: number;
  orphanChunkRatio: number;
  duplicateChunkCount: number;
  duplicateRatio: number;
  headingCoverage: number;
  entityCount: number;
  reusedVectorCount: number;
  reusedVectorRatio: number;
  durationMs: number;
  warnings: KnowledgeAuditWarning[];
  sampleChunks: KnowledgeSampleChunk[];
  createdAt: string;
}

export interface MemoryHealthOverview {
  activeSummaries: number;
  invalidatedSummaries: number;
  activePreferences: number;
  projectScopedPreferences: number;
  actorScopedPreferences: number;
  recentManifests: number;
  compactionRecommendedCount: number;
  recentManifestSamples: Array<{
    runId: string;
    sessionId: string;
    modelKey: string;
    reasoningEffort: string;
    estimatedInputTokens: number;
    compactionRecommended: boolean;
    evidenceCitations: number;
    createdAt: string;
  }>;
}

export interface RegisteredGraderInfo {
  id: string;
  description: string;
}

export interface EvalDatasetView {
  id: string;
  slug: string;
  name: string;
  description: string;
  domain: "ingestion" | "routing" | "retrieval" | "hitl" | "e2e";
  active: boolean;
  version: number;
  caseCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface EvalCaseView {
  id: string;
  datasetId: string;
  title: string;
  tags: string[];
  sourceType: "manual" | "captured_from_run";
  sourceRunId?: string;
  input: Record<string, unknown>;
  expectations: Record<string, unknown>;
  rubric: Record<string, unknown>;
  active: boolean;
  version: number;
  createdAt: string;
}

export interface EvalSuiteView {
  id: string;
  slug: string;
  name: string;
  description: string;
  datasetId: string;
  graders: Array<{ id: string; weight: number }>;
  thresholds: Record<string, number>;
  baselineRunId?: string;
  active: boolean;
  createdAt: string;
}

export interface EvalRunView {
  id: string;
  suiteId: string;
  triggerSource: "admin_manual" | "ci_api" | "scheduled";
  status: "queued" | "running" | "passed" | "failed" | "error";
  summaryMetrics: Record<string, number>;
  gateResult: {
    passed: boolean;
    checks: Array<{
      metric: string;
      actual: number;
      threshold: number;
      operator: ">=" | "<=";
      passed: boolean;
    }>;
    diff?: Array<{
      caseId: string;
      baselineScore?: number;
      candidateScore: number;
      delta: number;
      status: "improved" | "regressed" | "unchanged" | "new";
    }>;
    abortReason?: string;
  };
  createdAt: string;
  finishedAt?: string;
}

export interface HitlMetricsView {
  total: number;
  pending: number;
  resolved: number;
  expired: number;
  cancelled: number;
  byKind: Record<string, number>;
  byResolutionAction: Record<string, number>;
  approvalRate: number;
  editRate: number;
  feedbackRate: number;
  avgWaitMs: number;
}

export interface HitlInterruptView {
  id: string;
  runId: string;
  sessionId: string;
  projectId: string;
  kind:
    "clarification" | "plan_review" | "action_approval" | "checkpoint_handoff";
  status: "pending" | "resolved" | "expired" | "cancelled";
  title: string;
  summary: string;
  allowedActions: Array<
    "approve" | "edit" | "provide_input" | "reject_with_feedback" | "cancel"
  >;
  resolutionAction?: string;
  expiresAt: string;
  createdAt: string;
}

export interface HitlPolicyView {
  id: string;
  scopeType: "global" | "project" | "session";
  scopeId: string;
  mode: "strict" | "balanced" | "autonomous";
  requirePlanReviewMinSteps: number;
  autoApproveToolNames: string[];
  forceInterruptToolNames: string[];
  interruptTimeoutSec: number;
  updatedAt: string;
}

const BASE = "/api/platform/agent-governance";

export function listKnowledgeProjects(options?: RequestOptions) {
  return request<{ items: KnowledgeProjectSummary[] }>(
    `${BASE}/knowledge/projects`,
    { method: "GET", ...(options || {}) },
  );
}

export function listKnowledgeAudits(
  params?: { projectId?: string; status?: string; limit?: number },
  options?: RequestOptions,
) {
  return request<{ items: KnowledgeIngestionAudit[] }>(
    `${BASE}/knowledge/audits`,
    { method: "GET", params, ...(options || {}) },
  );
}

export function previewKnowledgeAudit(
  data: {
    sourceTitle: string;
    sourceKind?: "script" | "text_document" | "canvas_note";
    text: string;
    persist?: boolean;
  },
  options?: RequestOptions,
) {
  return request<{
    report: {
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
      warnings: KnowledgeAuditWarning[];
      sampleChunks: KnowledgeSampleChunk[];
    };
  }>(`${BASE}/knowledge/audit-preview`, {
    method: "POST",
    data,
    ...(options || {}),
  });
}

export function getMemoryHealthOverview(
  params?: { projectId?: string },
  options?: RequestOptions,
) {
  return request<MemoryHealthOverview>(`${BASE}/memory/overview`, {
    method: "GET",
    params,
    ...(options || {}),
  });
}

export function listRegisteredGraders(options?: RequestOptions) {
  return request<{ items: RegisteredGraderInfo[] }>(`${BASE}/evals/graders`, {
    method: "GET",
    ...(options || {}),
  });
}

export function listEvalDatasets(options?: RequestOptions) {
  return request<{ items: EvalDatasetView[] }>(`${BASE}/evals/datasets`, {
    method: "GET",
    ...(options || {}),
  });
}

export function createEvalDataset(
  data: {
    slug: string;
    name: string;
    description?: string;
    domain: EvalDatasetView["domain"];
  },
  options?: RequestOptions,
) {
  return request<EvalDatasetView>(`${BASE}/evals/datasets`, {
    method: "POST",
    data,
    ...(options || {}),
  });
}

export function listEvalCases(datasetId: string, options?: RequestOptions) {
  return request<{ items: EvalCaseView[] }>(
    `${BASE}/evals/datasets/${encodeURIComponent(datasetId)}/cases`,
    { method: "GET", ...(options || {}) },
  );
}

export function createEvalCase(
  data: {
    datasetId: string;
    title: string;
    tags?: string[];
    input: Record<string, unknown>;
    expectations: Record<string, unknown>;
    rubric?: Record<string, unknown>;
  },
  options?: RequestOptions,
) {
  return request<EvalCaseView>(`${BASE}/evals/cases`, {
    method: "POST",
    data,
    ...(options || {}),
  });
}

export function listEvalSuites(options?: RequestOptions) {
  return request<{ items: EvalSuiteView[] }>(`${BASE}/evals/suites`, {
    method: "GET",
    ...(options || {}),
  });
}

export function createEvalSuite(
  data: {
    slug: string;
    name: string;
    description?: string;
    datasetId: string;
    graders: Array<{ id: string; weight: number }>;
    thresholds: Record<string, number>;
  },
  options?: RequestOptions,
) {
  return request<EvalSuiteView>(`${BASE}/evals/suites`, {
    method: "POST",
    data,
    ...(options || {}),
  });
}

export function runEvalSuite(idOrSlug: string, options?: RequestOptions) {
  return request<EvalRunView>(
    `${BASE}/evals/suites/${encodeURIComponent(idOrSlug)}/run`,
    {
      method: "POST",
      data: { triggerSource: "admin_manual" },
      ...(options || {}),
    },
  );
}

export function listEvalRuns(
  params?: { suiteId?: string; limit?: number },
  options?: RequestOptions,
) {
  return request<{ items: EvalRunView[] }>(`${BASE}/evals/runs`, {
    method: "GET",
    params,
    ...(options || {}),
  });
}

export function getHitlMetrics(options?: RequestOptions) {
  return request<HitlMetricsView>(`${BASE}/hitl/metrics`, {
    method: "GET",
    ...(options || {}),
  });
}

export function listHitlInterrupts(
  params?: { status?: string; kind?: string; limit?: number },
  options?: RequestOptions,
) {
  return request<{ items: HitlInterruptView[] }>(`${BASE}/hitl/interrupts`, {
    method: "GET",
    params,
    ...(options || {}),
  });
}

export function listHitlPolicies(options?: RequestOptions) {
  return request<{ items: HitlPolicyView[] }>(`${BASE}/hitl/policies`, {
    method: "GET",
    ...(options || {}),
  });
}

export function upsertHitlPolicy(
  data: {
    scopeType: "global" | "project" | "session";
    scopeId: string;
    mode: "strict" | "balanced" | "autonomous";
    requirePlanReviewMinSteps: number;
    autoApproveToolNames: string[];
    forceInterruptToolNames: string[];
    interruptTimeoutSec: number;
  },
  options?: RequestOptions,
) {
  return request<HitlPolicyView>(`${BASE}/hitl/policies`, {
    method: "PUT",
    data,
    ...(options || {}),
  });
}
