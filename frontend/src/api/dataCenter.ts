// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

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
