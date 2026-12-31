// @ts-ignore
/* eslint-disable */
import { request } from "@/lib/request";
import type { RequestOptions } from "@/lib/request";

/** 当前空间我的对话历史 GET /api/agent/history */
export async function listAgentHistory(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAgentHistoryParams,
  options?: RequestOptions,
) {
  return request<API.AgentHistoryPage>("/api/agent/history", {
    method: "GET",
    params: {
      ...params,
    },
    ...(options || {}),
  });
}

/** 读取 Agent 积分提醒设置 GET /api/me/agent/reminder-settings */
export async function getAgentReminderSettings(options?: RequestOptions) {
  return request<API.ReminderSettings>("/api/me/agent/reminder-settings", {
    method: "GET",
    ...(options || {}),
  });
}

/** 保存 Agent 积分提醒设置 PUT /api/me/agent/reminder-settings */
export async function saveAgentReminderSettings(
  body: API.ReminderSettingsUpdate,
  options?: RequestOptions,
) {
  return request<API.ReminderSettings>("/api/me/agent/reminder-settings", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    data: body,
    ...(options || {}),
  });
}

/** 采用项目已有的角色三视图 POST /api/projects/${param0}/agent/characters/${param1}/turnaround */
export async function bindCharacterImage(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.bindCharacterImageParams,
  body: API.BindCharacterImage,
  options?: RequestOptions,
) {
  const { pid: param0, cid: param1, ...queryParams } = params;
  return request<API.TurnaroundResult>(
    `/api/projects/${param0}/agent/characters/${param1}/turnaround`,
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

/** 将本人已受理的直接生成任务关联至对话 POST /api/projects/${param0}/agent/conversation-operations */
export async function attachAgentOperation(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.attachAgentOperationParams,
  body: API.AttachOperationInput,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.SessionView>(
    `/api/projects/${param0}/agent/conversation-operations`,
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

/** 读取整集分场与跨场设定 GET /api/projects/${param0}/agent/episodes/${param1}/production */
export async function getAgentEpisodeProduction(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentEpisodeProductionParams,
  options?: RequestOptions,
) {
  const { pid: param0, eid: param1, ...queryParams } = params;
  return request<API.EpisodeProduction>(
    `/api/projects/${param0}/agent/episodes/${param1}/production`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 采用整集角色和道具版本 PUT /api/projects/${param0}/agent/episodes/${param1}/production */
export async function setAgentEpisodeProduction(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.setAgentEpisodeProductionParams,
  body: API.EpisodeSettings,
  options?: RequestOptions,
) {
  const { pid: param0, eid: param1, ...queryParams } = params;
  return request<API.EpisodeProduction>(
    `/api/projects/${param0}/agent/episodes/${param1}/production`,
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

/** 从已采用剧本生成本场基础分镜 POST /api/projects/${param0}/agent/episodes/${param1}/storyboard */
export async function createEpisodeStoryboard(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createEpisodeStoryboardParams,
  body: API.StoryboardRequest,
  options?: RequestOptions,
) {
  const { pid: param0, eid: param1, ...queryParams } = params;
  return request<API.EpisodeProduction>(
    `/api/projects/${param0}/agent/episodes/${param1}/storyboard`,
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

/** 为本集分镜采用项目视频 POST /api/projects/${param0}/agent/episodes/${param1}/takes */
export async function adoptAgentEpisodeTake(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.adoptAgentEpisodeTakeParams,
  body: API.EpisodeTakeChoice,
  options?: RequestOptions,
) {
  const { pid: param0, eid: param1, ...queryParams } = params;
  return request<API.SceneTimelineShot>(
    `/api/projects/${param0}/agent/episodes/${param1}/takes`,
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

/** 核对并创建整集时间线 POST /api/projects/${param0}/agent/episodes/${param1}/timeline */
export async function assembleAgentEpisodeTimeline(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.assembleAgentEpisodeTimelineParams,
  body: API.EpisodeAssembly,
  options?: RequestOptions,
) {
  const { pid: param0, eid: param1, ...queryParams } = params;
  return request<API.SceneTimeline>(
    `/api/projects/${param0}/agent/episodes/${param1}/timeline`,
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

/** 读取个人记忆与偏好列表 GET /api/projects/${param0}/agent/memory/preferences */
export async function listAgentMemoryPreferences(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAgentMemoryPreferencesParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.AgentMemoryPreferencesResponse>(
    `/api/projects/${param0}/agent/memory/preferences`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 新增或更新个人偏好 PUT /api/projects/${param0}/agent/memory/preferences */
export async function upsertAgentMemoryPreference(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.upsertAgentMemoryPreferenceParams,
  body: API.UpsertMemoryPreferenceRequest,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.UpsertMemoryPreferenceResponse>(
    `/api/projects/${param0}/agent/memory/preferences`,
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

/** 删除（遗忘）个人偏好 DELETE /api/projects/${param0}/agent/memory/preferences/${param1} */
export async function deleteAgentMemoryPreference(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.deleteAgentMemoryPreferenceParams,
  options?: RequestOptions,
) {
  const { pid: param0, prefId: param1, ...queryParams } = params;
  return request<API.DeleteMemoryPreferenceResponse>(
    `/api/projects/${param0}/agent/memory/preferences/${param1}`,
    {
      method: "DELETE",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 当前项目我的 Agent 会话 GET /api/projects/${param0}/agent/sessions */
export async function listAgentSessions(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAgentSessionsParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.ProjectSessionPage>(
    `/api/projects/${param0}/agent/sessions`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 新建项目 Agent 私有会话 POST /api/projects/${param0}/agent/sessions */
export async function createAgentSession(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createAgentSessionParams,
  body: API.CreateRequest,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.SessionView>(`/api/projects/${param0}/agent/sessions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 读取 Agent 会话 GET /api/projects/${param0}/agent/sessions/${param1} */
export async function getAgentSession(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentSessionParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, ...queryParams } = params;
  return request<API.SessionView>(
    `/api/projects/${param0}/agent/sessions/${param1}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 管理 Agent 对话历史 PATCH /api/projects/${param0}/agent/sessions/${param1} */
export async function updateAgentSession(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.updateAgentSessionParams,
  body: API.UpdateSessionRequest,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, ...queryParams } = params;
  return request<API.SessionView>(
    `/api/projects/${param0}/agent/sessions/${param1}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      params: { ...queryParams },
      data: body,
      ...(options || {}),
    },
  );
}

/** 分页读取 Agent 会话全部尝试摘要 GET /api/projects/${param0}/agent/sessions/${param1}/runs */
export async function listAgentRuns(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAgentRunsParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, ...queryParams } = params;
  return request<API.RunPage>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 提交 Agent 创作目标 POST /api/projects/${param0}/agent/sessions/${param1}/runs */
export async function createAgentRun(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createAgentRunParams,
  body: API.StartRequest,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, ...queryParams } = params;
  return request<any>(`/api/projects/${param0}/agent/sessions/${param1}/runs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 读取 Agent 执行快照 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2} */
export async function getAgentRun(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentRunParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.RunSnapshot>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 核对当前候选设定与采用记录 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/asset-drafts/${param3} */
export async function previewAgentAssetDraft(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.previewAgentAssetDraftParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    node: param3,
    ...queryParams
  } = params;
  return request<API.AssetDraft>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/asset-drafts/${param3}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 采用或合并并确认项目设定 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/asset-drafts/${param3} */
export async function adoptAgentAssetDraft(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.adoptAgentAssetDraftParams,
  body: API.AssetDraftDecision,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    node: param3,
    ...queryParams
  } = params;
  return request<API.AssetDraft>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/asset-drafts/${param3}`,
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

/** 按原回执顺序核对同批剧本设定卡与采用记录 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/asset-drafts/${param3}/batch */
export async function previewAgentAssetDraftBatch(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.previewAgentAssetDraftBatchParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    node: param3,
    ...queryParams
  } = params;
  return request<API.AssetDraft[]>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/asset-drafts/${param3}/batch`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 查看角色三视图原订单与采用记录 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/character-turnaround */
export async function getCharacterTurnaround(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getCharacterTurnaroundParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.TurnaroundResult>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/character-turnaround`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 采用已归档的角色三视图 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/character-turnaround */
export async function adoptCharacterTurnaround(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.adoptCharacterTurnaroundParams,
  body: API.TurnaroundImage,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.TurnaroundResult>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/character-turnaround`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      params: {
        ...queryParams,
      },
      data: body,
      ...(options || {}),
    },
  );
}

/** 提交 Agent 控制决定 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/commands */
export async function commandAgentRun(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.commandAgentRunParams,
  body: API.DecisionInput,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.CommandReceipt>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/commands`,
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

/** 读取 Agent 控制决定与投递回执 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/commands/current */
export async function getAgentControlStatus(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentControlStatusParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.ControlStatus>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/commands/current`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 订阅 Agent 已提交事件 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/events */
export async function subscribeAgentEvents(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.subscribeAgentEventsParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<string>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/events`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 纠偏当前创作或排队追问 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/inputs */
export async function submitRunInput(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.submitRunInputParams,
  body: API.RunInput,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<any>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/inputs`,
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

/** 撤回尚未采用的排队输入 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/inputs/withdraw */
export async function withdrawRunInput(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.withdrawRunInputParams,
  body: API.RunInputWithdrawal,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.RunInputWithdrawalReceipt>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/inputs/withdraw`,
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

/** 读取运行中的补充或审核请求 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/interaction */
export async function getRunInteraction(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getRunInteractionParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.RunInteraction>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/interaction`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 回复运行中的补充或审核请求 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/interaction */
export async function respondRunInteraction(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.respondRunInteractionParams,
  body: API.InteractionAnswer,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.RunInteraction>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/interaction`,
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

/** 分页读取 Agent 公开消息 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/messages */
export async function listAgentMessages(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAgentMessagesParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.MessagePage>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/messages`,
    {
      method: "GET",
      params: {
        ...queryParams,
      },
      ...(options || {}),
    },
  );
}

/** 读取 Agent 公开消息引用原文 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/messages/${param3} */
export async function getAgentMessage(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentMessageParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    messageId: param3,
    ...queryParams
  } = params;
  return request<API.PublicMessage>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/messages/${param3}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 核对本场三镜素材 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline */
export async function getAgentSceneTimeline(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentSceneTimelineParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.SceneTimeline>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 按已核对的三镜素材创建时间线 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline */
export async function createAgentSceneTimeline(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.createAgentSceneTimelineParams,
  body: API.SceneTimelineChoice,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.SceneTimeline>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline`,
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

/** 替换商品第二镜包装 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline/packaging */
export async function changePackaging(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.changePackagingParams,
  body: API.PackagingChoice,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.SceneTimeline>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline/packaging`,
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

/** 采用商品分镜视频 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline/takes */
export async function adoptProductTake(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.adoptProductTakeParams,
  body: API.ProductTakeChoice,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, rid: param2, ...queryParams } = params;
  return request<API.SceneTimelineShot>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/scene-timeline/takes`,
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

/** 准备或重开分镜的首帧图片草稿 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-drafts/${param3}/image */
export async function prepareAgentShotImage(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.prepareAgentShotImageParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    node: param3,
    ...queryParams
  } = params;
  return request<API.ShotImageDraft>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-drafts/${param3}/image`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 准备或重开分镜的视频生成草稿 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-drafts/${param3}/video */
export async function prepareAgentShotVideo(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.prepareAgentShotVideoParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    node: param3,
    ...queryParams
  } = params;
  return request<API.ShotVideoDraft>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-drafts/${param3}/video`,
    {
      method: "POST",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 读取单镜字段修改决定 GET /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-fields/${param3} */
export async function getAgentShotField(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentShotFieldParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    proposal: param3,
    ...queryParams
  } = params;
  return request<API.ShotFieldDecision>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-fields/${param3}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 采用或放弃单镜字段建议 POST /api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-fields/${param3} */
export async function decideAgentShotField(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.decideAgentShotFieldParams,
  body: API.ShotFieldChoice,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    rid: param2,
    proposal: param3,
    ...queryParams
  } = params;
  return request<API.ShotFieldDecision>(
    `/api/projects/${param0}/agent/sessions/${param1}/runs/${param2}/shot-fields/${param3}`,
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

/** 找回 Agent 原输入受理回执 GET /api/projects/${param0}/agent/sessions/${param1}/submissions/${param2} */
export async function getAgentSubmission(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getAgentSubmissionParams,
  options?: RequestOptions,
) {
  const {
    pid: param0,
    sid: param1,
    requestId: param2,
    ...queryParams
  } = params;
  return request<API.AcceptedRun>(
    `/api/projects/${param0}/agent/sessions/${param1}/submissions/${param2}`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 发现 Agent 当前已受理输入 GET /api/projects/${param0}/agent/sessions/${param1}/submissions/current */
export async function getCurrentAgentSubmission(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.getCurrentAgentSubmissionParams,
  options?: RequestOptions,
) {
  const { pid: param0, sid: param1, ...queryParams } = params;
  return request<API.CurrentSubmission>(
    `/api/projects/${param0}/agent/sessions/${param1}/submissions/current`,
    {
      method: "GET",
      params: { ...queryParams },
      ...(options || {}),
    },
  );
}

/** 列出项目创作空间可用的 Skill GET /api/projects/${param0}/agent/skills */
export async function listAgentSkills(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.listAgentSkillsParams,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.SkillVersion[]>(`/api/projects/${param0}/agent/skills`, {
    method: "GET",
    params: { ...queryParams },
    ...(options || {}),
  });
}

/** 导入私有 Skill 不可变版本 POST /api/projects/${param0}/agent/skills */
export async function installAgentSkill(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.installAgentSkillParams,
  body: API.SkillInput,
  options?: RequestOptions,
) {
  const { pid: param0, ...queryParams } = params;
  return request<API.SkillVersion>(`/api/projects/${param0}/agent/skills`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    params: { ...queryParams },
    data: body,
    ...(options || {}),
  });
}

/** 启停指定 Skill 版本 POST /api/projects/${param0}/agent/skills/${param1}/versions/${param2}/enabled */
export async function setAgentSkillEnabled(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.setAgentSkillEnabledParams,
  body: API.SkillEnabledRequest,
  options?: RequestOptions,
) {
  const { pid: param0, id: param1, version: param2, ...queryParams } = params;
  return request<API.SkillVersion>(
    `/api/projects/${param0}/agent/skills/${param1}/versions/${param2}/enabled`,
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

/** 发布或撤回指定 Skill 版本 POST /api/projects/${param0}/agent/skills/${param1}/versions/${param2}/publication */
export async function publishAgentSkill(
  // 叠加生成的Param类型 (非body参数swagger默认没有生成对象)
  params: API.publishAgentSkillParams,
  body: API.SkillPublication,
  options?: RequestOptions,
) {
  const { pid: param0, id: param1, version: param2, ...queryParams } = params;
  return request<API.SkillVersion>(
    `/api/projects/${param0}/agent/skills/${param1}/versions/${param2}/publication`,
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

/** 列出已发布的公开技能 GET /api/skills/catalog */
export async function listExploreSkills(options?: RequestOptions) {
  return request<API.SkillVersion[]>("/api/skills/catalog", {
    method: "GET",
    ...(options || {}),
  });
}
