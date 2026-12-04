// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 个人空间积分消耗日历 GET /api/billing/personal-activity */
export async function getPersonalCreditActivity(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getPersonalCreditActivityParams,
  options?: RequestOptions,
) {
  return request<API.PersonalCreditActivity>("/api/billing/personal-activity", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 创作空间积分钱包 GET /api/billing/wallet */
export async function getCreditWallet(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getCreditWalletParams,
  options?: RequestOptions,
) {
  return request<API.WalletView>("/api/billing/wallet", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}
