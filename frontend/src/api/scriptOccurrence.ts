// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 打开指定场的核对清单、原句和候选身份 GET /api/projects/${param0}/script-occurrences/${param1}/${param2} */
export async function getScriptOccurrenceSheet(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getScriptOccurrenceSheetParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    structure: param1,
    scene: param2,
    ...queryParams
  } = params;
  return request<API.ReviewSheet>(
    `/api/projects/${param0}/script-occurrences/${param1}/${param2}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 保存当前场的人工判断和逐字依据 POST /api/projects/${param0}/script-occurrences/decisions */
export async function decideScriptOccurrences(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.decideScriptOccurrencesParams,
  body: API.ReviewCommand,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ReviewReceipt>(
    `/api/projects/${param0}/script-occurrences/decisions`,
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

/** 核对已采用分集的原文行和分类 GET /api/projects/${param0}/script-occurrences/inventory/${param1}/lines */
export async function previewEpisodeLines(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.previewEpisodeLinesParams,
  options?: RequestOptions,
) {
  const { pid: param0, eid: param1, ...queryParams } = params;
  return request<API.InventoryPreview>(
    `/api/projects/${param0}/script-occurrences/inventory/${param1}/lines`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 确认已采用分集的完整逐行分类 POST /api/projects/${param0}/script-occurrences/inventory/confirm-lines */
export async function confirmEpisodeLines(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.confirmEpisodeLinesParams,
  body: API.InventoryCommand,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.StructureReceipt>(
    `/api/projects/${param0}/script-occurrences/inventory/confirm-lines`,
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

/** 按主体或集场查询已核对关系与待核范围 POST /api/projects/${param0}/script-occurrences/query */
export async function queryScriptOccurrences(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.queryScriptOccurrencesParams,
  body: API.OccurrenceQuery,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.OccurrencePage>(
    `/api/projects/${param0}/script-occurrences/query`,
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
