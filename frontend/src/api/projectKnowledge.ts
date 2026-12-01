// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 打开当前仍可读取的同版证据 POST /api/projects/${param0}/knowledge/resolve-citation */
export async function resolveProjectCitation(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.resolveProjectCitationParams,
  body: API.ProjectEvidenceCitation,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ProjectEvidenceResult>(
    `/api/projects/${param0}/knowledge/resolve-citation`,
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

/** 在当前项目按编号、名称或原文搜索证据 POST /api/projects/${param0}/knowledge/search */
export async function searchProjectKnowledge(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.searchProjectKnowledgeParams,
  body: API.ProjectEvidenceQuery,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ProjectEvidenceResult>(
    `/api/projects/${param0}/knowledge/search`,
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
