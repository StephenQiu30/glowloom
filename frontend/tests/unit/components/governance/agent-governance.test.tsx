import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
import { TooltipProvider } from "@/components/ui/tooltip";

const pid = "11111111-1111-4111-8111-111111111111",
  rid = "22222222-2222-4222-8222-222222222222";
const session = mockFn(() => ({
  actor: { id: "operator", platform_role: "platform_admin", revision: 1 },
  session_id: "s",
}));
const api = {
  getMemoryHealthOverview: mockFn(),
  getProjectParsingQuality: mockFn(),
  getEffectiveHitlPolicy: mockFn(),
  getHitlMetrics: mockFn(),
  listHitlInterrupts: mockFn(),
  reviewAgentRun: mockFn(),
  upsertHitlPolicy: mockFn(),
  listEvalDatasets: mockFn(),
  listEvalCases: mockFn(),
  listEvalSuites: mockFn(),
  listEvalRuns: mockFn(),
  listRegisteredGraders: mockFn(),
  getEvalRun: mockFn(),
  runEvalSuite: mockFn(),
  captureEvalRun: mockFn(),
};
jest.doMock("@/api/agentGovernance", () => api);
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: session,
}));
const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { AgentGovernanceConsole } =
  require("@/app/admin/agent-governance/agent-governance-console") as typeof import("@/app/admin/agent-governance/agent-governance-console");
afterEach(() => {
  cleanup();
  resetTestMocks();
});
function page() {
  return render(
    <TooltipProvider>
      <AgentGovernanceConsole />
    </TooltipProvider>,
  );
}
function switchTab(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}
function input(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function applyScope(label: string, value: string) {
  click(label);
  fireEvent.change(screen.getByRole("textbox", { name: label }), {
    target: { value },
  });
  click("应用");
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("does not mount readers for ordinary project members", () => {
  session.mockReturnValueOnce({
    actor: { id: "creator", platform_role: "user", revision: 1 },
    session_id: "s",
  });
  page();
  expect(screen.getByText("暂无访问权限")).toBeTruthy();
  expect(screen.queryByRole("tab")).toBeNull();
  for (const read of Object.values(api)) expect(read).not.toHaveBeenCalled();
});

it("separates project head quality and global memory, clearing stale counts on a project switch", async () => {
  api.getProjectParsingQuality.mockResolvedValue({
    projectId: pid,
    versionId: "v",
    revision: 3,
    scenes: 12,
    failedImports: 1,
    partialImports: 0,
    failureCounts: { source_extraction_failed: 1 },
    candidates: 2,
    confirmed: 4,
    unprocessed: 0,
    unassignedLines: 4,
    unboundSpeakers: 6,
  });
  api.getMemoryHealthOverview.mockResolvedValue({
    activeSummaries: 25,
    invalidatedSummaries: 2,
    actorScopedPreferences: 4,
    projectScopedPreferences: 5,
    compactionRecommendedCount: 1,
    recentManifests: 0,
    recentManifestSamples: [],
  });
  page();
  expect(screen.getAllByRole("tab")).toHaveLength(4);
  applyScope("项目 ID", pid);
  await screen.findByText("草稿修订 3");
  expect(screen.getByText("原文提取失败 · 1")).toBeTruthy();
  expect(api.getProjectParsingQuality).toHaveBeenCalledWith({ pid });
  applyScope("项目 ID", rid);
  expect(screen.queryByText("草稿修订 3")).toBeNull();
  switchTab("记忆与上下文");
  await screen.findByText("有效摘要");
  expect(screen.getByText("25")).toBeTruthy();
});
it("retains inherited tool constraints, creates a project-specific policy and never authorizes payment", async () => {
  api.getHitlMetrics.mockResolvedValue({
    total: 1,
    pending: 1,
    approvalRate: 0,
    editRate: 0,
    feedbackRate: 0,
  });
  api.getEffectiveHitlPolicy.mockResolvedValue({
    id: "global",
    scopeType: "global",
    mode: "balanced",
    updatedAt: new Date().toISOString(),
    forceInterruptToolNames: ["canvas_get"],
    autoApproveToolNames: [],
    requirePlanReviewMinSteps: 3,
    interruptTimeoutSec: 300,
  });
  api.listHitlInterrupts.mockResolvedValue({ items: [] });
  api.reviewAgentRun.mockResolvedValue({
    runId: rid,
    decisions: [
      {
        id: "decision",
        action: "approve",
        delivery: "applied",
        confirmation: "failed",
        revision: 2,
        executionRevision: 3,
      },
    ],
  });
  api.upsertHitlPolicy.mockResolvedValue({});
  page();
  switchTab("HITL 与策略");
  await screen.findByText("全局默认策略");
  applyScope("项目 ID", pid);
  applyScope("运行 ID", rid);
  await screen.findByText("确认失败");
  await screen.findByText("项目策略");
  expect(screen.queryByRole("button", { name: "批准" })).toBeNull();
  expect(screen.getByText("暂无可核对的账务记录")).toBeTruthy();
  input("模式", "strict");
  click("保存策略");
  await waitFor(() =>
    expect(api.upsertHitlPolicy).toHaveBeenCalledWith({
      scopeId: pid,
      scopeType: "project",
      expectedUpdatedAt: null,
      mode: "strict",
      autoApproveToolNames: [],
      forceInterruptToolNames: ["canvas_get"],
      requirePlanReviewMinSteps: 3,
      interruptTimeoutSec: 300,
    }),
  );
});
it("keeps unreviewed samples off the evaluation path and shows changed revisions without a fake delta", async () => {
  api.listEvalDatasets.mockResolvedValue({
    items: [{ id: "ds", name: "回归", active: true }],
  });
  api.listEvalSuites.mockResolvedValue({
    items: [{ id: "s", datasetId: "ds", name: "合法引用", active: true }],
  });
  api.listEvalCases.mockResolvedValue({
    items: [
      {
        id: "x",
        title: "取消记录",
        sourceType: "captured_from_run",
        active: false,
        version: 1,
      },
    ],
  });
  api.listRegisteredGraders.mockResolvedValue({ items: [] });
  const run = {
    id: "r",
    suiteId: "s",
    status: "failed",
    createdAt: new Date().toISOString(),
    summaryMetrics: { avg_score: 0, pass_rate: 0 },
    gateResult: {
      checks: [],
      diff: [{ caseId: "x", candidateScore: 0, status: "changed" }],
    },
  };
  api.listEvalRuns.mockResolvedValue({ items: [run] });
  api.getEvalRun.mockResolvedValue({ run, results: [] });
  page();
  switchTab("动态 Evals");
  await screen.findByText("待审核");
  click("开始评测");
  expect(api.runEvalSuite).not.toHaveBeenCalled();
  click("查看详情");
  await screen.findByText("用例已换版");
  expect(api.getEvalRun).toHaveBeenCalledWith({ id: "r" });
});
