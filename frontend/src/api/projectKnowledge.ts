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

/** 查看项目显式纳入的文本资料 GET /api/projects/${param0}/knowledge/sources */
export async function listProjectKnowledgeSources(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listProjectKnowledgeSourcesParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.TextPage>(`/api/projects/${param0}/knowledge/sources`, {
    method: "GET",
    params: {
      // limit has a default value: 20
      limit: "20",

      ...queryParams,
    },
    ...(options || {}),
  });
}

/** 登记项目文本资产的指定修订 POST /api/projects/${param0}/knowledge/sources */
export async function registerProjectKnowledgeSource(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.registerProjectKnowledgeSourceParams,
  body: API.RegisterText,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.TextSource>(`/api/projects/${param0}/knowledge/sources`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 将已就绪的资料版本发布至项目知识库 POST /api/projects/${param0}/knowledge/sources/${param1}/publish */
export async function publishProjectKnowledgeSource(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.publishProjectKnowledgeSourceParams,
  body: API.ProjectKnowledgeCandidateChange,
  options?: RequestOptions,
) {
  const { pid: param0, id: param1, ...queryParams } = params;
  return request<API.TextSource>(
    `/api/projects/${param0}/knowledge/sources/${param1}/publish`,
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

/** 重试项目资料候选版本的处理 POST /api/projects/${param0}/knowledge/sources/${param1}/retry */
export async function retryProjectKnowledgeSource(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.retryProjectKnowledgeSourceParams,
  body: API.ProjectKnowledgeCandidateChange,
  options?: RequestOptions,
) {
  const { pid: param0, id: param1, ...queryParams } = params;
  return request<API.TextSource>(
    `/api/projects/${param0}/knowledge/sources/${param1}/retry`,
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

/** 撤回项目资料和已发布引用 POST /api/projects/${param0}/knowledge/sources/${param1}/withdraw */
export async function withdrawProjectKnowledgeSource(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.withdrawProjectKnowledgeSourceParams,
  body: API.ProjectKnowledgeWithdrawal,
  options?: RequestOptions,
) {
  const { pid: param0, id: param1, ...queryParams } = params;
  return request<API.TextSource>(
    `/api/projects/${param0}/knowledge/sources/${param1}/withdraw`,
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
