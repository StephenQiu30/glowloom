# Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计

> **状态**：2026-12-07 · 架构设计评审稿（待评审确认后执行全栈改造）。
> **关联文档**：[需求39 · Agent 模式视频媒体生产闭环与 Skill 运行时治理需求](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) · [PRD40 · Agent 模式视频媒体生产闭环与 Skill 运行时治理](../prd/40-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](56-Agent意图识别与工具调用及任务编排架构设计.md) · [设计48 · Agent 服务 Pi 架构与技术选型](48-Agent服务Pi架构与技术选型设计.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与 RAG 协同](53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](55-Agent短期记忆与长期记忆架构设计.md)

本设计承接[需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md)的全部软件需求规格（`FR-MEDIA-01`～`08`、`NFR-MEDIA-01`～`04`、`DR-MEDIA-01`、`IR-MEDIA-01`），作为[设计56](56-Agent意图识别与工具调用及任务编排架构设计.md)与[设计48](48-Agent服务Pi架构与技术选型设计.md)的专项补强设计，打通 **Go MCP 多参考视频报价 → Skill 运行时工具契约与向量治理 → 意图/工具/DAG 审批与审计一致性 → 前端对话内视频实时播放与画布采用** 全链路闭环。

---

## 1. 设计目标、约束与对应规格

### 1.1 设计目标

1. **打通 Agent 模式全模态视频/图片生产能力**：让 Agent 不仅能做纯文生图/文生视频，还能原生调用 `media_inputs` 完成图生视频（`image2video`）、首尾帧生视频、多参考生视频（`omni_reference`）与参考图生图（`image2image`），并修复分镜报价确认与画布快照读取断点。
2. **根治 Skill 运行时 5 类高危缺陷**：彻底消除“选方法型 Skill 清空工具”“`canvas-scene-builder` 100% 崩溃”“生产默认配置丢弃本地 Skill 兜底”“单 Skill 向量投毒”“33 个 Skill 5K Token 绕过预算”五大运行时故障，并将核心生产技能对齐平台原生 MCP 协议。
3. **加固意图路由、工具白名单、DAG 审批与审计落库**：确保全量真实 Go MCP 工具名与裁剪器 100% 对齐，自然语言视频表达精准命中，DAG 内触发计费审批时步骤优雅挂起为 `waiting_approval`，完整编排审计在收口阶段落库。
4. **完善前端对话内审批与视频交付体验**：审批前展示清晰报价摘要，审批后直接在当前对话流渲染单条/批量 `<TaskDetail>` 实时轮询进度与内嵌视频播放器，并支持真实画幅展示与一键采用回画布。

### 1.2 对应需求规格与职责分工

| 规格来源 | 覆盖条目 | 本设计承接职责 | 所属服务层 |
| --- | --- | --- | --- |
| [需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) | `FR-MEDIA-01`、`FR-MEDIA-02`、`DR-MEDIA-01` | Go MCP `quoteInput.MediaInputs` 透传、分镜 `ConfirmKey` 兼容、`productionOperationsSnapshot` 兼容 | Go Backend（`backend/internal/app/agent/`） |
| [需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) | `FR-MEDIA-03`、`FR-MEDIA-06`、`FR-MEDIA-07`、`IR-MEDIA-01` | 意图正则扩展、全量工具白名单对齐、DAG `waiting_approval` 挂起、`context_manifests` 延后落库、`shot_delivery` 门禁、`PipelineRegistry` 桥接 | Agent Runtime（`agent/src/modules/orchestration/`、`tool-calling/`、`session/`） |
| [需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) | `FR-MEDIA-04`、`FR-MEDIA-05`、`NFR-MEDIA-02` | `toolsFor([])` 修复、`canvas-scene-builder` 前缀与 `effect` 修复、`main.ts` Provider 兜底与去重、全量 Skill 向量索引、`skillInventoryText` 纳管预算、清理 `canvas-drafts.helper.ts`、`short-drama-produce` 协议更新 | Agent Skill Runtime（`agent/src/modules/skill/`、`agent/resources/skills/`、`agent/src/main.ts`） |
| [需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) | `FR-MEDIA-08` | 审批卡片去误导、审批后单条/批量 `<ConversationResults>` 视频播放与 `onAdopt` 采用、`params.ratio` 兼容、`generationKind` 可选 Skill | Frontend（`frontend/src/components/conversations/`、`generation/`） |

### 1.3 不可违背的架构约束与未知项

1. **资金与权限唯一权威（`NFR-MEDIA-01`）**：Go AI Gateway 保持唯一报价冻结、素材归属鉴权、余额核验与扣费结算权威；`operation_confirm`、`operation_batch_confirm` 及未接 Temporal 的 `shot_delivery_propose`/`shot_delivery_create` 绝不暴露给 LLM。
2. **零新增 PostgreSQL DDL（`NFR-MEDIA-03`）**：不新建表、不修改表结构，完全兼容历史运行快照与事件。
3. **模块边界与生成契约（`NFR-MEDIA-04`）**：Agent 严守 `module-boundaries.test.ts`（kebab-case 角色后缀、无循环依赖、Temporal 沙箱纯净）；前端不手写业务 HTTP 请求、不手改 `src/api/`。
4. **待确认事项（`OPEN-MEDIA-01`）**：首批通过前端 `<TaskDetail>` 实时轮询播放 + `onAdopt` 一键采用回画布形成闭环；二期再评估是否在 Temporal 增设 `waiting_delivery` 自动写回画布节点开关。

---

## 2. 关键场景与流程

### 2.1 Agent 模式视频生成（含图生视频 / 首尾帧）端到端闭环

```mermaid
sequenceDiagram
  autonumber
  actor Creator as 创作者
  participant FE as 前端对话工作台
  participant Go as Go 业务控制面与 MCP
  participant Agent as Agent 编排引擎
  participant Temporal as Temporal 审批工作流
  participant GW as Go AI Gateway 异步执行器

  Creator->>FE: 输入“帮我把镜头1生成5秒视频”（附首帧参考图或画布节点）
  FE->>Go: POST /agent/sessions/:sid/runs（携带 media_preferences / media_pins）
  Go->>Agent: StartRun（冻结上下文与授权）
  Agent->>Agent: IntentRouter -> media_generation / planned_dag
  Agent->>Agent: ToolOrchestrator 保留 catalog_models / operation_quote / media_list / canvas_inspect
  Agent->>Go: MCP catalog_models(capability="video.generate")
  Go-->>Agent: 可用视频模型、模式(image2video/text2video)与角色约束
  Agent->>Go: MCP operation_quote(model_key, mode="image2video", media_inputs=[{role:"first_frame", media_asset_id}])
  Go-->>Agent: 冻结报价 operation_id + quote_micros + expires_at
  Agent->>Go: MCP operation_propose(operation_id)
  Agent->>Agent: 置 approvalHandedOff=true，发射 plan.step.updated(waiting_approval) 并挂起
  Agent->>Temporal: 启动 creativeApprovalWorkflow(runId)
  Temporal-->>FE: SSE agent.state(waiting_approval) + 清晰报价摘要卡片
  Creator->>FE: 点击「批准方案」
  FE->>Go: POST /runs/:rid/commands(approve)
  Go->>Agent: DeliverControls -> Signal Temporal
  Temporal->>Go: MCP operation_confirm(operation_id)（兼容分镜 ConfirmKey）
  Go->>GW: 扣费预留并入队异步视频生成任务
  Go-->>Temporal: 返回 confirmation(operation_id, reservation_id)
  Temporal->>Agent: publishConfirmation -> run.completed(携带 operation_id / items)
  FE->>FE: ConversationThread 从 run.completed 提取 operation_id 挂载 ConversationResults
  loop 每 3 秒轮询直到成片就绪
    FE->>GW: getOperation(operation_id)
    GW-->>FE: 进度 / 成片 video asset
  end
  FE-->>Creator: 对话内直接播放生成视频 + 一键「采用到画布」
```

### 2.2 Skill 运行时加载、工具契约与向量推荐闭环

```mermaid
flowchart TB
  Start["启动 / Run 请求进入"] --> Reg["DynamicSkillRegistryService\n优先级: DB 优先 > Mounted > Local 兜底"]
  Reg --> Branch{"用户是否显式勾选 Skill?"}
  Branch -->|"是: 领域契约 Skill\n如 canvas-scene-builder"| DomainCheck["pinBusinessToolSchemas\n兼容裸名 canvas_* 与 glowloom_*\n校验非 billable read/write 效应"]
  Branch -->|"是: 方法型 Skill\n如 short-drama-produce"| MethodCheck["allowedTools=[] 时不清空工具\n走 Role ∩ Intent 裁剪"]
  Branch -->|"否: 未选 Skill"| Unpinned["IntentRouter + PrivateVectorIndex.searchSkills\n(全量目录索引，防单条投毒)"]
  Unpinned --> Budget["ContextAssembler.skillInventoryText\n纳入 TokenBudget；direct 问答跳过注入"]
  DomainCheck --> Exec["PiProducer / TaskOrchestrator 执行"]
  MethodCheck --> Exec
  Budget --> Exec
  Exec --> Finish["收口: 写入完整 ContextManifest.orchestration\n+ 异步全量刷新 Skill 向量索引"]
```

---

## 3. 架构分层与模块边界

本次改造严格沿现有四层边界定点修复，不新增跨层耦合：

| 层级 | 涉及模块与文件 | 职责边界 |
| --- | --- | --- |
| **Go 控制面与 MCP 工具层** | `backend/internal/app/agent/{creation.go,gateway_tools.go,goal_completion.go}` | 维护 `quoteInput.MediaInputs` Schema 与网关透传、Agent 渠道分镜确认鉴权与画布快照兼容，保持 Go 唯一业务事实权威。 |
| **Agent Skill 运行时层** | `agent/src/main.ts`、`agent/src/modules/skill/{skill-contract.adapter.ts,skill-parser.service.ts,skill-domains.loader.ts}`、`agent/src/modules/session/canvas-drafts.helper.ts`、`agent/resources/skills/short-drama-produce/SKILL.md` | 负责 Skill 目录兜底发现、工具名称/效应契约解析、方法型 Skill 工具保留、预算化技能清单与平台原生生产指令。 |
| **Agent 编排与记忆审计层** | `agent/src/modules/orchestration/{intent-router.service.ts,task-planner.service.ts,task-orchestrator.service.ts}`、`agent/src/modules/tool-calling/{tool-orchestrator.service.ts,tool-policy.service.ts}`、`agent/src/modules/session/{session.service.ts,media-planning.helper.ts}`、`agent/src/modules/pi/pi-producer.service.ts` | 负责自然语言视频意图识别、全量 MCP 工具域白名单对齐、`shot_delivery` 门禁、DAG 审批挂起同步、静态 `PipelineRegistry` 桥接、全量 Skill 向量索引与完整 `ContextManifest` 审计落库。 |
| **前端对话与生成展示层** | `frontend/src/components/conversations/{conversation-state.ts,conversation-thread.tsx,conversation-result.tsx,use-conversation.ts}`、`frontend/src/components/generation/task-detail.tsx` | 负责审批态报价清晰展示、审批后单条/批量视频任务内嵌轮询与播放、画布采用回调、视频 `ratio` 比例还原与可选 Skill 放开。 |

---

## 4. 核心技术契约与详细设计

<a id="go-mcp-media"></a>

### 4.1 Go MCP 媒体生产协议与确认一致性

1. **`quoteInput` 补齐 `MediaInputs`（`FR-MEDIA-01`）**：
   - 在 `backend/internal/app/agent/creation.go` 的 `quoteInput` 新增：
     ```go
     MediaInputs []operationhttp.QuoteMediaInput `json:"media_inputs,omitempty"`
     ```
   - `commandSchema(quoteInput{})` 将自动为 `operation_quote` 和 `operation_batch_quote` 导出 `media_inputs` 数组 Schema（含 `role`、`media_asset_id`、`subject_binding_id`）。
   - 在 `backend/internal/app/agent/gateway_tools.go` 的 `gatewayItem` 构造 `operationhttp.QuoteItemRequest` 时传入 `MediaInputs: input.MediaInputs`。Go AI Gateway 既有的项目素材权限校验、主体冻结绑定解析和模式角色校验将自动生效，零安全降级。
2. **分镜报价确认 `ConfirmKey` 修复（`FR-MEDIA-02`）**：
   - `confirmOperation`（`backend/internal/app/agent/creation.go`）在调用 `creation.Confirm` 前已通过 `ApprovedProposalInTransaction` 与 `checkQuoteOwner` 强验证审批身份与运行归属。
   - 若对应 `ai.creation` 记录存在非空 `confirm_key`（分镜场景 `source.shot_id != nil`），在事务内读取该报价的 `confirm_key` 并传给 `creation.Confirm`，或允许 `Origin == "agent_creation"` 在校验通过后使用 `confirm_key` 完成确认，确保单镜生成 100% 可确认。
3. **画布会话 `productionOperationsSnapshot` 兼容（`FR-MEDIA-02`）**：
   - `backend/internal/app/agent/goal_completion.go` L105 将判断从：
     `g.Scope.CanvasID != nil && (task.Source == nil || task.Source.CanvasID != *g.Scope.CanvasID)`
     收紧为仅拦截跨画布越界：
     `g.Scope.CanvasID != nil && task.Source != nil && task.Source.CanvasID != *g.Scope.CanvasID`。

<a id="skill-runtime-governance"></a>

### 4.2 Skill 运行时治理与契约统一

1. **修复方法型 Skill 清空 MCP 工具（`FR-MEDIA-04`）**：
   - `agent/src/modules/session/session.service.ts` L1794–1798：
     ```ts
     const declaredAllowedTools =
       explicitlySelected && !domain
         ? packages.flatMap((pkg) => pkg.allowedTools)
         : [];
     const modelTools = toolsFor(
       declaredAllowedTools.length > 0 ? declaredAllowedTools : undefined,
     );
     ```
   - 同时保留 `ToolPolicyService` + `ToolOrchestratorService` 权限与意图域裁剪，确保勾选 `short-drama-produce`、`short-drama-video-prompts` 等方法型 Skill 时既可正常调用 `catalog_models`/`operation_quote`/`canvas_inspect` 等授权工具，又不突破角色安全边界。
2. **修复 `canvas-scene-builder` 前缀与 `effect` 契约（`FR-MEDIA-04`）**：
   - `pinBusinessToolSchemas`（`session.service.ts` L361）：按 `session?.tools[tool.name] ?? session?.tools['glowloom_' + tool.name]` 查找，兼容无 `glowloom_` 前缀的 Canvas MCP 工具键。
   - `skill-contract.adapter.ts` + `pinBusinessToolSchemas`：当工具来自内置已审核 Skill 的 `glowloom.tools` 声明时，由 `pinBusinessToolSchemas` 从 Go MCP 权威 `_meta.effect` 读取并锁定为 `'read'` 或 `'write'`（严格拒绝 `'billable'` 与确认类工具，且 `studioPhrases` 自动匹配路径保持纯只读红线），让 `canvas-scene-builder` 的 `canvas_create_scene` / `canvas_patch_nodes` 正常通过 `domainTools` 校验。
3. **修复生产 Skill 兜底加载与 `SkillModule` 去重（`FR-MEDIA-04`）**：
   - `agent/src/main.ts` L209–215：始终将 `localProvider` 与 `mountedProvider` 传入 `DynamicSkillRegistryService`（利用其内部已有的 `[local, mounted, db]` 合并顺序，在 `localOverride=false` 时 DB 仍覆盖 Local，未同步 DB 时自动回退内置 33 个 Skill）；移除 L584 重复且未使用的第二个 `DynamicSkillRegistryService` 构造。
4. **修复 Skill 向量单条投毒、预算化清单与遗留冲突（`FR-MEDIA-05`）**：
   - `persistPostRunMemoryAndSkills`：改用 `this.dynamicSkills.discover(params.identity.projectId)` 获取完整目录后构建 `SkillIndexDocument[]`（携带真实 `version`、`deliveryKind` 与 `studioPhrases`），仅当全量目录哈希变化时写入 `PrivateVectorIndexService.indexSkills`；同样在 `IntentRouterService` 入参中透传完整目录摘要而非单条 `packages`。
   - `PiProducer` 与 `ContextAssemblerService`：在 `direct` 纯问答轮次不注入全量 33 Skill 清单；在非直答未选 Skill 轮次，将精简版（Top 推荐 + 同入口单行摘要）经 `ContextAssemblerService.skillInventoryText` 纳入 `TokenBudgetService` 核算，防止约 5K Token 静默溢出。
   - `canvas-drafts.helper.ts`：删除遗留硬编码 `skills` 表（`episode-script-analysis` / `chapter-asset-extraction` / `short-drama-storyboard`），完全以 `glowloom.delivery === 'canvas-cards'` 为唯一事实来源。
   - `session.service.ts`：优先采用 `domain?.runtime?.reasoningEffort`（如 `canvas-scene-builder` 的 `medium`），缺省再按 `deliveryKind` 推导。
   - `agent/resources/skills/short-drama-produce/SKILL.md`：更新核心执行说明，明确在织光平台内优先调用 `catalog_models` → `operation_quote` / `operation_batch_quote`（含 `media_inputs`）→ `operation_propose` / `operation_batch_propose` 完成报价与人工审批。

<a id="orchestration-hardening"></a>

### 4.3 意图路由、工具白名单、DAG 审批与审计加固

1. **全量 Go MCP 工具白名单对齐表（`FR-MEDIA-03`）**：

   | 意图域 | 必须保留的真实 Go MCP / 内置工具模式 |
   | --- | --- |
   | `media_generation` | `catalog_models`、`operation_quote`、`operation_propose`、`operation_batch_quote`、`operation_batch_propose`、`operation_task`、`media_list`、`media_image_inspect`、`media_reference_inspect`、`media_export_create`、`media_export_get`、`subject_list`、`subject_get`、`canvas_inspect`、`canvas_get`、`canvas_list`、`canvas_commands`、`script_workspace` |
   | `knowledge_research` | `search_and_verify_project_knowledge`、`search_project_evidence`、`read_project_evidence`、`script_workspace`、`script_sources`、`script_excerpt_read`、`episode_plan`、`subject_list`、`subject_get`、`bible_*`、`media_list`、`media_image_inspect`、`media_reference_inspect` |
   | `script_creation` | `script_*`、`episode_*`、`shot_*`、`bible_*`、`storyboard_*`、`project_evidence`、`search_and_verify_project_knowledge`、`canvas_draft*`、`canvas_append_drafts`、`canvas_inspect`、`subject_*` |
   | `canvas_design` | `canvas_*`、`media_list`、`media_image_inspect`、`search_and_verify_project_knowledge`、`project_evidence`、`subject_list` |
   | 永不暴露给 LLM | `operation_confirm`、`operation_batch_confirm`、`shot_delivery_propose`、`shot_delivery_create`（未接 Temporal 前门禁拦截） |

2. **自然语言媒体/视频意图增强与 `mediaPlanningContext` 常驻（`FR-MEDIA-03`）**：
   - 扩展 `intent-router.service.ts` `media_generation` 规则，支持修饰词间隔表达：`生成.{0,12}(?:视频|图片|图|画面|配音|音效|音乐)|(?:做|拍|出|转)(?:一段|一条|个)?\d*秒?(?:动态)?视频|图生视频|文生视频|首尾帧|图生图|导出成片|批量生成|报价`。
   - `media-planning.helper.ts`：只要 `catalog_models` 与报价工具同时可用（即使 `manifest.media_preferences === undefined`）即输出标准规划指引，明确告知 canonical `capability`（`video.generate` / `image.generate`）、`mode`（`text2video` / `image2video` / `omni_reference` / `text2image` / `image2image`）及 `media_inputs` 传参方法。
3. **DAG 审批挂起状态同步与完整审计落库（`FR-MEDIA-06`、`FR-MEDIA-07`）**：
   - 在 `executeRun` 维护 `let approvalHandedOff = false`，当 `operation_propose` / `operation_batch_propose` 调用 `handOffApproval` 时置为 `true`；在 `TaskOrchestratorService` 的 `runStep` 回调中捕获 abort 且检测到 `approvalHandedOff === true` 时返回 `{ text: '已提交生成报价提案，等待创作者确认。', waitingApproval: true }`，触发 `plan.step.updated (status: 'waiting_approval')`，避免前端步骤卡片卡死在 `running`。
   - 将 `this.contextMemory.recordContextManifest(...)` 移至 `generateText` 即将返回前的统一收口逻辑（`finally` 或各返回分支汇合点），确保 `orchestrationAudit` 内的 `taskPlanId`、`planStepCount`、`replanCount`、`criticAdjusted` 全部持久化到 PostgreSQL。
   - 在 `session.service.ts` 接入 `PipelineRegistry`：当 `input.manifest.pipeline_id` 指定已注册静态管线时，经 `TaskPlannerService.buildPlan({ staticPipeline })` 统一进入 `TaskOrchestratorService` 执行。

<a id="frontend-video-loop"></a>

### 4.4 前端对话内视频播放与审批体验闭环

1. **提取已确认单条与批量 `operation_id` 渲染 `<ConversationResults>`（`FR-MEDIA-08`）**：
   - 在 `frontend/src/components/conversations/conversation-state.ts` 新增纯函数 `readCompletedOperationIds(payload: unknown): string[]`，同时兼容解析：
     - 单条确认：`payload.operation_id`（UUID）；
     - 批量确认：`payload.items[].operation_id`（UUID 列表，去重保序）。
   - `ConversationResults` 扩展接收 `operationIDs?: string[]` 及可选 `onAdopt?: (output: API.OperationOutput) => void`（透传给 `<TaskDetail>`），使得创作者批准单条或批量视频/图片生成后，**无需离开对话页**，在原消息下方直接看到每条任务的实时排队/渲染进度、成片 `<video>` 播放器、下载与一键采用回画布。
2. **修复 `waiting_approval` 误显示“暂无可预览结果”与 `params.ratio` 画幅（`FR-MEDIA-08`）**：
   - 移除 `conversation-thread.tsx` L933–941 在 `waiting_approval` 卡片内对未确认 `operation_id` 挂载 `<ConversationResults>` 的行为，改为直接展示清晰的待确认提案说明与预估费用，杜绝“尚未批准就提示暂无可预览结果”。
   - `frontend/src/components/generation/task-detail.tsx` L273–274 兼容读取 `task?.params?.aspect_ratio ?? task?.params?.ratio`，确保 Seedance/Ark 等模型生成的竖屏/横屏视频以正确画幅呈现。
3. **优化 `generationKind` 入口体验（`FR-MEDIA-08`）**：
   - 放宽 `frontend/src/components/conversations/use-conversation.ts` L477 在 `generationKind` 模式下未手动选 Skill 时的硬拦截，允许用户不勾选特定 Skill 直接描述需求，由 Agent 意图路由 + `catalog_models` 自动规划执行。

---

## 5. 故障降级、安全红线与观测审计

| 场景 | 保护与降级策略 |
| --- | --- |
| 模型在 `media_inputs` 中传入伪造或跨项目 `media_asset_id` | Go 网关事务内校验项目与作用域归属，直接拒绝并返回结构化错误，不产生任何预留扣费。 |
| 生产环境未提前运行 `pnpm skills:sync` | `DynamicSkillRegistryService` 自动回退 `localProvider` 加载内置 33 个 Skill，服务零降级可用。 |
| Milvus 不可用或嵌入模型未就绪 | `PrivateVectorIndexService.searchSkills` 自动使用全量目录词法匹配，不阻塞意图路由，也不发生单条投毒。 |
| `planned_dag` 中间步骤触发 `operation_propose` | `approvalHandedOff` 标记驱动当前步骤优雅转 `waiting_approval` 并停止后续未审批步骤，绝不静默跳过或继续消费工具预算。 |
| `shot_delivery_propose`/`shot_delivery_create` 尚未接入 Temporal | 由 `ToolPolicyService` 硬拦截，不向模型暴露，防止触发 Go 审批屏障死锁。 |

---

## 6. 验证策略与上线门禁

1. **Go 后端验证**：
   - 新增/扩展 `backend/internal/app/agent/` 单元测试覆盖：`quoteInput` 携带 `media_inputs` 透传、分镜 `source.shot_id` 报价的 `confirmOperation` 成功确认、画布会话 `task.Source == nil` 的 `productionOperationsSnapshot` 正常返回。
   - 全量运行 `go test ./internal/agent/... ./internal/app/agent/...`。
2. **Agent 服务验证**：
   - 扩展 `agent/tests/orchestration-engine.test.ts` 与 Skill 运行时测试，覆盖：全量真实 Go MCP 工具名在 `ToolOrchestratorService` 的域归属回归校验、“帮我把镜头1生成5秒视频”命中 `media_generation`、方法型 Skill（`allowedTools=[]`）不清空 MCP 工具、`canvas-scene-builder` 裸名查找 + `write` 效应校验通过、DAG 审批挂起发射 `waiting_approval`、`recordContextManifest` 包含完整 `taskPlanId`/`criticAdjusted`、以及全量目录 Skill 索引防投毒。
   - 全量运行 `pnpm run typecheck && pnpm run build && pnpm run lint && pnpm test`（含 `module-boundaries.test.ts`）。
3. **前端验证**：
   - 新增/扩展 `frontend/tests/unit/task-plan-state.test.ts` 覆盖 `readCompletedOperationIds`（单条与批量去重）及 `waiting_approval` / `run.completed` 状态转换。
   - 运行 `pnpm exec tsc --noEmit && pnpm exec eslint ... && pnpm test`。

---

[设计导航](00-设计导航.md) · [需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) · [PRD40](../prd/40-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac)
