# Agent 模式视频媒体生产闭环与 Skill 运行时治理需求

> 2026-12-07 · 需求评审稿。面向织光（Glowloom）创作者、短剧制作团队与全栈平台研发，定义 Agent 模式下视频/图片媒体生产端到端闭环（含图生视频、首尾帧、多参考、审批后对话内实时进度播放与画布采用）、33 个内置 Skill 运行时工具契约治理，以及意图识别/工具裁剪/DAG 审批与审计一致性的软件需求规格（SRS）。
>
> **关联文档**：[主设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md) · [产品交付 PRD40](../prd/40-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac) · [需求38 · Agent 意图识别与工具调用及任务编排需求](38-Agent意图识别与工具调用及任务编排需求.md) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/56-Agent意图识别与工具调用及任务编排架构设计.md) · [设计48 · Agent 服务 Pi 架构与技术选型](../design/48-Agent服务Pi架构与技术选型设计.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与项目取证](../design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · 实施计划：`Plan 待立项（待确认）`

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

在完成 **L0–L3 短期与长期记忆（设计55）**、**项目取证与引用防伪** 以及 **两级意图识别与 DAG 任务编排（设计56）** 后，织光（Glowloom）于 2026-12-07 对 **意图识别、工具编排、全部 33 个内置 Skill 与 Agent 模式视频/媒体生成任务** 进行了端到端全栈源码巡检（基线提交 `e56b34bb4`）。巡检暴露出一组横跨 Go 业务控制面、Agent 运行时与前端对话工作台的真实断层：创作者在 Agent 模式下无法通过 MCP 完成图生视频/首尾帧视频生成、选中内置方法型 Skill 会导致 MCP 工具被全部清空、审批视频报价后对话流看不到生成进度与成片播放器、部分域 Skill（如 `canvas-scene-builder`）因前缀与读写属性失配必定失败。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 创作者 / 导演 / 编剧 | 在对话或画布中用自然语言（如“帮我把镜头1生成5秒视频”或附带首帧/参考图）即可由 Agent 自动查模型、报价、审批并在对话内实时看到进度与可播放成片，并一键采用回画布 | 任何扣费生成仍强制走人工确认；不出现“审批前误报暂无结果、审批后无成片展示”的割裂体验 |
| 短剧与画布协作团队 | 勾选任意内置 Skill（如 `canvas-scene-builder`、`short-drama-produce`、`short-drama-storyboard`）都能稳定执行且不丢失 MCP 业务/画布工具，分镜报价与画布会话快照不冲突 | 严守 Go 权限控制面、四重工具权限交集与项目作用域隔离 |
| Agent 与全栈平台研发 | 消除 Go MCP 真实工具名与 Agent 裁剪白名单漂移、消除生产部署 Skill 目录丢失、消除 Skill 单项偏置与 ~5K Token 无预算消耗、保证编排审计完整落库 | 零新增 PostgreSQL DDL；严格维持 Go 唯一资金/权限权威与 Temporal HITL 边界 |

### 1.2 系统边界与外部依赖

- **本系统负责**：
  1. **Go MCP 媒体生产协议补齐**：`operation_quote` / `operation_batch_quote` 透传 `media_inputs`（支撑 `image2video`、`first_last_frame`、`omni_reference`、`image2image` 等多参考媒体模式）；修复分镜报价确认 `ConfirmKey` 冲突与画布会话无 `source` 报价导致的 `RunSnapshot` 失败。
  2. **Skill 运行时治理与契约统一**：修复内置方法型 Skill 被勾选时清空 MCP 工具的缺陷；修复 `canvas-scene-builder` 等含写工具域 Skill 的名称查找与 `effect` 契约校验；保证 DB 优先且 Local/Mounted 兜底加载；按当前授权 Skill 目录匹配；将未选 Skill 时的技能清单纳入 Token 预算并清理遗留硬编码劫持与旧 CLI 脚本误导指令。
  3. **意图识别、工具裁剪与 DAG 审批一致性加固**：对齐 `ToolOrchestratorService` / `TaskPlannerService` 白名单与全量真实 Go MCP 工具名；扩展自然语言视频/图片意图规则；补齐 `planned_dag` 审批挂起时的步骤 `waiting_approval` 状态同步与 `context_manifests` 完整落库；接通静态 `PipelineRegistry` 桥接与 `shot_delivery` 边界收口。
  4. **前端 Agent 模式视频生成与结果闭环**：审批前展示清晰报价摘要（避免误显示“暂无可预览结果”）；审批通过后从 `run.completed`（单条与批量）在对话流内直接挂载 `<TaskDetail>` 实时轮询进度、内嵌播放生成视频并支持采用回画布；修正 `params.ratio` 比例展示与 `generationKind` 入口体验。
- **外部依赖与不越界红线**：
  - **资金与模型目录权威**：所有计费报价、模型能力校验、配额预留与扣费结算仍由 Go AI Gateway 唯一裁决，Agent 严禁绕过 `operation_propose` / Temporal HITL 直接确认计费任务。
  - **零新增业务库 DDL**：不新增 PostgreSQL 表或列；所有运行期状态复用现有 `agent.service_runs`、`agent.context_manifests` JSONB、`ai.creation` / `ai.quote` 及现有 SSE / `run.completed` 协议。

### 1.3 现状断层与代码实证

以下保留 2026-12-07 的原始巡检。2026-12-19 已按新提交复核[对话输入、工具、媒体报价、结果和恢复](../research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-audit)。判断当前差距时请同时核对两次观察的版本。

基于 2026-12-07 主线源码（`e56b34bb4`）全栈核查，共定位 9 类核心断层：

| 问题 ID | 严重度 | 谁在什么场景遇到问题 | 现状、影响与代码证据 |
| --- | --- | --- | --- |
| `PROB-MEDIA-01` | **P0** | 创作者在 Agent 模式发起图生视频、首尾帧生视频或参考图生图时 | Go 网关 `QuoteItemRequest`（`backend/internal/execution/operation/adapter/http/handler.go` L65–88）支持 `MediaInputs`，但 Agent MCP `quoteInput`（`backend/internal/app/agent/creation.go` L136–144）与 `gatewayItem`（`gateway_tools.go` L100–106）完全缺失 `media_inputs` 字段且 `decode` 开启 `DisallowUnknownFields()`，导致 Agent 模式只能做纯文生图/文生视频。 |
| `PROB-MEDIA-02` | **P0** | 创作者在对话中用自然语言发起视频/图片生成或查阅剧本时 | `ToolOrchestratorService`（`agent/src/modules/tool-calling/tool-orchestrator.service.ts` L37–76）与 `TaskPlannerService`（`task-planner.service.ts` L430–435）的 `MEDIA_TOOL_PATTERNS` 误用 `/model_/` 漏掉真实工具 `catalog_models` 与 `operation_task`、`media_export_*`、`canvas_inspect`，`RESEARCH_TOOL_PATTERNS` 漏掉 `script_workspace`/`script_sources`；且 `intent-router.service.ts` L45 仅匹配字面 `生成视频`，无法匹配“帮我把镜头1生成5秒视频”等常见表达。 |
| `PROB-MEDIA-03` | **P0** | 创作者勾选任意内置方法型 Skill（如 `short-drama-produce`、`short-drama-video-prompts`、`novel-storyboard`）时 | `pinSkill(..., publish = true)`（`skill-definition.loader.ts` L184）将 `allowedTools` 置为 `[]`，而 `session.service.ts` L1794–1798 将空数组 `[]`（JS 中为 truthy）传入 `toolsFor(allowlist)`，导致 `filterToolsByAllowlist(rawTools, [])` 清空 100% 的业务与画布 MCP 工具；且 `short-drama-produce/SKILL.md` 正文仍指引模型运行本地不存在的 `production_tool.py` CLI。 |
| `PROB-MEDIA-04` | **P0** | 创作者勾选 `canvas-scene-builder` 技能或在未手工运行 `skills:sync` 的生产环境中启动 Agent 时 | ① `session.service.ts` L361 的 `pinBusinessToolSchemas` 仅查 `session.tools['glowloom_' + tool.name]`，漏掉无前缀的 Canvas MCP 工具键（`canvas_read_guide` 等）；② `skill-contract.adapter.ts` L67 硬编码 `effect: 'read'`，与 Go 注册的 `canvas_create_scene`/`canvas_patch_nodes`（`effect: 'write'`）冲突，导致 100% 抛出 `domain_dependency_unavailable`；③ `main.ts` L210 在配置 `businessGrpcAddr` 且 `skillLocalOverride=false` 时直接丢弃 `localProvider` 与 `mountedProvider`，未同步 DB 时全部 33 个内置 Skill 消失。 |
| `PROB-MEDIA-05` | **P0** | 创作者在对话流中点击「批准方案」或「确认全部 N 项」执行视频/图片生成后 | ① `publishConfirmation`（`session.service.ts` L1202–1231）仅向 `run.completed` 写 `operation_id`/`items` 与一句纯文本，未产出 `kind: "operation"` 消息；前端 `conversation-thread.tsx` L823 `<ConversationResults>` 未读取 `run.completed` 中的 `operation_id`s，导致批准后对话内完全看不到生成进度、视频播放器与采用按钮；② 批准前（`waiting_approval`）把 `quoted` 状态的 `operation_id` 丢给 `<TaskDetail>`（L933–941），误展示“暂无可预览结果”；③ 带 `source.shot_id` 的报价在 `confirmOperation`（`creation.go` L314）必因 `ConfirmKey` 不匹配报 `ErrConflict`；④ 画布会话中无 `source` 的报价确认后会导致 `productionOperationsSnapshot`（`goal_completion.go` L105）返回 `ErrNotFound`。 |
| `PROB-MEDIA-06` | **P1** | 复合任务（`planned_dag`）推进到计费生成审批步，或事后审计 `context_manifests` 时 | ① `operation_propose` 触发 `controller.abort()` 后，`TaskOrchestratorService` 未捕获审批挂起标记并推送 `plan.step.updated (waiting_approval)`，前端 `TaskPlanCard` 永久卡在“执行中”；② `recordContextManifest`（`session.service.ts` L2436）在 DAG 与 Critic 之前执行，导致 `taskPlanId`/`planStepCount`/`replanCount`/`criticAdjusted` 永远未落库。 |
| `PROB-MEDIA-07` | **P1** | 组织首次带单个 Skill 运行后，后续未选 Skill 请求触发词法推荐或普通问答时 | ① `persistPostRunMemoryAndSkills`（`session.service.ts` L3600）仅索引当轮 `params.skills` 而非全量目录，造成单 Skill 向量投毒（后续所有请求只推荐这 1 个 Skill）；② 未选 Skill 时 `pi-producer.service.ts` L354–356 把 33 个 Skill 全量描述（约 5,000 Token）直接拼进 System Prompt，绕过 `ContextAssemblerService.skillInventoryText` 预算控制；③ `canvas-drafts.helper.ts` L13–17 遗留硬编码在画布会话劫持 `short-drama-storyboard` 强制输出 JSON；④ `glowloom.reasoning_effort` 被写死逻辑忽略。 |
| `PROB-MEDIA-08` | **P1/P2** | 使用 `shot_delivery`、静态 `PipelineRegistry` 或前端 `generationKind` 自由生视频时 | ① `shot_delivery_propose`/`shot_delivery_create` 已在 Go MCP 注册但未接入 Agent Temporal 审批与 `state.production`，被模型误调会锁死屏障；② `PipelineRegistry` 尚未接入 `SessionService` + `TaskPlannerService`；③ `TaskDetail`（`task-detail.tsx` L273）未读取 Seedance/Ark 使用的 `params.ratio`；④ 前端 `use-conversation.ts` L477 在 `generationKind` 模式下硬拦截未手动选 Skill 的请求。 |

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认来源或待确认事项 |
| --- | --- | --- | --- |
| `PROB-MEDIA-01`、`PROB-MEDIA-05` | 在 Go MCP `quoteInput` 完整透传 `media_inputs` 并复用网关既有项目素材/主体归属校验；修复 `confirmOperation` 分镜 `ConfirmKey` 校验与 `productionOperationsSnapshot` 的 `task.Source == nil` 兼容；前端在审批前展示清晰报价摘要、审批后从 `run.completed`（单条与批量）直接渲染 `<TaskDetail>` 实时轮询播放视频并提供画布采用入口。舍弃“由 Agent 同步死等视频生成数分钟”，保持异步确认 + 前端/任务态实时轮询的云原生体验。 | [设计57 §2.1、§4.1、§4.4](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#go-mcp-media) | 已确认方向（用户要求先补齐规范文档再全栈落地） |
| `PROB-MEDIA-02`、`PROB-MEDIA-06` | 建立 Go MCP 全量工具名清单与 `ToolOrchestratorService` / `TaskPlannerService` 的精确映射；扩展自然语言视频/图片意图规则（覆盖“生成 N 秒视频 / 图生视频 / 首尾帧 / 导出成片”等）；在 `executeRun` 记录 `approvalHandedOff` 使 DAG 步骤优雅转入 `waiting_approval`；将 `recordContextManifest` 延后至推理收口落库以完整记录编排审计。 | [设计57 §4.3](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#orchestration-hardening) | 已确认方向 |
| `PROB-MEDIA-03`、`PROB-MEDIA-04`、`PROB-MEDIA-07` | 区分“方法型 Skill 未限制工具（`allowedTools.length === 0`）”与“显式最小工具白名单”；统一 `pinBusinessToolSchemas` 兼容裸名 `canvas_*` 与 `glowloom_*` 并支持受控 `write` 工具契约；`main.ts` 始终保留 `localProvider`/`mountedProvider` 兜底且去重 `SkillModule`；`indexSkills` 始终索引全量已发现目录防止单条投毒；将技能清单按预算注入 `ContextAssemblerService.skillInventoryText`（`direct` 跳过）；清理 `canvas-drafts.helper.ts` 死代码、尊重 `glowloom.reasoning_effort` 并升级 `short-drama-produce` 为平台原生 MCP 指令。 | [设计57 §4.2](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#skill-runtime-governance) | 已确认方向 |
| `PROB-MEDIA-08` | 在 Temporal 完整承接 `shot_delivery` 前由 Agent `ToolPolicyService` 安全门禁隔离 `shot_delivery_propose`/`shot_delivery_create` 防止误调锁死屏障；将 `PipelineRegistry` 桥接至 `TaskPlannerService.buildPlan({ staticPipeline })`；修复 `TaskDetail` 读取 `aspect_ratio ?? ratio`；放宽前端 `generationKind` 强选 Skill 拦截为“推荐优先、不选可走平台原生媒体规划”。 | [设计57 §4.3、§4.4](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#frontend-video-loop) | 是否需要二期在 Temporal 内增加 `waiting_delivery` 自动写回画布节点归 `OPEN-MEDIA-01` **待确认**（首批优先通过前端 `onAdopt` 一键采用回画布 + 对话内实时视频播放闭环） |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题或来源 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| `FR-MEDIA-01` | `PROB-MEDIA-01` | Agent 调用 `operation_quote` 或 `operation_batch_quote` 准备图片/视频生成报价时 | **Go MCP 多参考媒体输入透传**：`quoteInput` 支持可选 `media_inputs: [{ role, media_asset_id, subject_binding_id? }]`，经 `gatewayItem` 原样透传至 `operationhttp.QuoteItemRequest`，由统一网关执行项目归属、角色合法性与模型模式（`text2video`、`image2video`、`omni_reference`、`image2image` 等）校验。例外：引用非当前项目或未授权素材 ID 时，由 Go 网关明确拒绝。 | Go 单元测试与报价集成测试 |
| `FR-MEDIA-02` | `PROB-MEDIA-05` | Agent 为带 `source.shot_id` 的分镜或画布会话内无 `source` 的任务提交报价并经用户批准后 | **报价确认与快照一致性**：① `confirmOperation` 对 Agent 渠道已审批的分镜报价（`source.shot_id != nil`）能基于审批记录安全完成确认，不再因 `ConfirmKey` 失配误报 `ErrConflict`；② `productionOperationsSnapshot` 在画布会话内允许 `task.Source == nil` 的本轮操作正常返回快照（仅在 `task.Source != nil` 且 `CanvasID` 不一致时拒绝）。 | Go 单元测试与审批回归测试 |
| `FR-MEDIA-03` | `PROB-MEDIA-02` | 创作者用自然语言发起视频/图片生成、剧本检索或复合任务时 | **意图规则扩展与全量 MCP 工具白名单对齐**：① `IntentRouterService` 扩展 `media_generation` 正则以覆盖带修饰词的“生成 N 秒视频 / 图生视频 / 首尾帧 / 导出成片 / 配音配乐”等高频表达，并结合 `hasMediaPins` 等上下文信号；② `ToolOrchestratorService` 与 `TaskPlannerService` 的各域白名单完整对齐真实 Go MCP 工具名（`MEDIA_TOOL_PATTERNS` 含 `catalog_models`、`operation_task`、`media_export_*`、`canvas_inspect`/`get`/`list`；`RESEARCH_TOOL_PATTERNS` 含 `script_workspace`、`script_sources`；`SCRIPT_TOOL_PATTERNS` 含 `bible_*`、`storyboard_*`）；③ `mediaPlanningContext` 只要存在 `catalog_models` 与报价工具即注入规范指引（含 `media_inputs` 与 canonical `mode` 约定）。 | Agent 单元测试与全量工具矩阵回归测试 |
| `FR-MEDIA-04` | `PROB-MEDIA-03`、`PROB-MEDIA-04` | 创作者勾选内置方法型 Skill、`canvas-scene-builder` 或在生产环境加载 Skill 目录时 | **Skill 运行时工具契约与加载兜底**：① `toolsFor` 仅在 `allowlist && allowlist.length > 0` 时执行白名单裁剪，已发布方法型 Skill（`allowedTools = []`）不再清空 MCP 工具；② `pinBusinessToolSchemas` 兼容裸名 `canvas_*` 与 `glowloom_*` 两种键，`skill-contract.adapter.ts` 支持从 MCP 元数据或 Skill 声明解析受控 `read`/`write` 效应（仍严禁 `billable` 与确认工具），确保 `canvas-scene-builder` 端到端可执行；③ `main.ts` 始终保留 `localProvider` 与 `mountedProvider` 作为 `dbProvider` 兜底（保持 DB 优先），并移除重复构造的未用 `SkillModule` 实例；④ `short-drama-produce/SKILL.md` 升级为平台原生 MCP 生成指引（`catalog_models` → `operation_quote`/`operation_batch_quote` → `operation_propose`/`operation_batch_propose`）。 | Agent 单元测试与 `canvas-scene-builder` 运行时测试 |
| `FR-MEDIA-05` | `PROB-MEDIA-07` | 未选 Skill 对话、多 Skill 词法推荐或使用 `short-drama-storyboard` 等技能时 | **Skill 目录隔离、Token 预算纳管与清理遗留冲突**：① 按本轮授权目录匹配，不持久化推荐索引或将上轮单项当完整目录；② 未选 Skill 时的精简技能清单经 `ContextAssemblerService.skillInventoryText` 纳入 Token 预算，`qa_chat`（`direct`）轮次跳过全量技能清单注入；③ 清理 `canvas-drafts.helper.ts` 遗留硬编码映射，杜绝劫持 `short-drama-storyboard`；④ 运行时优先尊重 Skill 声明的 `glowloom.reasoning_effort`。 | Agent 单元测试与上下文预算测试 |
| `FR-MEDIA-06` | `PROB-MEDIA-06` | `planned_dag` 多步计划执行中触发计费提案审批，或完成规划与 Critic 自检后 | **DAG 审批挂起同步与完整审计落库**：① `runStep` 感知 `operation_propose` / `operation_batch_propose` 的 `approvalHandedOff` 标记，优雅返回 `{ waitingApproval: true }`，驱动 `TaskOrchestratorService` 发射 `plan.step.updated (status: 'waiting_approval')` 并持久化最新计划状态；② 将 `recordContextManifest` 移至推理收口阶段，确保 `taskPlanId`、`planStepCount`、`replanCount` 与 `criticAdjusted` 100% 写入 `agent.context_manifests`。 | Agent 编排单元与集成测试 |
| `FR-MEDIA-07` | `PROB-MEDIA-08` | 编排运行时面对未接 Temporal 的 `shot_delivery` 工具或显式静态 Pipeline 时 | **安全门禁与静态流水线桥接**：① 在 Temporal 承接 `shot_delivery` 前，`ToolPolicyService` / `toolsFor` 安全拦截 `shot_delivery_propose` 与 `shot_delivery_create`，防止模型误调触发 Go 审批屏障死锁；② `SessionService` 支持通过 `PipelineRegistry` 读取已注册静态管线并经 `TaskPlannerService.fromPipelineDefinition` 交由统一 DAG 调度器执行。 | Agent 单元测试 |
| `FR-MEDIA-08` | `PROB-MEDIA-05`、`PROB-MEDIA-08` | 创作者在对话工作台审批单条/批量媒体生成方案、查看生成结果与采用回画布时 | **前端对话内视频生成完整闭环**：① `waiting_approval` 阶段展示清晰的单条/批量报价信息，不再对未确认的 `quoted` 任务挂载 `<TaskDetail>` 误报“暂无可预览结果”；② 审批完成后，`ConversationThread` 从 `run.completed`（单条 `operation_id` 与批量 `items[].operation_id`）及 `kind: "operation"` 消息提取全部已确认任务 ID 传入 `<ConversationResults>`，在对话流内实时轮询进度、播放视频并支持预览/下载；③ 在画布会话中为 `<ConversationResults>` 透传 `onAdopt` 采用能力；④ `<TaskDetail>` 兼容读取 `params.aspect_ratio ?? params.ratio` 还原 Seedance/Ark 视频真实画幅；⑤ 前端 `use-conversation.ts` 在 `generationKind` 模式下允许不强制勾选 Skill 直接提交（交由 Agent 意图路由与原生媒体规划处理）。 | 前端 Jest 单元测试、TypeScript / ESLint 校验 |

### 3.2 非功能需求

| 规格 ID | 维度 | 可量化指标与约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-MEDIA-01` | 资金与权限零越界 | 所有计费确认工具（`operation_confirm`、`operation_batch_confirm`）及未接 Temporal 的 `shot_delivery_*` 严禁暴露给模型；`media_inputs` 素材归属由 Go 事务严格校验，越权引用通过率 = `0%`。 | 策略单测与 Go 边界单测 |
| `NFR-MEDIA-02` | 上下文 Token 效率 | `direct` 纯问答轮次不再注入 33 个 Skill 全量描述，平均每轮节省约 `4,000～5,000` 输入 Token；非直答轮次技能清单受 `TokenBudgetService` 严格截断受控。 | 上下文装配单测 |
| `NFR-MEDIA-03` | 零新增数据库 DDL | 本次全栈修复不引入任何 PostgreSQL 新表或新字段，向后兼容既有历史 `RunSnapshot`、`run.completed` 与 `context_manifests` 记录。 | Schema Diff 检查与既有测试套件 |
| `NFR-MEDIA-04` | 架构边界合规 | Agent 代码通过 `module-boundaries.test.ts`（kebab-case 角色后缀、零循环依赖、Temporal 沙箱隔离）；前端遵守 OpenAPI 生成契约，不手写业务 HTTP 请求。 | 全栈 Lint / Build / 边界测试 |

### 3.3 数据与接口需求

- **`DR-MEDIA-01`（Go MCP `quoteInput` 与 `run.completed` 契约）**：
  - Go MCP `operation_quote` 与 `operation_batch_quote` 单项输入新增可选 `media_inputs?: Array<{ role: string; media_asset_id: string; subject_binding_id?: string }>`，复用 `operationhttp.QuoteMediaInput`。
  - `publishConfirmation` 写入的 `run.completed` 保持既有 `{ decision_id, operation_id, reservation_id }`（单条）与 `{ decision_id, batch_id, items: [{ operation_id, reservation_id }], confirmed_count }`（批量）结构，前端向后兼容解析。
- **`IR-MEDIA-01`（`ContextManifest.orchestration` 与 `TaskPlanCard` 协议）**：
  - `plan.step.updated` 严格支持 `waiting_approval` 状态推送；
  - `agent.context_manifests.manifest.orchestration` 落库时机位于推理收口后，包含完整 `intent`、`prunedToolCount`、`exposedToolCount`、`taskPlanId`、`planStepCount`、`replanCount`、`criticAdjusted`。

## 4. 关键待确认项与来源追溯

| 编号 | 类别 | 内容与建议决策 | 状态 |
| --- | --- | --- | --- |
| `SRC-MEDIA-01` | 需求来源 | 2026-12-07 用户要求在提交设计 56 后全面巡检意图识别、工具编排、Skill 体系与 Agent 模式视频生成链路，并按项目规范先沉淀完整文档链再动手改代码。 | 已确认 |
| `SRC-MEDIA-02` | 调研与设计诉求 | 2026-12-19 用户要求通过 GitHub 详细调研，以 BeefTV 为主要对照，先从设计和调研角度分析怎样通过对话 Agent 生图、生视频，并保证对话内容正确。参见[研究21](../research/21-对话Agent生图与生视频的BeefTV源码对照调研.md)和[对话设计](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#conversation-media)。 | 调研目标已明确，具体方案待评审 |
| `OPEN-MEDIA-01` | 待确认 | 视频/图片任务异步生成完成后，是否需要在 Temporal 增加 `waiting_delivery` 轮询活动并自动往绑定画布插入媒体节点（当前首批方案：审批后在对话流实时轮询播放 + 提供一键采用回画布按钮，避免意外污染协作画布）。 | **待确认**（首批建议先做“对话内播放 + 一键采用回画布”，二期按需开启自动落画布开关） |

---

[需求导航](00-需求导航.md) · [主设计57](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md) · [PRD40](../prd/40-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac)
