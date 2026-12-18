// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 按方舟公开规则估算视频费用 POST /api/ai/admin/ark-video-estimate */
export async function estimateArkVideo(
  body: API.ArkVideoEstimateInput,
  options?: RequestOptions,
) {
  return request<API.ArkVideoEstimate>("/api/ai/admin/ark-video-estimate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 设置项目积分上限 PUT /api/ai/admin/budgets */
export async function setAiProjectBudget(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<any>("/api/ai/admin/budgets", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 读取模型、路由与脱敏账号池 GET /api/ai/admin/configuration */
export async function readAiConfiguration(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/admin/configuration", {
    method: "GET",
    ...(options || {}),
  });
}

/** 调整账号可用状态 PUT /api/ai/admin/credentials/${param0} */
export async function changeAiCredentialState(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.changeAiCredentialStateParams,
  body: Record<string, any>,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/admin/credentials/${param0}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 发放已有待处理赠送单 POST /api/ai/admin/credits/${param0}/issue */
export async function issuePendingAiCreditGrant(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.issuePendingAiCreditGrantParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.CreditGrantOrder>(
    `/api/ai/admin/credits/${param0}/issue`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 撤回待处理积分赠送单 POST /api/ai/admin/credits/${param0}/withdraw */
export async function withdrawAiCreditGrant(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.withdrawAiCreditGrantParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.CreditGrantOrder>(
    `/api/ai/admin/credits/${param0}/withdraw`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 平台账务按用户查看积分账户 GET /api/ai/admin/credits/accounts */
export async function listAdminCreditAccounts(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAdminCreditAccountsParams,
  options?: RequestOptions,
) {
  return request<API.CreditAccountPage>("/api/ai/admin/credits/accounts", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 查询指定个人账户的积分流水 GET /api/ai/admin/credits/accounts/movements */
export async function listAdminCreditAccountMovements(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAdminCreditAccountMovementsParams,
  options?: RequestOptions,
) {
  return request<API.CreditMovementPage>(
    "/api/ai/admin/credits/accounts/movements",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 平台积分余额与流转趋势 GET /api/ai/admin/credits/flow */
export async function getAdminCreditFlow(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAdminCreditFlowParams,
  options?: RequestOptions,
) {
  return request<API.CreditFlowReport>("/api/ai/admin/credits/flow", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 平台积分消耗年度热力图与时段热度矩阵 GET /api/ai/admin/credits/heatmap */
export async function getAdminCreditHeatmap(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAdminCreditHeatmapParams,
  options?: RequestOptions,
) {
  return request<API.CreditHeatmapReport>("/api/ai/admin/credits/heatmap", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 发放赠送积分 POST /api/ai/admin/credits/issue */
export async function issueAiCreditGrant(
  body: API.CreditGrantInput,
  options?: RequestOptions,
) {
  return request<API.CreditGrantOrder>("/api/ai/admin/credits/issue", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 按流转阶段查询积分流水 GET /api/ai/admin/credits/movements */
export async function listAdminCreditMovements(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAdminCreditMovementsParams,
  options?: RequestOptions,
) {
  return request<API.CreditMovementPage>("/api/ai/admin/credits/movements", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 查询积分发放单 GET /api/ai/admin/credits/orders */
export async function listAdminCreditOrders(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAdminCreditOrdersParams,
  options?: RequestOptions,
) {
  return request<API.CreditOrderPage>("/api/ai/admin/credits/orders", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 核对相同发放的最近回执并准备业务凭据 POST /api/ai/admin/credits/preview */
export async function previewCreditGrant(
  body: API.CreditGrantTerms,
  options?: RequestOptions,
) {
  return request<API.CreditGrantPreview>("/api/ai/admin/credits/preview", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 搜索积分收款人或团队 GET /api/ai/admin/credits/recipients */
export async function searchAiCreditRecipients(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.searchAiCreditRecipientsParams,
  options?: RequestOptions,
) {
  return request<API.CreditRecipient[]>("/api/ai/admin/credits/recipients", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 保存未启用的模型预设与销售价 POST /api/ai/admin/models */
export async function prepareAiModel(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<any>("/api/ai/admin/models", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 发布模型售价 PUT /api/ai/admin/models/${param0}/price */
export async function publishAiModelSale(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.publishAiModelSaleParams,
  body: API.SaleChange,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.Model>(`/api/ai/admin/models/${param0}/price`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 预览模型单次销售积分 POST /api/ai/admin/models/${param0}/price/preview */
export async function previewAiModelSale(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.previewAiModelSaleParams,
  body: API.salePreviewInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.salePreview>(
    `/api/ai/admin/models/${param0}/price/preview`,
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

/** 按供应商或自定义费率一次准备模型及渠道 POST /api/ai/admin/onboarding */
export async function prepareAiOnboarding(
  body: API.ModelPreparation,
  options?: RequestOptions,
) {
  return request<API.OnboardingReview>("/api/ai/admin/onboarding", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 读取候选的验证计划或回执 GET /api/ai/admin/onboarding/${param0} */
export async function getAiOnboarding(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAiOnboardingParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.OnboardingReview>(`/api/ai/admin/onboarding/${param0}`, {
    method: "GET",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 回退已启用候选 POST /api/ai/admin/onboarding/${param0}/rollback */
export async function rollbackAiOnboarding(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.rollbackAiOnboardingParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/admin/onboarding/${param0}/rollback`, {
    method: "POST",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 确认预算并提交密钥验证 POST /api/ai/admin/onboarding/${param0}/verify */
export async function verifyAiOnboarding(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.verifyAiOnboardingParams,
  body: Record<string, any>,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.OnboardingReview>(
    `/api/ai/admin/onboarding/${param0}/verify`,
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

/** 依审核预设准备无密钥验证候选 POST /api/ai/admin/onboarding/preset */
export async function prepareAiOnboardingPreset(
  body: API.PresetPreparation,
  options?: RequestOptions,
) {
  return request<API.OnboardingReview>("/api/ai/admin/onboarding/preset", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 按原供应商证据处理未知调用 POST /api/ai/admin/reconciliations */
export async function reconcileAiRequest(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/admin/reconciliations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 查看最近的网关请求或按请求编号查询 GET /api/ai/admin/requests */
export async function listAiGatewayRequests(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAiGatewayRequestsParams,
  options?: RequestOptions,
) {
  return request<API.RequestLogRow[]>("/api/ai/admin/requests", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 保存采购路由与验证计划 POST /api/ai/admin/routes */
export async function prepareAiRoute(
  body: API.RoutePreparation,
  options?: RequestOptions,
) {
  return request<API.OnboardingReview>("/api/ai/admin/routes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 发布渠道采购价 PUT /api/ai/admin/routes/${param0}/price */
export async function publishAiRoutePurchase(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.publishAiRoutePurchaseParams,
  body: API.SaleChange,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.Route>(`/api/ai/admin/routes/${param0}/price`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 删除选定的供应商渠道 POST /api/ai/admin/routes/delete */
export async function deleteAiRoutes(
  body: API.DeleteRoutesInput,
  options?: RequestOptions,
) {
  return request<any>("/api/ai/admin/routes/delete", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 验证新 Key 的型号权限后轮换账号凭据 POST /api/ai/admin/supplier-accounts/${param0}/rotate */
export async function rotateAiSupplierAccount(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.rotateAiSupplierAccountParams,
  body: API.RotateAccountInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/admin/supplier-accounts/${param0}/rotate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 只读验证账号并获取型号授权 POST /api/ai/admin/supplier-accounts/discover */
export async function discoverAiSupplierAccount(
  body: API.AccountDiscovery,
  options?: RequestOptions,
) {
  return request<API.DiscoveryResult>(
    "/api/ai/admin/supplier-accounts/discover",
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

/** 一次接入供应商账号下的多个型号 POST /api/ai/admin/supplier-accounts/onboard */
export async function onboardAiSupplierAccount(
  body: API.AccountOnboarding,
  options?: RequestOptions,
) {
  return request<API.AccountBinding[]>(
    "/api/ai/admin/supplier-accounts/onboard",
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

/** 读取统一模型账单 GET /api/ai/bills */
export async function listAiBills(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/bills", {
    method: "GET",
    ...(options || {}),
  });
}

/** 签发限定模型和预算的调用凭据 POST /api/ai/grants */
export async function issueAiIntegrationGrant(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<any>("/api/ai/grants", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 撤销调用凭据 DELETE /api/ai/grants/${param0} */
export async function revokeAiIntegrationGrant(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.revokeAiIntegrationGrantParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/grants/${param0}`, {
    method: "DELETE",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 读取原调用和结算事实 GET /api/ai/requests/${param0} */
export async function readAiRequest(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.readAiRequestParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<Record<string, any>>(`/api/ai/requests/${param0}`, {
    method: "GET",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** OpenAI Chat 原生调用 POST /api/ai/v1/chat/completions */
export async function createAiChatCompletion(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** Anthropic Messages 原生调用 POST /api/ai/v1/messages */
export async function createAiMessage(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 列出调用凭据允许的原生协议模型 GET /api/ai/v1/models */
export async function listAiIntegrationModels(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/v1/models", {
    method: "GET",
    ...(options || {}),
  });
}

/** OpenAI Responses 原生调用 POST /api/ai/v1/responses */
export async function createAiResponse(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 读取统一积分余额 GET /api/ai/wallet */
export async function readAiWallet(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/wallet", {
    method: "GET",
    ...(options || {}),
  });
}
