// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 查看项目可用商品版本 GET /api/projects/${param0}/product-briefs */
export async function listProductBriefs(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listProductBriefsParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ProductBrief[]>(`/api/projects/${param0}/product-briefs`, {
    method: "GET",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 保存已核准的商品版本 POST /api/projects/${param0}/product-briefs */
export async function createProductBrief(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createProductBriefParams,
  body: API.ProductBriefInput,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ProductBrief>(`/api/projects/${param0}/product-briefs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 查看商品版本已授权项目 GET /api/projects/${param0}/product-briefs/${param1}/placements */
export async function listProductPlacements(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listProductPlacementsParams,
  options?: RequestOptions,
) {
  const { pid: param0, bid: param1, ...queryParams } = params;
  return request<API.ProductPlacement[]>(
    `/api/projects/${param0}/product-briefs/${param1}/placements`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 授权另一项目使用商品版本 POST /api/projects/${param0}/product-briefs/${param1}/placements */
export async function shareProductBrief(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.shareProductBriefParams,
  body: API.ProductShare,
  options?: RequestOptions,
) {
  const { pid: param0, bid: param1, ...queryParams } = params;
  return request<API.ProductPlacement>(
    `/api/projects/${param0}/product-briefs/${param1}/placements`,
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

/** 撤回指定项目或整个商品版本 POST /api/projects/${param0}/product-briefs/${param1}/placements/${param2}/withdraw */
export async function withdrawProductBrief(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.withdrawProductBriefParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    bid: param1,
    placement: param2,
    ...queryParams
  } = params;
  return request<any>(
    `/api/projects/${param0}/product-briefs/${param1}/placements/${param2}/withdraw`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}
