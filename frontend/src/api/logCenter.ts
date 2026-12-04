// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 此处后端没有提供注释 GET /api/platform/log-center */
export async function readLogCenter(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.readLogCenterParams,
  options?: RequestOptions,
) {
  return request<API.CenterPage>("/api/platform/log-center", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 GET /api/platform/log-center/analytics */
export async function getLogCenterAnalytics(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getLogCenterAnalyticsParams,
  options?: RequestOptions,
) {
  return request<API.CenterCallAnalytics>(
    "/api/platform/log-center/analytics",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 此处后端没有提供注释 GET /api/platform/log-center/export */
export async function exportLogCenter(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.exportLogCenterParams,
  options?: RequestOptions,
) {
  return request<API.CenterPage>("/api/platform/log-center/export", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 POST /api/platform/log-center/investigations */
export async function changeLogInvestigation(
  body: API.CenterCommand,
  options?: RequestOptions,
) {
  return request<any>("/api/platform/log-center/investigations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}
