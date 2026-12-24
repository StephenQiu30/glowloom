# Agent 模式视频媒体生产闭环与 Skill 运行时治理需求

> 2026-12-07 初稿，2026-12-19 依据 BeefTV 与织光复验修订。本文定义从对话发起媒体制作、跨轮使用结果、审批恢复和明确采用的要求。历史巡检单独保留。
>
> **关联文档**：[主设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md) · [产品交付 PRD40](../prd/05-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac) · [需求38 · Agent 意图识别与工具调用及任务编排需求](05-Agent意图识别与工具调用及任务编排需求.md) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/05-Agent意图识别与工具调用及任务编排架构设计.md) · [设计48 · Agent 服务 Pi 架构与技术选型](../design/01-Pi架构与技术选型设计.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与项目取证](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [Plan53 媒体制作与原单恢复](../plan/08-Agent媒体制作与原单恢复实施计划.md)

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

创作者在讨论、制作、选版和返修间连续切换。他们需要看到助手读了哪份素材、将为哪几项付费、现在哪一份可以使用。[固定提交复核](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)显示，普通对话与显式方法存在动作限制差异。运行结束、素材可见和已采用也需要各自的依据。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 创作者、导演与编剧 | 从会话提出制作，核对输入和费用后亲自决定。可在原处查看结果并选择是否采用 | 确认前不派发，受理后按真实进度展示 |
| 短剧与画布协作团队 | 选择方法仍能执行获准步骤，按原镜头、字段和素材版本写回 | 只读时零写入。恢复不覆盖他人修改 |
| 平台研发 | 在每个入口追溯原指令、方法版本、目录、调用与结果，核对实际预算 | 复用现有数据结构。授权与账务由 Backend 裁决 |

### 1.2 系统边界与外部依赖

- **Agent**　理解原话、选择方法、组织参考和候选，提出符合本轮范围的制作请求。审批和恢复沿原运行接续，回答依据实际回执。
- **Go Backend**　校验身份、目标、素材、发布能力、价格和预算。持有正式清单、审批、任务、可读资产、作品与费用。普通创作和 Agent 制作沿用同一业务规则。
- **独立 Go Canvas**　校验目标画布和修订，提交用户指定的草稿或采用关系。前端负责选择、确认、回看和编辑。
- **范围**　首轮复用既有记录和接口，保持零新增 DDL。历史资料不足以唯一定位时由用户重选。自动写回仍见 OPEN-MEDIA-01。[详细边界](../design/01-Pi架构与技术选型设计.md#agent-service-owners)。

### 1.3 现状断层与代码实证

以下保留 2026-12-07 的原始巡检。2026-12-19 已按新提交复核[对话输入、工具、媒体报价、结果和恢复](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-audit)。判断当前差距时请同时核对两次观察的版本。

以下按 2026-12-07 主线 `e56b34bb4` 的八组问题保留原证据。表内优先级与实现判断均属于当时版本。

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
| PROB-MEDIA-01、05 | 复用现有多参考报价与任务卡，分开检查受理、归档、可读和采用。区分普通输入与正式分镜限制 | [引用与报价](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#go-mcp-media) | 首批以用户明确采用为界 |
| PROB-MEDIA-02、06 | 约束作用于工具选择、实际分派和恢复。审批挂起时保留计划、缺项和目标 | [动作上限](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#action-boundary) | 跨入口需联验 |
| PROB-MEDIA-03、04、07 | 方法、权限、依赖与实际使用分开。制作请求由可信宿主核验。显式空授权不放大 | [方法合同](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md#skill-execution-contract) | 目录按实际发布版本取样 |
| PROB-MEDIA-08 | 自由制作无需预选 Skill。隔离无审批接线的交付动作，沿用手动采用 | [交互](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#frontend-video-loop) | 自动写入与额外流水线待评审 |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题或来源 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| FR-MEDIA-01 | PROB-MEDIA-01 | 单项或批量报价 | 保留参考用途、顺序、版本及主体关系。Backend 按发布模式核验。缺项或跨项目拒绝 | 首尾帧逆序、多参考与失权 |
| FR-MEDIA-02 | PROB-MEDIA-05 | 分镜与普通画布分别确认 | 复核原报价。无正式来源的会话可回查。正式分镜只受理支持的组合，禁止删除来源绕过限制 | 普通图转视频、分镜文生视频、受限分镜首帧 |
| FR-MEDIA-03 | PROB-MEDIA-02 | 讨论、提示词、只询价、制作、查进度或停止 | 按动作上限选最少能力。禁令阻断工具和自动交付。目标不明先澄清 | 三入口、显式与自动对照 |
| FR-MEDIA-04 | PROB-MEDIA-03、04 | 选择方法、画布编辑或制作 Skill | 区分未声明与显式空许可。合法制作由宿主准备提案。方法不能批准。固定定义与依赖，撤权时不以同名包补权 | 逐包核对允许和禁止效果 |
| FR-MEDIA-05 | PROB-MEDIA-07 | 未指定方法或切换旧选择 | 按本轮授权目录匹配。尊重推理配置，按声明交付。避免按名称劫持与全量注入 | 跨会话、目录变化与预算 |
| FR-MEDIA-06 | PROB-MEDIA-06 | 单步或计划遇审批 | 显示原提案与等待步骤。决定、恢复和实际工具可核对，重开不再提案 | 拒绝、过期、重复决定 |
| FR-MEDIA-07 | PROB-MEDIA-08 | 显式流程或要求交付镜头 | 未接通批准和接续的交付动作保持隔离。静态流程遵守相同限制，新增桥接另评 | 模型不可直调确认或受保护交付 |
| FR-MEDIA-08 | PROB-MEDIA-05、08 | 返回对话或画布 | 原卡按项分清受理、取回、可播放、采用和费用。保留画幅、下载授权和原草稿 | 批量重开、重复采用及冲突 |
| FR-MEDIA-09 | SRC-MEDIA-03 | 用户要用第二张继续创作 | 按原清单项和项内输出定位可读资产版本。失败保留位置。多解时请用户选择 | 一单多图、多个单项、乱序与撤权 |
| FR-MEDIA-10 | SRC-MEDIA-03 | 批准、停止或恢复 | 原单待核只读查证。已受理任务、归档、交付和费用各自恢复。明确重做才可另报 | 两端批准、宿主退出、回执丢失 |

### 3.2 非功能需求

| 规格 ID | 维度 | 可量化指标与约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-MEDIA-01` | 资金与权限零越界 | 所有计费确认工具（`operation_confirm`、`operation_batch_confirm`）及未接 Temporal 的 `shot_delivery_*` 严禁暴露给模型；`media_inputs` 素材归属由 Go 事务严格校验，越权引用通过率 = `0%`。 | 策略单测与 Go 边界单测 |
| NFR-MEDIA-02 | 上下文预算 | 直答不注入完整目录。记录同一模型与输入下的实际 Token 差额。早期估计每轮节省 4,000～5,000，待复测 | 同题输入对照与预算测试 |
| `NFR-MEDIA-03` | 零新增数据库 DDL | 本次全栈修复不引入任何 PostgreSQL 新表或新字段，向后兼容既有历史 `RunSnapshot`、`run.completed` 与 `context_manifests` 记录。 | Schema Diff 检查与既有测试套件 |
| `NFR-MEDIA-04` | 架构边界合规 | Agent 代码通过 `module-boundaries.test.ts`（kebab-case 角色后缀、零循环依赖、Temporal 沙箱隔离）；前端遵守 OpenAPI 生成契约，不手写业务 HTTP 请求。 | 全栈 Lint / Build / 边界测试 |

### 3.3 数据与接口需求

- **`DR-MEDIA-01`（Go MCP `quoteInput` 与 `run.completed` 契约）**：
  - 单条和批量报价保留 `media_inputs` 的角色、顺序与授权素材。对照报价、决定和实际提交，不能静默丢弃或替换必需项。
  - `publishConfirmation` 写入的 `run.completed` 保持既有 `{ decision_id, operation_id, reservation_id }`（单条）与 `{ decision_id, batch_id, items: [{ operation_id, reservation_id }], confirmed_count }`（批量）结构，前端向后兼容解析。
- **`IR-MEDIA-01`（`ContextManifest.orchestration` 与 `TaskPlanCard` 协议）**：
  - `plan.step.updated` 严格支持 `waiting_approval` 状态推送；
  - `agent.context_manifests.manifest.orchestration` 落库时机位于推理收口后，包含完整 `intent`、`prunedToolCount`、`exposedToolCount`、`taskPlanId`、`planStepCount`、`replanCount`、`criticAdjusted`。

**DR-MEDIA-02**　按原会话及运行、清单项、业务请求、输出位置、媒体身份和版本追到明确采用。文件名、缩略图地址、消息摘要不能替代该关联。旧数据无法还原时只做授权展示。

## 4. 关键待确认项与来源追溯

| 编号 | 类别 | 内容与建议决策 | 状态 |
| --- | --- | --- | --- |
| `SRC-MEDIA-01` | 需求来源 | 2026-12-07 用户要求在提交设计 56 后全面巡检意图识别、工具编排、Skill 体系与 Agent 模式视频生成链路，并按项目规范先沉淀完整文档链再动手改代码。 | 已确认 |
| `SRC-MEDIA-02` | 调研与设计诉求 | 2026-12-19 用户要求通过 GitHub 详细调研，以 BeefTV 为主要对照，先从设计和调研角度分析怎样通过对话 Agent 生图、生视频，并保证对话内容正确。参见[研究21](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md)和[对话设计](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#conversation-media)。 | 调研目标已明确，具体方案待评审 |
| SRC-MEDIA-03 | 2026-12-19 | [完整文档链和服务分工](01-Agent服务架构重构与技术选型需求.md#src-agv2-16)。[BeefTV 对照](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#beef-execution-review)提供恢复方法 | 评审稿，未授权实际消费 |
| `OPEN-MEDIA-01` | 待确认 | 视频/图片任务异步生成完成后，是否需要在 Temporal 增加 `waiting_delivery` 轮询活动并自动往绑定画布插入媒体节点（当前首批方案：审批后在对话流实时轮询播放 + 提供一键采用回画布按钮，避免意外污染协作画布）。 | **待确认**（首批建议先做“对话内播放 + 一键采用回画布”，二期按需开启自动落画布开关） |

### 规格追溯

FR-MEDIA-01～08 对应[AC-MEDIA-01～06](../prd/05-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac)。FR-MEDIA-09、10 与 DR-MEDIA-02 对应[原单至采用](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#media-receipts)、AC-MEDIA-07～10。非功能约束与实施任务逐项见[Plan53 验证矩阵](../plan/08-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)。

---

[需求导航](../../index.mdx) · [主设计57](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md) · [PRD40](../prd/05-Agent模式视频媒体生产闭环与Skill运行时治理.md#media-ac)
