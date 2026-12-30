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

/** 此处后端没有提供注释 GET /api/ai/admin/billing-config */
export async function getGatewayBillingConfig(options?: RequestOptions) {
  return request<API.BillingConfig>("/api/ai/admin/billing-config", {
    method: "GET",
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 PUT /api/ai/admin/billing-config */
export async function updateGatewayBillingConfig(
  body: API.GatewayBillingConfigUpdateRequest,
  options?: RequestOptions,
) {
  return request<API.BillingConfig>("/api/ai/admin/billing-config", {
    method: "PUT",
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

/** 为未收录模型录入官方或协议计费目录 POST /api/ai/admin/catalog-tariffs */
export async function registerCatalogTariff(
  body: API.RegisterCatalogTariffInput,
  options?: RequestOptions,
) {
  return request<API.RegisterCatalogTariffResult>(
    "/api/ai/admin/catalog-tariffs",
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

/** 获取所有已接入供应商渠道 GET /api/ai/admin/channels */
export async function listAiGatewayChannels(options?: RequestOptions) {
  return request<API.GatewayChannelsResponse>("/api/ai/admin/channels", {
    method: "GET",
    ...(options || {}),
  });
}

/** 新增供应商渠道并绑定已选模型 POST /api/ai/admin/channels */
export async function createAiGatewayChannel(
  body: API.SaveChannelInput,
  options?: RequestOptions,
) {
  return request<API.Channel>("/api/ai/admin/channels", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 更新供应商渠道及其绑定模型 PUT /api/ai/admin/channels/${param0} */
export async function updateAiGatewayChannel(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateAiGatewayChannelParams,
  body: API.SaveChannelInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.Channel>(`/api/ai/admin/channels/${param0}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 删除供应商渠道 DELETE /api/ai/admin/channels/${param0} */
export async function deleteAiGatewayChannel(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteAiGatewayChannelParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/admin/channels/${param0}`, {
    method: "DELETE",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 为渠道新增或轮换凭据密钥 POST /api/ai/admin/channels/${param0}/credentials */
export async function addAiGatewayChannelCredential(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.addAiGatewayChannelCredentialParams,
  body: API.GatewayAddCredentialRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.Credential>(
    `/api/ai/admin/channels/${param0}/credentials`,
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

/** 调整渠道凭据状态与权重配额 PUT /api/ai/admin/channels/${param0}/credentials/${param1} */
export async function updateAiGatewayChannelCredential(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateAiGatewayChannelCredentialParams,
  body: API.GatewayUpdateCredentialRequest,
  options?: RequestOptions,
) {
  const { id: param0, cred_id: param1, ...queryParams } = params;
  return request<any>(
    `/api/ai/admin/channels/${param0}/credentials/${param1}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      params: { ...queryParams },
      data: body,
      ...(options || {}),
    },
  );
}

/** 此处后端没有提供注释 POST /api/ai/admin/channels/${param0}/credentials/${param1}/test */
export async function testAiGatewayCredential(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.testAiGatewayCredentialParams,
  options?: RequestOptions,
) {
  const { id: param0, cred_id: param1, ...queryParams } = params;
  return request<API.GatewayProbeResult>(
    `/api/ai/admin/channels/${param0}/credentials/${param1}/test`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 实时探测并拉取供应商可用模型列表 POST /api/ai/admin/channels/fetch-models */
export async function fetchAiGatewayChannelModels(
  body: API.GatewayFetchModelsRequest,
  options?: RequestOptions,
) {
  return request<API.DiscoveryResponse>("/api/ai/admin/channels/fetch-models", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 POST /api/ai/admin/channels/quick-connect */
export async function quickConnectAiGatewayChannel(
  body: API.GatewayQuickConnectRequest,
  options?: RequestOptions,
) {
  return request<API.GatewayQuickConnectResponse>(
    "/api/ai/admin/channels/quick-connect",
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

/** 读取模型、路由与脱敏账号池 GET /api/ai/admin/configuration */
export async function readAiConfiguration(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/admin/configuration", {
    method: "GET",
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

/** 按请求或流水号核对原始扣费 GET /api/ai/admin/credits/settlements/${param0} */
export async function getAdminCreditSettlement(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAdminCreditSettlementParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.CreditSettlement>(
    `/api/ai/admin/credits/settlements/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 更正已核实的整笔积分扣费 POST /api/ai/admin/credits/settlements/${param0}/correction */
export async function correctAdminCreditSettlement(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.correctAdminCreditSettlementParams,
  body: API.CreditCorrectionRequest,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.CreditSettlement>(
    `/api/ai/admin/credits/settlements/${param0}/correction`,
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

/** 查看登记应用与当前授权用量 GET /api/ai/admin/gateway/consumers */
export async function listGatewayConsumers(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listGatewayConsumersParams,
  options?: RequestOptions,
) {
  return request<API.GatewayConsumer[]>("/api/ai/admin/gateway/consumers", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 登记调用方并一次性返回短期访问凭据 POST /api/ai/admin/gateway/consumers */
export async function registerGatewayConsumer(
  body: API.RegisterConsumer,
  options?: RequestOptions,
) {
  return request<API.IssuedConsumer>("/api/ai/admin/gateway/consumers", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 撤销调用方凭据并保留历史回执 DELETE /api/ai/admin/gateway/consumers/${param0} */
export async function revokeGatewayConsumer(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.revokeGatewayConsumerParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/admin/gateway/consumers/${param0}`, {
    method: "DELETE",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 查询网关实例近期入站、调度与熔断状态 GET /api/ai/admin/gateway/diagnostics */
export async function inspectGateway(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.inspectGatewayParams,
  options?: RequestOptions,
) {
  return request<API.GatewayInspection>("/api/ai/admin/gateway/diagnostics", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 设置每个执行分组的每分钟请求上限 PUT /api/ai/admin/gateway/execution-limit */
export async function setGatewayExecutionLimit(
  body: API.GatewayExecutionLimit,
  options?: RequestOptions,
) {
  return request<API.GatewayExecutionLimit>(
    "/api/ai/admin/gateway/execution-limit",
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 查询对话路由组 GET /api/ai/admin/gateway/groups */
export async function listRoutingGroups(options?: RequestOptions) {
  return request<API.RoutingGroup[]>("/api/ai/admin/gateway/groups", {
    method: "GET",
    ...(options || {}),
  });
}

/** 修改路由组 PUT /api/ai/admin/gateway/groups */
export async function updateRoutingGroup(
  body: API.RoutingGroup,
  options?: RequestOptions,
) {
  return request<API.RoutingGroup>("/api/ai/admin/gateway/groups", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 创建路由组 POST /api/ai/admin/gateway/groups */
export async function createRoutingGroup(
  body: API.RoutingGroup,
  options?: RequestOptions,
) {
  return request<API.RoutingGroup>("/api/ai/admin/gateway/groups", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 核验同合同的成员并记录独立采购凭据 POST /api/ai/admin/gateway/members/review */
export async function reviewGatewayMember(
  body: API.ReviewGatewayMember,
  options?: RequestOptions,
) {
  return request<API.GatewayMemberReview>(
    "/api/ai/admin/gateway/members/review",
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

/** 保存当前服务的路由和号池设置 PUT /api/ai/admin/gateway/policies */
export async function saveGatewayPolicy(
  body: API.GatewaySettings,
  options?: RequestOptions,
) {
  return request<API.GatewayPolicy>("/api/ai/admin/gateway/policies", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 按当前容量预演路由，仅读取并返回候选顺序 POST /api/ai/admin/gateway/policies/preview */
export async function previewGatewayPolicy(
  body: API.GatewaySettings,
  options?: RequestOptions,
) {
  return request<API.GatewayDecision>(
    "/api/ai/admin/gateway/policies/preview",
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

/** 保存应用的请求限额与流量类别 PUT /api/ai/admin/gateway/protection */
export async function saveGatewayProtection(
  body: API.ConfigureProtection,
  options?: RequestOptions,
) {
  return request<API.ApplicationLimits>("/api/ai/admin/gateway/protection", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 查看应用流量设置、影响范围和网关上限 GET /api/ai/admin/gateway/protection/${param0} */
export async function getGatewayProtection(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getGatewayProtectionParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.ConsumerProtection>(
    `/api/ai/admin/gateway/protection/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 列出模型服务、路由和调用授权数量 GET /api/ai/admin/gateway/services */
export async function listGatewayServices(options?: RequestOptions) {
  return request<API.GatewayService[]>("/api/ai/admin/gateway/services", {
    method: "GET",
    ...(options || {}),
  });
}

/** 读取服务可用成员与当前路由 GET /api/ai/admin/gateway/services/${param0} */
export async function getGatewayDirectory(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getGatewayDirectoryParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.GatewayDirectory>(
    `/api/ai/admin/gateway/services/${param0}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 按调用方、时间与实际出口查询请求及各次尝试 GET /api/ai/admin/gateway/traffic */
export async function listGatewayTraffic(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listGatewayTrafficParams,
  options?: RequestOptions,
) {
  return request<API.GatewayTrafficPage>("/api/ai/admin/gateway/traffic", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 核对方舟账号目录并发布图像或视频计价 POST /api/ai/admin/media-releases/confirm */
export async function confirmMediaRoute(
  body: API.DirectConfirmation,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/admin/media-releases/confirm", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 试算方舟图像或视频采购价和销售积分 POST /api/ai/admin/media-releases/preview */
export async function previewMediaRoute(
  body: API.DirectReview,
  options?: RequestOptions,
) {
  return request<API.MediaRoutePreview>(
    "/api/ai/admin/media-releases/preview",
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

/** 启用已核验的模型版本 POST /api/ai/admin/model-releases */
export async function publishAiModelRelease(
  body: API.ModelPublication,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/admin/model-releases", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 获取统一逻辑模型及多渠道路由 GET /api/ai/admin/models */
export async function listAiGatewayModels(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAiGatewayModelsParams,
  options?: RequestOptions,
) {
  return request<API.GatewayModelPage>("/api/ai/admin/models", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 更新逻辑模型开关、定价与路由优先级 PUT /api/ai/admin/models/${param0} */
export async function updateAiGatewayModel(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateAiGatewayModelParams,
  body: API.UpdateLogicalModelInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<any>(`/api/ai/admin/models/${param0}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 DELETE /api/ai/admin/models/${param0} */
export async function deleteGatewayModel(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteGatewayModelParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.GatewayModelPage>(`/api/ai/admin/models/${param0}`, {
    method: "DELETE",
    params: {
      ...queryParams,
    },
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 POST /api/ai/admin/models/${param0}/routes */
export async function addGatewayModelRoute(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.addGatewayModelRouteParams,
  body: API.AddModelRouteInput,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.LogicalModelRoute>(
    `/api/ai/admin/models/${param0}/routes`,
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

/** 此处后端没有提供注释 DELETE /api/ai/admin/models/${param0}/routes/${param1} */
export async function deleteGatewayModelRoute(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteGatewayModelRouteParams,
  options?: RequestOptions,
) {
  const { id: param0, route_id: param1, ...queryParams } = params;
  return request<any>(`/api/ai/admin/models/${param0}/routes/${param1}`, {
    method: "DELETE",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 POST /api/ai/admin/models/batch-delete */
export async function batchDeleteGatewayModels(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.batchDeleteGatewayModelsParams,
  body: API.GatewayBatchDeleteRequest,
  options?: RequestOptions,
) {
  return request<API.GatewayModelPage>("/api/ai/admin/models/batch-delete", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: {
      ...params,
    },
    data: body,
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 PUT /api/ai/admin/models/batch-enabled */
export async function setGatewayModelsEnabled(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.setGatewayModelsEnabledParams,
  body: API.GatewayBatchEnabledRequest,
  options?: RequestOptions,
) {
  return request<API.GatewayModelPage>("/api/ai/admin/models/batch-enabled", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    params: {
      ...params,
    },
    data: body,
    ...(options || {}),
  });
}

/** 获取内置供应商预设目录 GET /api/ai/admin/presets */
export async function listAiGatewayPresets(options?: RequestOptions) {
  return request<API.GatewayPresetsResponse>("/api/ai/admin/presets", {
    method: "GET",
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

/** 查看统一网关请求日志 GET /api/ai/admin/requests */
export async function listAiGatewayRequests(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAiGatewayRequestsParams,
  options?: RequestOptions,
) {
  return request<API.GatewayRequestLogsResponse>("/api/ai/admin/requests", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 查看单条网关请求及 Attempt 链路详情 GET /api/ai/admin/requests/${param0} */
export async function getAiGatewayRequest(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAiGatewayRequestParams,
  options?: RequestOptions,
) {
  const { id: param0, ...queryParams } = params;
  return request<API.RequestLogRecord>(`/api/ai/admin/requests/${param0}`, {
    method: "GET",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 此处后端没有提供注释 GET /api/ai/admin/requests/summary */
export async function getAiGatewayRequestSummary(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAiGatewayRequestSummaryParams,
  options?: RequestOptions,
) {
  return request<API.RequestAnalyticsSummary>(
    "/api/ai/admin/requests/summary",
    {
      method: "GET",
      params: {
        ...params,
      },
      ...(options || {}),
    },
  );
}

/** 此处后端没有提供注释 POST /api/ai/admin/routes/${param0}/smoke-test */
export async function smokeTestAiGatewayRoute(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.smokeTestAiGatewayRouteParams,
  options?: RequestOptions,
) {
  const { route_id: param0, ...queryParams } = params;
  return request<API.GatewayProbeResult>(
    `/api/ai/admin/routes/${param0}/smoke-test`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 启用已核验的文本模型版本 POST /api/ai/admin/text-releases */
export async function publishAiTextRelease(
  body: API.ModelPublication,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/admin/text-releases", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 核对直连账号并发布文本价格 POST /api/ai/admin/text-releases/confirm */
export async function confirmDirectText(
  body: API.DirectConfirmation,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/admin/text-releases/confirm", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 试算直连文本采购价和销售积分 POST /api/ai/admin/text-releases/preview */
export async function previewDirectText(
  body: API.DirectReview,
  options?: RequestOptions,
) {
  return request<API.DirectPreview>("/api/ai/admin/text-releases/preview", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 查询可用模型 GET /api/ai/available-models */
export async function listAvailableGatewayModels(options?: RequestOptions) {
  return request<API.GatewayLogicalModelsResponse>("/api/ai/available-models", {
    method: "GET",
    ...(options || {}),
  });
}

/** 读取统一模型账单 GET /api/ai/bills */
export async function listAiBills(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/bills", {
    method: "GET",
    ...(options || {}),
  });
}

/** OpenAI Chat 兼容统一对话接口 POST /api/ai/chat/completions */
export async function createAiChatCompletion(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 预估文本请求的冻结上限 POST /api/ai/chat/completions/quote */
export async function quoteAiChatCompletion(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<API.ChatQuote>("/api/ai/chat/completions/quote", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** OpenAI Embeddings 兼容统一向量接口 POST /api/ai/embeddings */
export async function createAiEmbedding(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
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

/** Anthropic Messages 兼容统一推理接口 POST /api/ai/messages */
export async function createAiMessage(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 列出统一网关已启用的可用模型 GET /api/ai/models */
export async function listAiIntegrationModels(options?: RequestOptions) {
  return request<Record<string, any>>("/api/ai/models", {
    method: "GET",
    ...(options || {}),
  });
}

/** 预估模型调用积分 POST /api/ai/quote */
export async function quoteGatewayModel(
  body: API.GatewayQuoteRequest,
  options?: RequestOptions,
) {
  return request<API.GatewayQuoteResponse>("/api/ai/quote", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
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

/** OpenAI Responses 兼容统一推理接口 POST /api/ai/responses */
export async function createAiResponse(
  body: Record<string, any>,
  options?: RequestOptions,
) {
  return request<Record<string, any>>("/api/ai/responses", {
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
