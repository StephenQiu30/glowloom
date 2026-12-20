// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 从失败或取消的运行采集脱敏样本 POST /api/platform/agent-governance/evals/capture-run/${param0} */
export async function captureEvalRun(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.captureEvalRunParams,
  body: API.CaptureEvalSampleInput,
  options?: RequestOptions,
) {
  const { runId: param0, ...queryParams } = params;
  return request<API.EvalCaseView>(
    `/api/platform/agent-governance/evals/capture-run/${param0}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      params: {
        ...queryParams,
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 创建评估用例 POST /api/platform/agent-governance/evals/cases */
export async function createEvalCase(
  body: API.CreateEvalCaseInput,
  options?: RequestOptions,
) {
  return request<API.EvalCaseView>(
    "/api/platform/agent-governance/evals/cases",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 删除未引用评测用例 DELETE /api/platform/agent-governance/evals/cases/${param0} */
export async function deleteEvalCase(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteEvalCaseParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.DeleteEvalItemResult>(
    `/api/platform/agent-governance/evals/cases/${param0}`,
    {
      method: "DELETE",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 更新评测用例 PATCH /api/platform/agent-governance/evals/cases/${param0} */
export async function updateEvalCase(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateEvalCaseParams,
  body: API.UpdateEvalCaseInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.EvalCaseView>(
    `/api/platform/agent-governance/evals/cases/${param0}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      params: { ...queryParams },
      data: body,
      ...(options || {}),
    },
  );
}

/** 查询评估数据集 GET /api/platform/agent-governance/evals/datasets */
export async function listEvalDatasets(options?: RequestOptions) {
  return request<API.ListEvalDatasetsResult>(
    "/api/platform/agent-governance/evals/datasets",
    {
      method: "GET",
      ...(options || {}),
    },
  );
}

/** 创建评估数据集 POST /api/platform/agent-governance/evals/datasets */
export async function createEvalDataset(
  body: API.CreateEvalDatasetInput,
  options?: RequestOptions,
) {
  return request<API.EvalDatasetView>(
    "/api/platform/agent-governance/evals/datasets",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 删除未引用评测数据集 DELETE /api/platform/agent-governance/evals/datasets/${param0} */
export async function deleteEvalDataset(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteEvalDatasetParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.DeleteEvalItemResult>(
    `/api/platform/agent-governance/evals/datasets/${param0}`,
    {
      method: "DELETE",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 更新评测数据集 PATCH /api/platform/agent-governance/evals/datasets/${param0} */
export async function updateEvalDataset(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateEvalDatasetParams,
  body: API.UpdateEvalDatasetInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.EvalDatasetView>(
    `/api/platform/agent-governance/evals/datasets/${param0}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      params: { ...queryParams },
      data: body,
      ...(options || {}),
    },
  );
}

/** 查询评估用例 GET /api/platform/agent-governance/evals/datasets/${param0}/cases */
export async function listEvalCases(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listEvalCasesParams,
  options?: RequestOptions,
) {
  const { datasetId: param0, ...queryParams } = params;
  return request<API.ListEvalCasesResult>(
    `/api/platform/agent-governance/evals/datasets/${param0}/cases`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 读取评估评分器 GET /api/platform/agent-governance/evals/graders */
export async function listRegisteredGraders(options?: RequestOptions) {
  return request<API.ListRegisteredGradersResult>(
    "/api/platform/agent-governance/evals/graders",
    {
      method: "GET",
      ...(options || {}),
    },
  );
}

/** 查询评估运行 GET /api/platform/agent-governance/evals/runs */
export async function listEvalRuns(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listEvalRunsParams,
  options?: RequestOptions,
) {
  return request<API.ListEvalRunsResult>(
    "/api/platform/agent-governance/evals/runs",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 查询评测记录与用例得分 GET /api/platform/agent-governance/evals/runs/${param0} */
export async function getEvalRun(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getEvalRunParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.EvalRunDetail>(
    `/api/platform/agent-governance/evals/runs/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 查询评估套件 GET /api/platform/agent-governance/evals/suites */
export async function listEvalSuites(options?: RequestOptions) {
  return request<API.ListEvalSuitesResult>(
    "/api/platform/agent-governance/evals/suites",
    {
      method: "GET",
      ...(options || {}),
    },
  );
}

/** 创建评估套件 POST /api/platform/agent-governance/evals/suites */
export async function createEvalSuite(
  body: API.CreateEvalSuiteInput,
  options?: RequestOptions,
) {
  return request<API.EvalSuiteView>(
    "/api/platform/agent-governance/evals/suites",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 删除未引用评测套件 DELETE /api/platform/agent-governance/evals/suites/${param0} */
export async function deleteEvalSuite(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteEvalSuiteParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.DeleteEvalItemResult>(
    `/api/platform/agent-governance/evals/suites/${param0}`,
    {
      method: "DELETE",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 更新评测套件 PATCH /api/platform/agent-governance/evals/suites/${param0} */
export async function updateEvalSuite(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateEvalSuiteParams,
  body: API.UpdateEvalSuiteInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.EvalSuiteView>(
    `/api/platform/agent-governance/evals/suites/${param0}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      params: { ...queryParams },
      data: body,
      ...(options || {}),
    },
  );
}

/** 运行评估套件 POST /api/platform/agent-governance/evals/suites/${param0}/run */
export async function runEvalSuite(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.runEvalSuiteParams,
  body: API.RunEvalSuiteInput,
  options?: RequestOptions,
) {
  const { idOrSlug: param0, ...queryParams } = params;
  return request<API.EvalRunView>(
    `/api/platform/agent-governance/evals/suites/${param0}/run`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      params: { ...queryParams },
      data: body,
      ...(options || {}),
    },
  );
}

/** 查询当前生效的全局或项目策略 GET /api/platform/agent-governance/hitl/effective-policy */
export async function getEffectiveHitlPolicy(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getEffectiveHitlPolicyParams,
  options?: RequestOptions,
) {
  return request<API.HitlPolicyView>(
    "/api/platform/agent-governance/hitl/effective-policy",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 查询人工介入记录 GET /api/platform/agent-governance/hitl/interrupts */
export async function listHitlInterrupts(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listHitlInterruptsParams,
  options?: RequestOptions,
) {
  return request<API.ListHitlInterruptsResult>(
    "/api/platform/agent-governance/hitl/interrupts",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 读取人工介入指标 GET /api/platform/agent-governance/hitl/metrics */
export async function getHitlMetrics(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getHitlMetricsParams,
  options?: RequestOptions,
) {
  return request<API.HitlMetricsView>(
    "/api/platform/agent-governance/hitl/metrics",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 查询人工介入策略 GET /api/platform/agent-governance/hitl/policies */
export async function listHitlPolicies(options?: RequestOptions) {
  return request<API.ListHitlPoliciesResult>(
    "/api/platform/agent-governance/hitl/policies",
    {
      method: "GET",
      ...(options || {}),
    },
  );
}

/** 保存人工介入策略 PUT /api/platform/agent-governance/hitl/policies */
export async function upsertHitlPolicy(
  body: API.UpsertHitlPolicyInput,
  options?: RequestOptions,
) {
  return request<API.HitlPolicyView>(
    "/api/platform/agent-governance/hitl/policies",
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 核对运行决定、执行与费用 GET /api/platform/agent-governance/hitl/reviews/${param0} */
export async function reviewAgentRun(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.reviewAgentRunParams,
  options?: RequestOptions,
) {
  const { runId: param0, ...queryParams } = params;
  return request<API.RunReview>(
    `/api/platform/agent-governance/hitl/reviews/${param0}`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 读取记忆概况 GET /api/platform/agent-governance/memory/overview */
export async function getMemoryHealthOverview(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getMemoryHealthOverviewParams,
  options?: RequestOptions,
) {
  return request<API.MemoryHealthOverview>(
    "/api/platform/agent-governance/memory/overview",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 获取指定项目的剧本解析质量 GET /api/platform/agent-quality/projects/${param0} */
export async function getProjectParsingQuality(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getProjectParsingQualityParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ParsingQuality>(
    `/api/platform/agent-quality/projects/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}
