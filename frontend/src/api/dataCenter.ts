// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** Record authenticated browser activity POST /api/analytics/activity */
export async function recordPageSignal(
  body: API.PageSignal,
  options?: RequestOptions,
) {
  return request<any>("/api/analytics/activity", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** Read an authorized business analytics publication GET /api/platform/data-center */
export async function readDataCenter(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.readDataCenterParams,
  options?: RequestOptions,
) {
  return request<API.DataCenterReport>("/api/platform/data-center", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** Download a report after rechecking its live grants GET /api/platform/data-center/exports/${param0} */
export async function downloadDataCenterExport(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.downloadDataCenterExportParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.DataCenterExportFile>(
    `/api/platform/data-center/exports/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** Analyze authenticated activity, model usage and effective settlements GET /api/platform/data-center/monitoring */
export async function readMonitoring(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.readMonitoringParams,
  options?: RequestOptions,
) {
  return request<API.MonitoringReport>("/api/platform/data-center/monitoring", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** Read platform task usage GET /api/platform/data-center/task-usage */
export async function readPlatformTaskUsage(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.readPlatformTaskUsageParams,
  options?: RequestOptions,
) {
  return request<API.TaskUsageReport>("/api/platform/data-center/task-usage", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** Save a fixed view, rolling view or bounded export POST /api/platform/data-center/views */
export async function saveDataCenterView(
  body: API.DataCenterReferenceRequest,
  options?: RequestOptions,
) {
  return request<API.DataCenterReference>("/api/platform/data-center/views", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** Resolve an authorized report view GET /api/platform/data-center/views/${param0} */
export async function openDataCenterView(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.openDataCenterViewParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.DataCenterReference>(
    `/api/platform/data-center/views/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** Read task usage for a team the caller administers GET /api/teams/${param0}/task-usage */
export async function readTeamTaskUsage(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.readTeamTaskUsageParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.TaskUsageReport>(`/api/teams/${param0}/task-usage`, {
    method: "GET",
    params: {
      ...queryParams,
    },
    ...(options || {}),
  });
}
