// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 批次汇总与逐项任务 GET /api/batches/${param0} */
export async function getOperationBatch(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getOperationBatchParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.BatchDetail>(`/api/batches/${param0}`, {
    method: "GET",
    params: {
      ...queryParams,
    },
    ...(options || {}),
  });
}

/** 请求取消批次 POST /api/batches/${param0}/cancel */
export async function cancelOperationBatch(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.cancelOperationBatchParams,
  body: API.ProjectRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/batches/${param0}/cancel`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 确认批量报价 POST /api/batches/${param0}/confirm */
export async function confirmBatchQuote(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.confirmBatchQuoteParams,
  body: API.ConfirmBatchRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.ConfirmBatchResponse>(`/api/batches/${param0}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 请求继续暂停批次 POST /api/batches/${param0}/resume */
export async function resumeOperationBatch(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.resumeOperationBatchParams,
  body: API.ProjectRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/batches/${param0}/resume`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 任务详情与候选 GET /api/operations/${param0} */
export async function getOperation(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getOperationParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.TaskDetail>(`/api/operations/${param0}`, {
    method: "GET",
    params: {
      ...queryParams,
    },
    ...(options || {}),
  });
}

/** 请求取消任务 POST /api/operations/${param0}/cancel */
export async function cancelOperation(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.cancelOperationParams,
  body: API.ProjectRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/operations/${param0}/cancel`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 确认单项报价并预留预算 POST /api/operations/${param0}/confirm */
export async function confirmOperationQuote(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.confirmOperationQuoteParams,
  body: API.ProjectRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.ConfirmResponse>(`/api/operations/${param0}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 继续核对或取回原任务 POST /api/operations/${param0}/recover */
export async function recoverOperation(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.recoverOperationParams,
  body: API.ProjectRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/operations/${param0}/recover`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 下载原任务完整文本 GET /api/operations/${param0}/text */
export async function getOperationText(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getOperationTextParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<string>(`/api/operations/${param0}/text`, {
    method: "GET",
    params: {
      ...queryParams,
    },
    ...(options || {}),
  });
}

/** 本人发起的生成历史 GET /api/operations/history */
export async function listPersonalOperationHistory(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listPersonalOperationHistoryParams,
  options?: RequestOptions,
) {
  return request<API.PersonalHistoryPageResponse>("/api/operations/history", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 收藏或删除本人生成历史 POST /api/operations/history/commands */
export async function applyPersonalHistoryCommand(
  body: API.PersonalHistoryCommand,
  options?: RequestOptions,
) {
  return request<API.PersonalHistoryCommandReceipt>(
    "/api/operations/history/commands",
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

/** 发布本人生成结果 POST /api/operations/history/publications */
export async function publishHistoryResults(
  body: API.HistoryPublicationInput,
  options?: RequestOptions,
) {
  return request<API.HistoryPublicationReceipt>(
    "/api/operations/history/publications",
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

/** 自由生成报价 当前生成输入使用 source 绑定画布来源，模型和价格版本由服务端冻结，未知字段返回 422。 POST /api/projects/${param0}/free-operations */
export async function createFreeQuote(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createFreeQuoteParams,
  body: API.QuoteItemRequest,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.QuoteResponse>(`/api/projects/${param0}/free-operations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 预估生成积分 POST /api/projects/${param0}/generation-estimate */
export async function estimateGeneration(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.estimateGenerationParams,
  body: API.GenerationEstimateRequest,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.GenerationEstimate>(
    `/api/projects/${param0}/generation-estimate`,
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

/** 项目任务中心 GET /api/projects/${param0}/operations */
export async function listProjectOperations(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listProjectOperationsParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.TaskPageResponse>(`/api/projects/${param0}/operations`, {
    method: "GET",
    params: {
      ...queryParams,
    },
    ...(options || {}),
  });
}

/** 画布节点的最近生成任务 GET /api/projects/${param0}/operations/canvas-nodes */
export async function listCanvasOperationNodes(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listCanvasOperationNodesParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.CanvasOperationPage>(
    `/api/projects/${param0}/operations/canvas-nodes`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 单项或批量自由生成报价 POST /api/projects/${param0}/quotes */
export async function createGenerationQuotes(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createGenerationQuotesParams,
  body: API.QuotesRequest,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.CreateBatchFreeQuoteResult>(
    `/api/projects/${param0}/quotes`,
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
