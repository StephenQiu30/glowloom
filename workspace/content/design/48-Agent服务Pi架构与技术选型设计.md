---
owner: agent
status: migrating
---

# Agent 服务 Pi 架构与技术选型设计

> 关联需求：[需求33 · Agent服务架构重构与技术选型](../../archive/legacy-docs/requirement/33-Agent服务架构重构与技术选型需求.md) · [需求19 · 完整创作Agent与Skill多Agent](../../archive/legacy-docs/requirement/19-完整创作Agent与Skill多Agent需求.md) · 关联设计：[产品入口合同](../../archive/legacy-docs/design/24-产品总览与交付边界设计.md#agent-entry-io) · [Go模块化单体](47-Go模块化单体架构与RPC集成设计.md) · [AI短剧制作编排](../../archive/legacy-docs/design/49-AI短剧制作三层Agent与六阶段Workflow设计.md) · [项目上下文与剧本出场关系](../../archive/legacy-docs/design/50-创作项目知识库设计.md) · [推理链/Tool Calling/MCP与项目取证](../../archive/legacy-docs/design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [AI运行时网关与Prisma数据层](54-Agent服务AI运行时网关与Prisma数据层设计.md) · 关联调研：[调研32 · Pi官方源码与开源生态深度对照调研](../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md) · [调研01](../../archive/legacy-docs/research/01-Agent服务架构与技术选型调研.md) · [调研12](../../archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md) · 评审状态：**2026-12-23 Pi-Native 全量定型**（彻底转向 Pi 原生能力，移除冗余自研编排与双轨适配层）

各运行时、协议及 Tool 的选型和变更遵循[项目 Agent 协作与协议规范](../../PROJECT.md#agent-protocol-standards)。

**2026-12-23 Pi-Native 收口入口**　[Pi 源码对照调研](../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md) · [Pi-Native 核心原则与删减清单](#pi-native-core) · [原生输入输出与事件流](#pi-native-io) · [服务分工](#agent-service-owners) · [故障交接](#agent-failure-handoff) · [逐项交付](#agent-production-contract) · [产品验收](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md#pi-native-acceptance) · [Pi-Native 重构计划](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md#pi-native-rebuild)。现行拓扑见[总体架构](../../ARCHITECTURE.md#creative-agent-architecture)。

## 1. 设计目标、约束与对应规格

### 1.1 目标与交付定位

织光在一个 **Node.js 24 + TypeScript strict ESM + NestJS 12** 独立服务内运行极薄的混合传输外壳（Fastify 5 探针/治理 `:4401` + `@nestjs/microservices` `ts-proto` 强类型双向 gRPC `:4402`），统一承接**通用创作**（首页生成区域 Agent 模式、无限画布 Agent）与**短剧制作**（短剧工作室）两组、三个入口的主 Agent 运行、子 Agent 委派、模型调用与长任务恢复：

1. **彻底 Pi-Native 的主 Agent 与前端体验**　所有智能体运行与交互体验完全基于 `@earendil-works/pi-agent-core`（有状态 `Agent` 类）与 `@earendil-works/pi-ai`（唯一多供应商对话/推理/工具协议层）打造；前端直接将 Pi 原生内容块、工具进度与 `prompt`/`steer`/`followUp`/`abort` 映射至 `assistant-ui` 通用组件，最大限度减少自研代码与前端组件维护成本。**彻底退出 Temporal、外置正则意图路由、工具硬裁剪、本地 DAG 规划器、Critic 二次改写及双轨 AI SDK 适配层，不保留历史兼容实现。**
2. **跨服务协议**　Go 与 Agent 使用强类型 gRPC。Agent 通过官方 MCP SDK 访问 Go Backend 的业务工具和独立 Go Canvas 的画布工具，直接封装为 Pi 标准 `AgentTool` 并通过 Pi `beforeToolCall`/`afterToolCall` Hooks 实施权限、预算与回执核验。分工及鉴权见[服务边界](#agent-service-owners)。
3. **PostgreSQL 单一状态真源恢复（取代 Temporal）**　审批挂起、控制收件箱去重、租约过期接管、退避查证（`2s/8s/20s`）与显式多步步骤推进全部收口到 PostgreSQL（`service_runs`、`service_control_inbox`、`recovery_backoffs`、`plan_steps`）与 `SessionRecoveryService`；异步媒体任务、回调与核账由 Go Backend 独立承接，Canvas 保存画布效果。

<a id="pi-native-core"></a>

### 1.1.1 Pi-Native 架构铁律与物理清理清单（2026-12-23 定型）

基于[调研32](../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md)对 `earendil-works/pi` 官方源码与 OpenClaw 嵌入实践的对照，确立六条不可违背的收口原则（**Pi + PostgreSQL + Go 极简三件套**）：

1. **凡 Pi 原生已有，一律不自研**：`Agent` 状态机、消息类型与思考签名保真、工具并发/串行执行、流式事件、运行中 `steer`/`followUp`、断点 `continue` 优先使用 Core 原生实现。压缩和渐进式 Skill 加载复用 coding-agent 的公开能力（或经 AST 门禁白名单约束的纯函数），溢出重试按业务预算单独判定。
2. **零外置硬编排 + 彻底移除 Temporal**：物理删除 `IntentRouterService`、`ToolOrchestratorService` 正则硬裁剪、`TaskPlannerService`、`TaskOrchestratorService`、`CriticGateService`、`canvas-delivery.workflow.ts` 以及 `modules/orchestration/temporal/`（含 `@temporalio/*` 依赖、1.8MB `workflows.cjs` 打包与 Temporal Server 运维组件）。日常多步推理交给主 Pi `Agent` 自主完成；审批挂起、崩溃接管与显式 1～6 步流程统一由 PostgreSQL 租约 + `service_control_inbox` + `recovery_backoffs` 驱动。
3. **单轨模型协议层**：对话、思考链与工具调用统一经 `@earendil-works/pi-ai` 单轨 `StreamFn` 接入 `GatewayOrchestratorService`（保留 Go 渠道选路、受控 `OutboundHttp`、Prisma 派发幂等与 `SettleDispatch` 核账）；彻底删除 `pi-stream.adapter.ts` 与 `pi-gateway.adapter.ts` 中的 Vercel AI SDK 双重消息转换与 `WeakMap` 签名绕路。
4. **Pi 内核零领域硬编码**：彻底拆分 1,296 行 `pi-producer.service.ts`，将画布预读/确认、预算护栏、重复读熔断、写入未知保护抽象为可插拔的 Pi Hooks（`prepareRequest` / `transformContext` / `beforeToolCall` / `afterToolCall` / `finishTurn`），不再在内核写死 `canvas_inspect` / `canvas_create_scene` 或中文回复文案。
5. **统一子 Agent 委派**：删除 `plan-delegation.service.ts` 双轨，所有本地专家与远程只读审查（A2A）统一封装为标准 Pi `AgentTool`（`delegate`），内部拉起受限工具与共享预算的 Pi `Agent`，通过 `onUpdate`（`tool_execution_update`）全链路流式回传进度。
6. **前端体验完全对齐 Pi 原生模型**：前端 `conversation-state.ts` 与 `assistant-ui` 直接消费 Pi 原生消息块与增量事件（正文、工具状态、进度、受权卡片），删除为旧意图分类、本地 DAG 计划树和 Critic 状态维护的自定义前端组件与分支状态。

### 1.2 对应规格与跨设计分工

- **本设计承接**：[需求33](../../archive/legacy-docs/requirement/33-Agent服务架构重构与技术选型需求.md) `FR-AGV2-01`～`19`、`NFR-AGV2-01`～`03`（统一宿主、传输协议、AI 运行时网关、静态 Schema 持久化、Temporal 长任务、上下文/压缩、动态 Skill、生产交付合同与内容评测），以及原设计 32 的通用创作编排边界、五种能力组合方式与项目约定规则。
- **专项设计承接**：
  - 独立 Agent 服务的 Prisma 7（`@prisma/adapter-pg`）数据层、Google TS + NestJS 12 标准目录组织与 Vercel AI SDK AI 运行时网关详细设计见[设计54](54-Agent服务AI运行时网关与Prisma数据层设计.md)。
  - CoT/ReAct 思考链循环、Tool Calling 分层许可检查、官方 MCP 注册表与项目取证详见[设计53](../../archive/legacy-docs/design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md)。
  - 创作项目知识库的入库、版本发布、实时 ACL、出场与原文查询与解析内容评测详见[设计50](../../archive/legacy-docs/design/50-创作项目知识库设计.md)。
  - 感知、决策、记忆、执行的独立模块设计，以及主 Agent、工具调用 Agent 与领域专家的协作方案，见[设计56 §4.9–§4.10](../../archive/legacy-docs/design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-module-design)。方案与迁移验收以该专题为准。
  - 短剧六阶段工作流、领域资产与交付顺序详见[设计49](../../archive/legacy-docs/design/49-AI短剧制作三层Agent与六阶段Workflow设计.md)。

### 1.3 不可绕过的硬约束与边界

1. **数据库唯一真源**：`backend/db/schema.sql` 按依赖顺序加载业务库和 Agent 的结构模块；严禁 `migrations/`、ORM 自动迁移与运行时 DDL。`agent` 服务仅使用受限 `agent` 数据库角色访问 `agent` schema，不持有 DDL 权限。
2. **Go 业务权威**　[Backend](47-Go模块化单体架构与RPC集成设计.md)负责身份、空间、项目授权、模型与价格发布、正式作品、素材、生成任务和钱包。独立模式下，[Go Canvas](59-独立Canvas服务架构设计.md)负责画布文档、分镜行、节点引用、协作修订和画布提交回执。每种事实只有一个业务写入者。
3. **公共前端合同不变**：浏览器始终经 Frontend 同站代理访问 Go 公开 `/api` 与 SSE，不直接暴露内部 gRPC 或内部 MCP。
4. **工程规范与边界门禁**：Agent 代码遵循 Google TypeScript Style Guide（strict ESM、扁平职责模块、禁裸 `fetch`、禁 `class-validator`/Kysely/Mastra、禁硬编码业务 Skill 名称）与 NestJS 12 官方模块化目录规范，并由 `agent/tests/architecture/module-boundaries.test.ts` 静态 AST 强制校验。
5. **实施与开放边界**：首版目标包括第三方自助公开发布声明式 `SKILL.md` 及静态附件。实际开放前须完成跨账号发布、撤权和冻结版本回放。代码执行工具、供应商连接与资金操作由平台持有。工作室自定义专家、第三方远程托管专家、代表客户接入外部企业服务以及自动写入范围，须分别经产品与安全评审后开放。

## 2. 关键场景与流程

<a id="agent-entry-organization"></a>
<a id="agent-entry-runtime"></a>

### 2.1 两组、三个入口如何共用同一主 Agent

织光按[产品入口合同](../../archive/legacy-docs/design/24-产品总览与交付边界设计.md#agent-entry-io)先确定本轮输入、产物归属与继续编辑的位置，再装配角色、Skill、工具和流程。三入口共用 `agent/skills`、`agent/sessions` 与 `agent/sessions/{sid}/runs`：

| 组别与入口 | 主 Agent 得到的输入 | 运行、工具与落点 | 恢复与跨入口交接边界 |
| --- | --- | --- | --- |
| 通用创作 · 首页生成区域 Agent 模式 | 创作目标、修改要求、选中参考或历史输出及其来源版本；允许一句话起步，**允许无画布会话** | 主 Agent 直接答复、按需加载 Skill 或提出生成方案；媒体需求经 Go 报价与审批按原任务恢复。答复回同一对话，媒体以任务与资产 ID 回开；明确要求可编辑画布时才在发起空间创建或绑定画布 | 刷新沿原 `session_id` / `run_id` 恢复；普通图片/视频表单继续走直连生成，不新增 Agent Run。将结果「放到画布」时，Go 校验双方权限后按稳定操作 ID 导入，进入该画布受权会话并携带原会话与结果引用 |
| 通用创作 · 无限画布 Agent | 首页画布标签新建空画布，或随想法/参考/主体/Skill 启动新画布；或既有画布传入 `canvas_id`、选中节点/连线、内容修订及修改意图 | 新建空画布纯走创建业务（零模型调用）；带意图启动先以稳定请求键幂等建画布，再在同一画布运行首轮；续作先读有界快照，写回经官方 MCP、受权命令及 `expected_revision` 校验 | 答疑留在画布侧栏，新增与修改精准定位到节点/连线/候选版本；重复提交找回原画布与原 Run；遇外部手改冲突回读最新修订并展示差异 |
| 短剧制作 · 短剧工作室 | 创意、上传剧本或获准原片、风格/参考；续作传短剧项目、剧本修订、分集/场次/镜头范围、目标阶段与原片时间段 | 主 Agent 动态装配短剧领域 Skill、专家与工具；单场改写单步完成，跨阶段依赖/审批/长媒体/导出走 Temporal，Go 权威落库各阶段业务结果 | 剧本、制作资产、分镜与制作画布按同一项目/场次/镜头/修订双向定位；普通画布升级为短剧时显式创建或选择短剧项目并只交接选中版本，独立核验新空间权限与预算 |

**主 Agent 不变量**。三个 Agent 入口共用通用主 Agent。所有专业智能角色经主 Agent 按步骤委派，包括显式画布工作流和短剧阶段中的角色。运行、恢复及验收合同见[设计56 §4.12](../../archive/legacy-docs/design/56-Agent意图识别与工具调用及任务编排架构设计.md#general-agent-root)。

**跨入口受理不变量**：Go 从路由与会话身份解析真实项目与空间，拒绝启动 Run 时替换已受理会话的画布或给无画布会话直接补传画布；入口名称本身不授予任何读写或消费权限。

### 2.2 典型运行路径

| 场景 | 触发与运行路径 | 可观察结果 |
| --- | --- | --- |
| 自由创作与委派 | Go 受理 → Pi Producer 直接答复或经 `delegate_*` 向领域专家下发选区、目标与工具交集 | 创作者获得带原文与版本引用的解析或草稿，专家只提交候选与缺口 |
| 多阶段创作与收费审批 | Temporal 调度就绪节点 → Activity 经 Go 出具报价清单 → Workflow 挂起等待 Signal → 用户审批后派发 | 用户可修改规格并批量确认；批准绑定原候选、版本与报价快照 |
| 局部改稿与并发冲突 | Go 校验 `expected_revision` / `expected_commit_seq` → 发生并发手改返回冲突修订与字段差异 | 人工手改不被覆盖；前端展示当前值与待采用建议，采纳后沿新修订更新 |
| 崩溃重启与断线续传 | Temporal Worker 重放历史，Activity 按稳定操作 ID 回查 Go 审批与供应商回执；客户端凭 `last_event_id` 续订事件流 | 同一业务操作不重复写画布、不重复扣费；刷新可完整回看公开进度摘要与评审卡 |
| 内容质量对照评测 | 在获准封存剧本上以固定模型/预算分别运行单步生成、单主 Agent、按需委派 | 可量化区分解析漏抽、检索漏召回与证据齐全时的审稿误判 |

## 3. 备选方案与取舍

<a id="creative-agent-composition"></a>

### 3.1 能力接入的五种组合方式（吸收自原设计 32）

同一项创作能力如何接入，取决于谁负责下一步决策以及创作者能看到什么。主 Agent 始终保留本轮目标、授权边界与结果汇总责任：

| 组合方式 | 适用条件 | 创作者看到的结果 |
| --- | --- | --- |
| 声明式 Skill | 目标与交付格式清晰，只需切换方法论或审校准则；主 Agent 或专家按需加载同一不可变版本 | 按指定方法处理文本或分镜，拿到可对照原文的候选修改 |
| 受权工具（MCP / 业务命令） | 动作有确定输入、输出与副作用（读原文、写草稿、查原任务、报价），由 Go 实时鉴权 | 可定位的来源、候选差异或带版本号的原操作回执 |
| 工具式委派（`delegate_*`） | 子任务需要独立判断证据、多步取证并报告缺口，专家完成后把结构化结果交回主 Agent | 编剧提交草稿、连戏审稿员提交有据问题单，两份产物在原会话内并列比较 |
| 接手对话（Handoff，待评估） | 专家需与创作者多轮连续协商且能清楚辨认当前发言者与返回路径（需单独评审后启用） | 明确显示交接范围、权限与返回主 Agent 入口 |
| Temporal 工作流 | 存在跨阶段 DAG 依赖、人工审批、跨天异步等待、媒体回调或崩溃恢复需求 | 清晰展示已完成阶段、待确认清单与可按原操作继续的步骤 |

### 3.2 核心技术栈取舍与 Mastra 退出决议

| 决策项 | 选定方案 | 放弃/退出方案与依据 | 复评条件 |
| --- | --- | --- | --- |
| 服务工程与通信 | NestJS 12（极薄 HTTP + gRPC 传输外壳）+ Fastify 5（`:4401` 探针/治理）+ `ts-proto` 强类型双向 gRPC（`:4402`）+ `undici` + Zod v4 | 保留 NestJS 承接 20+ 治理 HTTP 路由、30+ gRPC 端点及 Guard/Filter 基础设施，避免手写重复路由胶水；放弃 Express、`class-validator` 与 `@nestjs/axios` | 若未来 HTTP 治理端点迁出再评估 |
| ORM 与数据层 | Prisma 7（`@prisma/client` + `@prisma/adapter-pg` + `pg.Pool`），严格镜像 `backend/db/schema.sql` 且禁用 `prisma migrate` | 放弃 Kysely 及双套访问层并存：统一为社区成熟单轨 ORM，并发锁原语通过强类型 `$queryRaw` 封装在 Repository 内部（详见[设计54](54-Agent服务AI运行时网关与Prisma数据层设计.md)） | 以 CI 核验 `schema.prisma` 与 `schema.sql` 零漂移 |
| 运行时与模型协议 | `@earendil-works/pi-agent-core`（有状态 `Agent` + `runToolCall` + `CustomAgentMessages`）+ `@earendil-works/pi-ai`（对话/推理/工具唯一协议层、`fauxProvider()`）+ 官方 `@modelcontextprotocol/sdk` + 受控 `undici`（媒体/向量直连） | **2026-12-03 彻底移除 Mastra；2026-12-23 彻底移除 Vercel AI SDK 全部 5 个包、Temporal 全部 4 个包、两套 `StreamFn` 适配器与外置本地 DAG/意图路由层**：实测媒体/向量对 AI SDK 仅为空壳透传，移除后彻底收敛为 **Pi + PG + Go** 极简技术栈，零双重转换与签名绕路 | 仅当新增官方无标准 HTTP 协议的特殊外部网关时另行评审 |
| 长任务与审批恢复 | PostgreSQL 单一状态真源（`service_runs` 租约 + `service_control_inbox` + `recovery_backoffs` + `SessionRecoveryService`）+ Go Backend 异步媒体任务服务 | **2026-12-23 彻底移除 Temporal**（全仓仅 953 行，实际只转发已在 PG 落库的审批决策与 2s/8s/20s 轮询，且 Go Backend 零依赖）：消除独立 Temporal Server 运维成本、1.8MB 沙箱打包与 PG/Temporal 双源脑裂 | 仅当未来出现跨系统百万级长周期异步编排且 PG 租约巡检成为瓶颈时再复评 |
| Skill 体系 | `resources/skills/` Git 真源 → Go PG 运行时唯一目录 → Dev 热覆盖 + `DeliveryStrategyRegistry` | **彻底删除 `agent/capabilities/` 与 `domain.json` 双轨目录**：消除代码与配置重复、多副本漂移以及业务 Skill 名称硬编码 | 新增跨组织市场分发计费时扩展 PG 元数据字段 |
| 项目资料 | Go 按主体、集场和原词查询 | 禁止另建项目知识副本或用相似度判断出场 | 对照双向清单与原句 |

> 2026-12-13 · [SRC-AGH-36](../../archive/legacy-docs/requirement/19-完整创作Agent与Skill多Agent需求.md#src-agh-36) 取代原项目向量执行面迁移。

## 4. 详细设计

<a id="70-整体方案与完整调用路径"></a>

### 4.1 总体拓扑与服务边界

以下按独立 Canvas 模式绘制。Go Backend 负责业务准入，Go Canvas 承接画布领域，二者有独立的事务边界。图中模型通道按目标分工展示。各类媒体是否已切换须按[网关接管条件](54-Agent服务AI运行时网关与Prisma数据层设计.md#gateway-business-boundary)核验。

```mermaid
flowchart TB
  UI["生成区、画布、工作室"] -->|"会话、决定与回读"| B["Go Backend · 项目、原单、作品与钱包"]
  UI <-->|"画布 API 与实时协作"| C["Go Canvas · 文档、分镜与提交"]
  B <-->|"业务交付与授权核验 gRPC"| C
  C <-->|"协作候选计算"| Y["Yjs 计算进程"]
  B -->|"AgentRuntime"| S["Agent · 会话、运行、公开事件"]
  S --> A["通用主 Agent · 感知、记忆、决策、执行"]
  A <-->|"按需委派，限制预算"| E["专业子 Agent"]
  S <-->|"长流程与控制投递"| T["Temporal Workflow"]
  T <-->|"认领步骤与报告观察"| W["Activity"]
  W --> A
  A --> H["宿主 · 校验动作、版本与效果"]
  E --> H
  H -->|"AgentBusiness 与业务 MCP"| B
  H -->|"专用 Grant 与 Canvas MCP"| C
  B -->|"AiRuntimeGateway"| G["Agent 网关 · 协议、派发与用量"]
  A --> G
  E --> G
  G -->|"申请派发计划与回报用量"| B
  G --> M["获准的模型线路"]
  S --> R[("agent schema · 运行与事件")]
  G --> R
```

<a id="agent-service-owners"></a>

#### 谁决定、谁记录、谁恢复

**划分原则**　Agent 决定下一步如何帮助创作者，Go 判定这一步能否生效，并保存生效结果。Agent 的模型网关执行已授权调用，Go 业务模块管理订单和费用。只有真正需要等待或跨进程接续的步骤才进入持久工作流。

| 能力 | Agent 服务负责 | Go 服务负责 | 核验时读取 |
| --- | --- | --- | --- |
| 用户、会话与准入 | 保存会话消息、提交、Run、执行修订、租约、公开事件。相同提交复用原运行 | Backend 解析身份、来源空间、目标项目、权限版本、付款方和预算。Canvas 入口核对文档归属，委托 Backend 核验项目权限 | 原请求摘要、准入记录、会话及 Run。访问旧结果时重新授权 |
| 上下文与知识 | 固定本轮原话、选区、引用用途、记忆与可读证据。仅将可验证部分交给模型 | Backend 管原文、主体、来源版本、出场关系、发布与撤回。Canvas 管节点正文、连线与输入修订 | 具体出处、读取范围和版本。摘要失效可重建 |
| 方法、工具与角色 | 解析并固定 Skill、Prompt、依赖摘要。主角色维护目标，专业判断按需委派。宿主核对本轮动作和调用参数 | Backend 提供受权目录及执行授权。各 Go 领域声明可用能力，提交时复核授权、效果、参数、版本与幂等身份 | 实际生效的定义、委派范围、工具调用及领域回执 |
| 模型执行 | 网关适配协议、在获准渠道内选路、限流、逐次派发、记录尝试与用量。角色拿不到供应商密钥 | Backend 管供应商连接、模型发布、定价、冻结、结算和释放。普通生成沿已有业务入口，无须创建对话 | 派发与尝试、供应商受理证据、用量和钱包流水分别核对 |
| 报价、决定与原单 | 整理输入与候选，申请报价、展示提案、挂起并接续。登记控制指令应用结果，查询原操作 | Backend 校验主体、清单与有效期，记录用户决定，确认原单，管理任务、取回、审核、正式媒体及成本 | 决定、清单项、业务请求、输出、资产版本与资金回执 |
| 草稿、采用和工作室 | 提交限定字段的候选或用户明确选择，汇总缺项。不能自行声明作品发布 | Canvas 提交文档内草稿、分镜、采用引用与时间线修订。Backend 核验素材与正式业务目标，管理作品发布、导出任务和交付物 | Canvas 命令回执与提交序号，Backend 的业务关联、资产和导出回执 |
| 等待、恢复与展示 | Temporal 记录确定性等待和信号，Activity 读取业务事实。Agent 公开可解释的进度及下一步 | Backend 恢复原业务任务、核销和控制投递。Canvas 回读已提交命令及协作事件。各自只补本域缺项 | 按原运行、步骤与操作交叉核验。浏览器和 SSE 仅重建显示 |

**可写范围**　Agent 只通过受限角色写自己的运行数据。Backend 与 Canvas 互相使用领域 RPC。跨库先取得目标域回执，再由发起方保存关联。Yjs 进程计算候选，持久接受与广播归 Canvas。独立服务不可用时，保留待核状态，禁止转写 Backend 旧画布表。工作流历史、通知、模型文本和页面缓存都不能修改业务事实。

<a id="agent-failure-handoff"></a>

#### 断点后的接手顺序

| 中断或竞争 | 首先由谁查什么 | 允许继续的条件 |
| --- | --- | --- |
| Backend 已准入，启动响应丢失 | Backend 按主体、会话与原提交查询 Agent。Agent 在同一提交下比对摘要及当前执行者 | 找到原运行就重挂进度。同键不同内容拒绝。无法判定时保留待核，禁止改键再发 |
| 步骤重试、Worker 更换或旧进程迟到 | Agent 先检查冻结定义、执行修订、租约和停止状态。确定性 Workflow 选下一步，Activity 查原调用 | 已生效只读取。未发出且仍获准方可发出。已出站但结果未知先查回执。旧执行者条件写失败后退出 |
| 改单与批准并发、后台决定重复投递 | Backend 查原决定和订单受理结果。Agent 查控制投递及已应用修订 | 改单先生效则旧确认失效。已受理则只跟踪原单。重复决定复用同一回执。新收费项另行确认 |
| 供方成功，素材或费用尚未就绪 | Backend 取原任务和输出，网关提供原派发及用量。本轮只提交任务时允许结束对话步骤 | 无法下载只补取，未审核不开放，结算未知单独核对。禁止重买或从上一批结果补位 |
| Canvas 已提交，调用方没收到响应 | 原发起方按命令身份与摘要查 Canvas。已提交时只补业务映射或事件，查无结论时保持待核 | 目标已被手改则按版本展示差异。不能跨库回滚用户改动，不能因缺绑定重新生成 |
| 用户离开、停止或失权 | 重连者先读当前快照，再按游标补事件。宿主停止未提交步骤，Go 单独确认已受理任务是否可取消 | 访问权重新核验。停止后允许既有任务完成必要的核账和取回，不授权新制作、自动采用或向失权主体显示结果 |

[BeefTV 后台认领](../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#beef-execution-review)说明关闭页面后仍需按原目标核验。织光复用 Temporal 管步骤，复用业务任务服务管原单。一个逻辑步骤只能有一个推进者。前端不发起自动续跑。详细执行约束见[执行与调度](../../archive/legacy-docs/design/56-Agent意图识别与工具调用及任务编排架构设计.md#action-boundary)，结果定位见[媒体交接](../../archive/legacy-docs/design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#media-receipts)。

<a id="agent-stack-contract"></a>
<a id="workflow-engine-choice"></a>
<a id="agent-reasoning-chain"></a>

### 4.2 完整技术栈、长任务与思考链合同

| 层级 | 选用技术 | 职责与硬性落地边界 |
| --- | --- | --- |
| 服务框架与通信 | NestJS 12、Node.js 24、TS strict ESM、Fastify 5（`:4401` 探针/治理）、`@nestjs/microservices` + `ts-proto (nestJs=true)` + `@grpc/grpc-js`（`:4402`）、`undici`、Zod v4 | NestJS 仅做最薄的 HTTP/gRPC 传输外壳；禁用 `class-validator`/Mastra/`@nestjs/axios`。出站 HTTP 全部收口至 `OutboundHttpModule`（SSRF 防护、超时、W3C `traceparent` 透传、Zod 校验），全仓禁止裸 `fetch`。 |
| MCP 协议层 | 官方 `@modelcontextprotocol/sdk`（`Client` + `StreamableHTTPClientTransport`） | 消费 Go 内部 MCP（画布操控与取证）及受控外部 MCP；支持 `structuredContent`、命名空间隔离（`mcp__<server>__<tool>`）、连接复用与本地只读二次校验。 |
| 模型协议与网关 | **对话/推理/工具**：`@earendil-works/pi-ai`（多供应商流式协议、ThinkingLevel/Budgets、跨模型 Handoff、overflow 检测、`fauxProvider()`）<br>**媒体/向量**：`OutboundHttpModule` 受控 `fetch` 直拿原始回执<br>**控制与账务**：`GatewayModule`（Go 选路、派发幂等、用量结算） | **2026-12-23 彻底移除 Vercel AI SDK 全部 5 个包**（`ai`、`@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/google`、`@ai-sdk/openai-compatible`）：对话单轨走 `pi-ai`（`maxRetries: 0` + 注入受控 `fetch`）；图片/视频/音频/向量直连受控 `fetch` 返回原始回执给 Go 核账，消除空壳包装与双轨适配层。 |
| 多 Agent 与长任务恢复 | `@earendil-works/pi-agent-core`（有状态 `Agent`、`steer`/`followUp`/`continue`、`runToolCall`、Hooks）+ PostgreSQL 单一状态真源（`service_runs` 租约、`service_control_inbox`、`recovery_backoffs`、`plan_steps`） | **2026-12-23 彻底移除 Temporal**：单轮/多步推理、工具循环、Skill 加载、子 Agent 委派、上下文压缩全部由 Pi `Agent` 原生执行；审批挂起释放内存实例，用户批准后经 PG 事务认领租约并从树形 `AgentMessage` 恢复；异步媒体回调归 Go Backend 原单服务。 |
| 持久化与缓存 | PostgreSQL 18（受限 `agent` schema）、**Prisma 7（`@prisma/client` + `@prisma/adapter-pg`）**、`pg`、Redis（`ioredis`） | 唯一 DDL 真源仍为 `backend/db/schema.sql`（严禁 `prisma migrate` 与运行时 DDL），`agent/prisma/schema.prisma` 严格镜像 `agent.*` 表：会话、Run、事件投影、公开消息（含 `kind='reasoning'`）、控制收件箱、`context_summaries`、`user_preferences`、`context_manifests`、`gateway_dispatches`、`gateway_attempts`。 |
| 项目上下文 | Go 读取 PostgreSQL 的业务关系与原文 | Agent 只经受权工具按任务范围阅读，不直连业务库 |
| 动态 Skill 与交付 | `agentskills.io` 标准 `SKILL.md` + `metadata['glowloom.*']` + `DeliveryStrategyRegistry` | 零硬编码 Skill 名称；交付写回按声明的 `glowloom.delivery` 策略分发。 |
| 质量与观测 | Jest、AST 架构边界门禁、`nestjs-pino`、OpenTelemetry、`AsyncLocalStorage`、自托管 Langfuse | W3C `traceparent` 贯穿 gRPC / Temporal / Pi / AI SDK / MCP；轨迹与 `reasoningTokens` 上报 Langfuse 与 Go 计费账本。 |

推理强度、预算、同轮签名回传、跨轮剥离与公开事件脱敏由[设计53](../../archive/legacy-docs/design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md)统一定义。网关适配与存储细节见[设计54](54-Agent服务AI运行时网关与Prisma数据层设计.md)。

**公开接口与幂等不变量**：
1. 自有 AI 公开入口统一按业务命名（`/api/ai/models`、`/api/ai/chat/completions`、`/api/ai/responses`、`/api/ai/messages`），沿用既有授权、幂等键与错误语义。
2. 幂等键绑定调用主体与业务操作：同键同参重放返回原任务及回执，同键换参直接拒绝冲突；改提示词、增项或重抽必须建立新操作并取得明确确认；结果未知时先查原回执再推进。
3. Run 受理时冻结流程定义、Skill/附件/Prompt 摘要与模型发布版本，恢复时沿用原快照并重新核验当前实时权限。

<a id="73-跨服务协议设计已确认方向字段细化为设计建议"></a>

### 4.3 跨服务协议（强类型双向 gRPC 与 Go 内部 MCP）

1. **`backend/api/proto/glowloom/agent/runtime.proto`（唯一协议真源，Buf + `ts-proto` 管理）**：
   - `service AgentRuntime`（Go → Agent）：`CreateSession`、`GetSession`、`ListSessions`、`UpdateSession`、`ListMessages`、`GetMessage`、`StartRun`、`GetRun`、`GetCurrentSubmission`、`ApplyDecision`（审批/取消）、`StreamRunEvents(run_id, last_event_id, identity)`、`CheckHealth`。
   - `AiRuntimeGateway`（Go → Agent）提供 `SelectChannel`、`GenerateText`、`StreamText`、`GenerateMedia`、`UploadMedia`、`EstimateVideoTokens`、`GenerateEmbedding` 等技术调用。媒体原单仍从业务任务读取。
   - `AgentBusiness`（Agent → Backend）提供 `AuthorizeRun`、`IssueExecutionGrant`、`GetProjectDigest`、`ListProjectSkills`、`LoadSkillBundle`、`GetCallReceipt`、`GetRunDecisions`、`RecordApprovalAudit`、`ResolveDispatchPlan`、`SettleDispatch` 等业务接口。
   - 鉴权：内部服务令牌 + audience 校验（非 local 环境叠加 mTLS），metadata 透传 W3C `traceparent` 与 `actor_id` / `org_id` / `project_id`。
2. **按目标域连接 MCP**
   - Backend 提供受权的业务取证、制作与原单查询。正式确认仅由受信处理器凭用户决定办理，不进入模型工具列表。
   - 独立 Canvas 模式按[专用 Grant 和服务身份](59-独立Canvas服务架构设计.md)连接画布 MCP。Backend 签发受众为 `canvas` 的授权，Canvas 每次调用复核主体、目标、动作和授权修订。禁止复用业务 Grant 或信任模型提交的用户身份。
   - 工具以运行时协商的名称、参数和结果结构为准。宿主叠加效果、权限、成本和重放限制。旧工具映射只用于解释历史，不因文档列名注册新端点。

独立部署的子 Agent 通过 [A2A 服务间合同](../../archive/legacy-docs/design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-to-agent) 接收、回查和取消委派任务。子任务的状态和结果回到同一通用主 Agent 及其父 Run。

<a id="agent-gateway-support"></a>
<a id="ai-runtime-ownership-review"></a>
<a id="pi-native-io"></a>

### 4.4 Pi-Native 模型协议接入、输入输出与事件流合同

按 [需求33 SRC-AGV2-06](../../archive/legacy-docs/requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-06) 确立的四方清晰职责不变（Go 模型目录与定价、Agent 网关选路与计量、产品统一入口、Go 积分钱包唯一记账），**底层接线彻底收口为单轨 Pi-Native**：

1. **单轨 `pi-ai` `StreamFn`（消除双轨适配器）**：
   - `GatewayOrchestratorService` 直接基于 `@earendil-works/pi-ai` Provider 工厂构建模型调用，向 Pi `Agent` 注入唯一 `StreamFn`。
   - 保留 Go `ResolveDispatchPlan` 渠道选路、受控 `OutboundHttp`、Prisma `gateway_dispatches`/`gateway_attempts` 幂等落库、`SettleDispatch` 精确计量与 `maxRetries: 0`；**物理删除** `pi-stream.adapter.ts` 与 `pi-gateway.adapter.ts` 中 `Pi Message ↔ AI SDK ModelMessage` 的双重转换及 `WeakMap` 签名透传。
   - 思考链直接使用 `pi-ai` 原生 `ThinkingLevel` / `ThinkingBudgets` 与 `ThinkingContent.thinkingSignature` / `ToolCall.thoughtSignature`（同轮按协议保真，跨供应商投影逐对验证）。
   - 单元测试与确定性回归直接使用 `pi-ai` 内置 `fauxProvider()`。

2. **原生输入合同（支持运行中介入与结构化多模态）**：
   - 输入统一承载为 Pi `AgentMessage`（`TextContent` + `ImageContent` + 受权业务引用 `CustomAgentMessages`）。
   - 运行态支持三种原生投递语义：`prompt()`（空闲启动新轮）、`steer()`（运行中插话纠偏，在 Pi 下一次取队列时进入上下文）、`followUp()`（追问排队，本轮自然结束后自动衔接）；通过单会话 Lane Queue（按 `session_id` 串行化）避免并发写竞争。
   - 支持从历史树指定 `entry_id` 原位分支（Fork/Branch）与满足消息前置条件的 `continue()` 续跑。

3. **原生输出与线性增量事件流合同（Wire Delta-Only）**：
   - Core 通过 subscribe 观察消息块、工具及 turn 事件。agent_end 是最后一个循环事件，等待 waitForIdle() 后再检查业务结果。只有 coding-agent 的 AgentSession 提供 agent_settled。Core 模式禁止依赖该事件。
   - 模型流和工具进度在服务端按权限投影。只有允许展示的正文、阶段摘要和业务卡片可进入 gRPC 和 SSE。无流式能力时如实显示等待并一次提交结果，不拆字模拟。
   - 工具结果严格分离模型可见 `content`、UI 渲染 `details` 与程序化校验 `structuredContent`（均属于 `AgentToolResult`）。持久化前按白名单提取效果 ID 和核验状态，与 toolCallId 关联。ToolResultMessage 不含 structuredContent 或 terminate，恢复时重新查询业务回执。details 进入 UI 前也必须脱敏。

4. **原生树形持久化与安全 Compaction**：
   - 在 PG `agent` schema 中持久化 Pi `SessionEntry` 树（`id` / `parent_id` / `entry_type`：`message` / `compaction` / `branch_summary` / `custom`，不破坏原有表权限约束），`SystemMessage` 采用增量 `sections` + `toolsAdded`/`toolsRemoved` 维持 Prompt Cache 前缀稳定。
   - 宿主通过 `transformContext` / `prepareNextTurn` 检查窗口，识别 isContextOverflow 后按 §4.7 决定是否调用官方压缩函数：按 `keepRecentTokens` 反向定位切分点，**绝不拆散 `toolCall` 与对应 `toolResult`**，生成不可变 `CompactionEntry` 后重建上下文；压缩与原文共存，审计不丢历史。

5. **标准 Hook 替代内核硬编码**：
   - `prepareRequest`：核验租约、执行修订、预算与实时授权，注入权威上下文快照；
   - `beforeToolCall`：统一校验工具权限、角色交集、参数约束、预算上限、重复失败读熔断与写入未知保护；
   - `afterToolCall`：记录操作回执、统一输出截断保护、提取 `structuredContent` 与媒体引用；
   - `finishTurn`：检测审批挂起（交接 Temporal）或明确终止条件，不硬编码领域回复文案；
   - 程序化预读/校验工具统一经 `runToolCall` 执行，确保与模型调用经过完全一致的审计与权限钩子。

<a id="pi-runtime-contract"></a>

#### 4.4.1 运行实例、消息和持久化的分工

以[固定版本实测](../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md#pi-source-audit)为准。这里只定义目标。SRC-AGV2-09 记录的 Vercel AI SDK 是现有调用基线，切换文本协议须同步修订设计54并通过渠道验证。媒体与向量供应商不随对话循环迁移。

1. **实例归属**。现有会话仓储以空间、项目、会话、分支和活动 Run 校验写权。同一分支只有一个活动执行者。用条件更新拒绝过期执行者。按活动 Run 创建 Agent，从当前分支恢复消息。禁止跨租户复用可变状态。工作结束解除订阅，释放队列和引用。子任务继承更小的权限、剩余预算、取消信号和目标版本。
2. **输入**。沿用 prepareRunInput 校验 manifest，给输入分配稳定 request_id，保留正文与引用位置。CustomAgentMessages 仅保存引用身份、版本与用途。transformContext 重验权限并裁剪，convertToLlm 最后投影。图片按实际模型能力转 ImageContent，视频与音频经授权工具返回帧、转写或明确不支持。禁止将媒体 URL 冒充模型已读取内容。
3. **控制**。普通空闲请求用 prompt。活动时接收纠偏、排队或停止，按操作 ID 去重，写入与 Run 同事务的控制记录，转交持有者调用 steer、followUp 或 abort。控制通道不能排在整个 prompt Promise 后。只有投影到具体请求且派发获确认才标已纳入。关停竞态下未消费的输入保留待处理，不自动产生下一笔费用。不同报价须重新批准。
4. **发模**。prepareRequest 核验取消、预算与未知写入，接着按授权路由创建唯一 StreamFn。沿用 resolvePlan、claimDispatch、markDispatched、settleAndFinalize。流式和一次性互斥。中途无最终用量不得按零结算。摘要、专家和溢出重试同样占预算，不得在 SDK 或测试入口另发请求。
5. **工具**。MCP 声明只规范化一次。Pi 校验参数并执行 beforeToolCall，业务端再查权限、修订和幂等键。只读操作可并行，混合批按 Pi 顺序执行。afterToolCall 校验结构和回执。独立调用 runToolCall 返回 isError 也要区分未发出、拒绝和结果未知。单次已核验画布写入可由 finishTurn 收尾，未核验、已取消、混合任务均不得套用。
6. **恢复**。持久消息以父条目定位分支，记录 schema、来源、调用 ID、效果 ID 和授权引用。只保留协议需要且策略允许的签名，禁止将原始思考作为展示或长期记忆。旧纯文本只能作为可读历史，不能合成工具成功或批准。压缩从完整轮次切分，保留未决调用与对应结果，摘要也带来源并在撤权时失效。编排只使用公开的压缩函数，禁用默认文件会话、终端工具和本机密钥发现。

| 中断位置 | 下一步 | 禁止行为 |
| --- | --- | --- |
| 末条为用户消息或已核对的完整工具结果 | 复核授权、预算、未派发记录后调用 continue | 再追加相同 prompt |
| 末条为 assistant，因长度中断 | 标记截断，用户确认继续后新增有来源的输入 | 直接 continue 或伪造用户消息 |
| 外部写入已派发但未收回执 | 按原效果身份查询，核实后补入唯一结果 | 重跑工具或根据模型文本推断成功 |
| 工具完成，审批或媒体仍等待 | 置 `waiting_approval` 释放内存 Pi 实例，由 PG `service_control_inbox` 与 Go 原业务单接管，UI 展示等待 | 以 `agent_end` 结束订单或常驻进程阻塞等待 |

#### 4.4.2 浏览器如何合并输出

保留现有 session/run-progress.helper.ts 的临时事件与持久序列分工。以 run_id、attempt、message_id、contentIndex 区分内容块，工具加 toolCallId，委派加 delegationId。临时事件按块内偏移去重，发现缺口读取权威快照。持久事件按服务端 seq 续读，临时 seq=0 不更新游标。终态以同一消息 ID 替换预览，丢弃旧尝试的迟到帧。不得逐帧持久化完整 partial。

conversation-state.ts 只归并一次。assistant-ui 负责消息、输入、停止和重试。scene-controls 与 run-interaction-card 只渲染服务端允许的 json-render 组件和动作。点击提交交互 ID 与版本，服务器复验后返回新状态。未知组件退回可读摘要。模型不能提供可执行代码、审批凭证或任意跳转。工具参数分片只作内部解析，收到完整参数并校验后才派发。

### 4.5 持久化、静态 Schema 与 Temporal 确定性恢复

1. **运行表与无 DDL 启动**：Prisma 7（`@prisma/adapter-pg` + `pg.Pool`）通过受限 `glowloom_agent` 角色读写 `service_sessions`、`service_runs`、`service_run_events`、`service_public_messages`、`service_control_inbox`、`context_summaries`、`user_preferences`、`context_manifests`、`gateway_dispatches` 与 `gateway_attempts`，物理表结构由 `backend/db/schema.sql` 引入的模块定义，`agent/prisma/schema.prisma` 仅做类型镜像，严禁 `prisma migrate` 与运行时 DDL（详见[设计54 §4.2](54-Agent服务AI运行时网关与Prisma数据层设计.md)）。
2. **受理与预算防重**：受理事务原子写入 Run、冻结的流程/资源引用、稳定 Workflow ID 与待启动指令；事务提交后可重复转发 Start，终态重复请求返回原 Run。付费操作在 Activity 派发前再次复核授权与剩余预算，操作 ID 绑定 `(run_id, node_id, logical_action)` 跨重试沿用。
3. **确定性与事件**　Workflow 只流转稳定身份、结果引用和小型控制数据。Activity 办理外部访问或交接给持租约的执行者。长 Activity 定期报告进度。事件先持久化，再经 Go 按公开递增序号续传。
4. **审批与回调**　Backend 在本域保存决定和待投递通知，Agent 接收原决定并通知对应工作流。重复或早到的信号按身份合并。停止后不再派发新动作，已受理订单按实际取消结果和用量核账。

**可编辑流程的受理和接管**　作者在画布提交 `creation_flow`，版本由 `canvas_id`、`revision` 和 `commit_seq` 组成。Go 复核项目访问、画布版本、引用一致性和入口互斥。Agent 按获准目录核对每一步的 `skill` 和 `digest`，检查 1～6 步之间的依赖、重复边和环路，冻结顺序与输出依赖。纯文字流程允许只交付正文。写卡片、写场景或请求单图报价至多选择一个末步，前面的分支须全部接入它。修改流程后需要重新提交，接管沿用原图和原步骤。

单图末步只接受作者本轮明确的一张图片要求，参考和上游输出不参与授权。Agent 等待期间同步标记流程步骤，Go 保存原报价、作者决定和待投递记录。恢复时读取原回执，缺通知补投原决定，缺写回响应先核对原命令。拒绝或撤权保留已完成的草稿。决策、扣费、素材归档和画布提交各有独立的确认依据。

<a id="domain-capability-contract"></a>
<a id="domain-extension-contract"></a>

### 4.6 零硬编码动态 Skill、领域编排与外部 MCP 注册

**标准 Skill 目录与三层解析（彻底替代 `capabilities/` 与 `domain.json`）**：
- **唯一开发真源**：内置产品 Skill 位于 `agent/resources/skills/<name>/`，遵循 `agentskills.io` 规范（`SKILL.md` YAML frontmatter + 正文、`references/` 静态资料、`agents/openai.yaml`），业务元数据统一声明于 `metadata['glowloom.*']`（如 `glowloom.output`、`glowloom.scope`、`glowloom.roles`、`glowloom.tools`、`glowloom.delivery`、`glowloom.studio_phrases`）。
- **运行时目录分层**：生产多副本统一经 `AgentBusiness` gRPC / Go MCP 从 PostgreSQL（`agent_business.skill_version`）读取已发布的内置/市场/团队/项目私有不可变版本（通过离线幂等同步命令将 Git 真源入库）；本地开发开启 `GLOWLOOM_SKILL_LOCAL_OVERRIDE=true` 时支持本地目录热覆盖调试。
- **三阶段渐进加载与动作与权限交集**：① 运行启动仅注入可用 Skill 轻量索引（名称、描述、适用范围）；② 显式选择优先于只读短语匹配（同等匹配请用户选择），激活后按不可变版本哈希固定正文；③ 参考附件通过只读工具按包内相对路径按需读取（严禁目录穿越，仅作为数据提供）。可见与可执行的差别见[工具许可](../../archive/legacy-docs/design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md#skill-execution-contract)。作者提供的 `allowed-tools` 不授予业务权限。

**动态能力生命周期合同**：

| 阶段 | Skill / 能力声明提供 | 宿主核验与执行保证 |
| --- | --- | --- |
| 注册与发现 | 作用域、不可变版本与内容摘要、适用任务与排除条件、输入/输出类型、专家/工具依赖、副作用与 `glowloom.delivery` 策略 | 校验引用、版本与 Schema 兼容性；按当前项目访问权过滤目录；缺必需依赖时明示不可用原因 |
| 委派与取证 | 任务目标、目标作品及修订、来源范围、预期交付、步数与子预算上限 | 固定指令/Skill/附件/工具版本；子预算计入父 Run 总额；父取消或项目撤权即时停止新增副作用 |
| 返回与采用 | 候选产物与差异、原文证据位置、未完成项与原操作回执 | 主 Agent 汇总展示；写入带 `expected_revision` 并发校验；收费生成走 Go 审批清单与原单核对 |
| 升级与下线 | 新版本与回退版本 | 新 Run 解析新版本；在途/恢复 Run 沿受理快照复核实时授权，依赖下线或失权时在对应步骤暂停并说明 |

**受控外部 MCP 注册合同**：运维通过只读挂载 JSON（`GLOWLOOM_AGENT_MCP_REGISTRY_FILE`）登记项目可用外部 Streamable HTTP MCP 与只读工具白名单，使用独立环境变量注入 Bearer 凭据，工具名强制加服务命名空间 `mcp__<server_id>__<tool>`；受理时固定配置摘要，调用前复核项目与角色授权，必需工具缺失或 Schema 变更时推理前即失败返回：

```json
{
  "servers": [
    {
      "id": "film-reference",
      "url": "https://film-reference.example/mcp",
      "projects": ["435dce0c-b3f3-4af8-a668-72c2cd56fc47"],
      "bearerEnv": "GLOWLOOM_EXTERNAL_MCP_FILM_REFERENCE",
      "tools": [{ "name": "lookup", "roles": ["continuity_reviewer"] }]
    }
  ]
}
```

<a id="agent-context-and-memory"></a>
<a id="creative-context-design"></a>
<a id="harness-module-contracts"></a>
<a id="project-rag-runtime"></a>
<a id="project-memory-runtime"></a>
<a id="agent-compaction"></a>

### 4.7 上下文装配、记忆归属、项目约定与压缩恢复

`ContextModule` 统一负责每次 LLM 调用的上下文装配与预算控制，官方 MCP Client 仅承担传输与工具发现，不持有会话或授权状态（详细 8 层管线与 `[E1]` 反证追踪见[设计53 §4.3](../../archive/legacy-docs/design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md)）：

| 信息类型 | 权威存放与写入者 | 装配与安全规则 |
| --- | --- | --- |
| 完整会话 | Agent PG（按组织/空间/项目/会话与主体隔离） | 近期完整问答优先入模；跨轮自动剥离旧思考正文；重试按本轮逻辑请求定位上下文，不把上一版答复或后来消息混入输入 |
| 任务目标与已确认约束 | Agent 记录当前目标、创作者确认约束、未决项与来源消息；报价/审批/资金/产物以 Go 为准 | 任务目标、当前选区、固定约束与必需工具协议属于必保留内容 |
| 区间摘要 | Agent PG `context_summaries`（可重建派生记录） | 仅覆盖已结束的旧问答区间并保留来源消息指针，与原文去重，按当前访问权重建或失效 |
| 持久偏好 | Agent PG `user_preferences`（用户显式保存，分用户/项目作用域） | 支持查看、编辑与删除；当轮明确指令优先于一般偏好；跨项目仅带通用偏好 |
| 项目约定（吸收自原设计 32） | Go 项目业务对象（角色/场景连续性、风格、时长等已确认约束） | Agent 仅可提候选，须具备编辑权限的创作者确认生效范围；更正基于预期修订建新版本，撤回即停用但可审计；镜头显式例外优先于项目默认 |
| 作品知识与证据 | Go 维护来源、版本、权限和引用回执 | 按 [设计50](../../archive/legacy-docs/design/50-创作项目知识库设计.md#subject-occurrence) 读取当前事实与缺口，入模与展示前重验 |
| 工作流状态 | Temporal 历史 + PG 用户投影 + Go 业务回执 | 恢复活动先查原回执与实时权限再重装上下文 |

装配顺序与引用核验见[设计53](../../archive/legacy-docs/design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md)，分层、压缩、偏好更正与撤权见[设计55](../../archive/legacy-docs/design/55-Agent短期记忆与长期记忆架构设计.md)。压缩保留当前请求、完整工具对和已确认约束。窗口超限只允许在没有外部副作用时重装一次。若已写入画布、调用工具或提交付费操作，先用原操作 ID 查询回执。

<a id="agent-resource-layout"></a>

### 4.8 Agent 服务目录结构与运行资源隔离

[SessionService](../../../agent/src/modules/session/session.service.ts) 管理 Run 的租约、取消、执行和结果持久化。[运行装配](../../../agent/src/modules/session/run-runtime.factory.ts)为每个 Run 创建一个 [RootAgent](../../../agent/src/modules/agent/root-agent.service.ts)，共享该 Run 的模型和工具预算。主智能体通过传入的进度与回执接口更新计划。[模块边界测试](../../../agent/tests/module-boundaries.test.ts)检查文件与功能目录之间的依赖环，包括类型引用。

以下是目标执行路径。[已复现的分支差异](../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)需要在[Plan48](../../archive/legacy-docs/plan/48-Agent执行链路解耦与任务恢复实施计划.md#orchestration-cutover)中联验。显式图也先过本轮限制。澄清、普通回复、逐场交付和审批都经过同一结果核验。

```mermaid
flowchart TD
  A[准入并固定版本] --> S[核对租约与原始指令]
  S --> B[确定本轮允许动作与停止点]
  B -->|停止| X[停止新派发并核对原单]
  B -->|可继续| C[读取授权选区、必要历史与可用能力]
  C --> D[通用主 Agent]
  D -->|缺项| F[只澄清缺失信息]
  D -->|直答| H[记录可公开的答复]
  D -->|图、逐场、单步或动态计划| J[选取就绪步骤，按需委派专家]
  J --> K{复核当前范围与效果}
  K -->|不允许| X
  K -->|允许执行| L[执行受权动作，核对回执]
  K -->|要求决定| O[交接持久等待，记录原提案]
  O --> P[读取已生效决定与原任务]
  P -->|仍有已授权步骤| J
  P -->|决定已处理或待核| M[核对可用结果、缺项与费用]
  L -->|需追加步骤且有预算| J
  L -->|本轮结束或待核| M
  X --> M
  F --> M
  H --> M
  M --> N[按执行修订保存结果再发布事件]
```

[运行上下文](../../../agent/src/modules/context/run-context.service.ts)并行读取允许使用的历史和候选 Skill。普通问答复用同一份系统指令。有主角色专属交付要求时，单独装配主角色指令，避免专家继承交付格式。[运行工具](../../../agent/src/modules/mcp/run-tools.service.ts)在准入时记录工具参数约束，执行时重新发现并校验。计划内复用角色、步骤和 Skill 的权限交集，重规划时重新计算。工具执行前复核授权、取消和预算，审批提案由会话交给 Temporal，确认工具对模型隐藏。

**运行装配与持久化**

- [会话仓储](../../../agent/src/modules/session/session.repository.ts)在事务内校验会话归属、请求幂等、执行版本和活动任务。首次准入的资源发现、重试的授权复核都在事务外执行。提交前重新加锁校验，重试还要核对原 Run 与领域快照。已受理的相同请求直接返回原结果。
- [运行仓储](../../../agent/src/modules/session/run-runtime.repository.ts)在执行入口核对租约，一次读取固定的 Skill 版本列表、角色提示词、画布 ID 和剩余额度，再按需读取 Skill 包。首次执行与接管使用相同路径。主智能体与子任务共享剩余额度，实际预留仍需通过数据库的租约与额度检查。只读重放显式使用 `replay`。
- [会话查询](../../../agent/src/modules/session/session-view.repository.ts)按用户、组织、作用域和项目过滤。消息分页、单条消息与事件回放先核验 Run 归属和状态，再按请求读取对应数据。完整 Run 详情单独组装消息、事件及待确认提案。

**交付、审批与恢复**

- [交付](../../../agent/src/modules/delivery/run-delivery.service.ts)负责输出校验、引用核验、分镜建议和画布写回。整集分镜逐场生成，写入前复核授权，取得场次回执后再推进。会话仓储按租约写入最终状态，写入成功后才发布完成事件。
- [审批](../../../agent/src/modules/session/session-approval.service.ts)先持久化提案，再中止本地生成并派发 Temporal 工作流。收到决定后复核其有效性。结果未知时按原决定查 Go 回执，禁止重新提交。读取时的迟到回执核验必须在会话权限校验通过后执行。
- [恢复](../../../agent/src/modules/session/session-recovery.service.ts)使用同一个定时器分别触发审批派发重试和非 Temporal 过期租约扫描。两项各自防止重叠，单条任务异常只影响该任务。仅在仓储成功接管可恢复的检查点后才重新进入执行入口。停机时停止调度、取消回执查询并等待在途扫描结束。

**组织与生命周期。** 组合入口创建仓储、网关、目录、策略、交付与记忆依赖，完成检查后才允许 Worker 领取任务。Session 持有受理、条件更新、查询与事件。将步骤选择、技能解析、画布冲突和验收分别交还对应模块。停机先停止领取，再完成可持久化的检查点、交还租约并关闭自有连接。验证时预置待处理任务，检查启动失败未派发、重复实例未双领、旧进程无法关闭新任务。

排障先查 `runId` 和 `phase`。工具发现看 `mcp.discovery`，输入和上下文看 `context.input`、`context.load` 与 `context.assemble`，决策和生成看 `intent`、`plan.select` 与 `pi.generate`。计划失败再按计划标识、版本和步骤查 `plan.execute`、`plan.review` 及委派回执。整集分镜查 `storyboard`，其余交付查 `delivery`，状态写入查 `persist`。业务操作以原回执为准，取消、重放和结果未知的处理见[计划48](../../archive/legacy-docs/plan/48-Agent执行链路解耦与任务恢复实施计划.md)。

| 目录 / 模块 | NestJS 12 + Pi 权威职责 |
| --- | --- |
| `agent/resources/skills/<name>/` | 唯一内置 Skill 开发真源（`SKILL.md` + `metadata['glowloom.*']` + `references/`），离线幂等同步入 Go PG；本地开发支持 `GLOWLOOM_SKILL_LOCAL_OVERRIDE=true` |
| `prisma/`、`src/generated/` | Prisma 模型镜像 Go 的 agent schema，生成 Prisma Client 和 Protobuf 合同。禁止手改生成物或由 Agent 迁移数据库。 |
| `src/main.ts`、`src/app.module.ts` | 进程启动、依赖装配、资源释放。主 Agent 的决策与委派留在业务模块。 |
| `src/config/`、`src/common/` | 配置解析与校验，角色映射与兜底指令由 `agent-prompts.config.ts` 维护。跨模块共享的意图与预算类型、守卫、异常、管道与追踪拦截器归 common。 |
| `src/infrastructure/` | 连接工厂、客户端、协议转换与观测。具体目录见[设计54](54-Agent服务AI运行时网关与Prisma数据层设计.md)。仅依赖本层、配置与生成合同。 |
| `src/modules/transport/`、`session/` | HTTP 和 gRPC 入站、会话与 Run 生命周期、事件和恢复。会话状态由 session 定义。 |
| `agent/` | 主智能体决策、任务路径选择、主角色与专家调用、结果核验。 |
| `orchestration/` | 规划、步骤能力范围、DAG 调度与 Temporal 工作流。工作流只做确定性决策，外部访问由 Activity 执行。 |
| `delegation/`、`pi/` | 计划步骤由委派模块选择本地 Pi 或远程只读审稿。Pi 驱动主角色和本地专家的模型与工具循环，委派模块校验步骤交付。 |
| `skill/`、`mcp/`、`tool-calling/`、`hitl/` | Skill 发现与装配、MCP 会话管理、工具授权和执行、人工确认。画布冲突处理归工具执行。 |
| `context/` | 装配提示、历史和记忆，管理偏好、上下文预算与证据引用，不维护独立项目索引。 |
| `gateway/`、`reasoning/` | 模型选路、派发状态、用量、Go 结算衔接和推理策略。配额脚本归 gateway。 |
| `delivery/`、`evals/`、`governance/` | 交付策略、运行评测和管理入口。 |
| `agent/tests/` | `module-boundaries.test.ts` 检查分层、驱动归属、循环依赖和文件名，运行测试覆盖恢复与交付。 |

**命名与依赖**

业务目录均相对 `src/modules/`。按能力归属组织文件，模块内使用 `<职责>.<角色>.ts`，多词用短横线。客户端用 `.client.ts`，连接创建用 `.factory.ts`，仓储用 `.repository.ts`，运行状态容器用 `.store.ts`，类型声明用 `.types.ts`。直接导入拥有者，避免经无关模块转导。纯类型文件不承载运行逻辑。

基础设施只负责技术接入。连接由创建方关闭，传入的共享连接由调用方管理。新增业务状态、工具策略或证据规则时，应放到消费这些规则的业务模块。禁止基础设施反向引用业务模块。

**Run 状态与决策回执**

`session/run-transition.policy.ts` 定义合法来源和目标，仓储在事务内再次按实际状态条件更新。已完成或已取消的 Run 不得重新执行。失败后的迟到确认只允许 Temporal 在原错误为 `execution_outcome_unknown` 且提供决策 ID 时处理。过期租约的恢复由仓储按租约条件处理。

本地审批在同一事务中锁定 Run、登记决策、更新状态、标记回执并写入事件。Temporal 审批先持久化控制请求，再由工作流执行。重复决策按原 ID、授权版本和内容校验，返回相同的回执 ID 和执行版本。旧工作流缺少已应用标记时，只有终态和恢复事件都能对应原工作流才补记。实时通知失败可按事件序号重放。

Go 控制投递与 Agent 的 Temporal 投递各自原子领取 30 秒租约。领取次数仅用于本地回写校验，重投沿用原决策 ID 或工作流 ID。租约超时可能重复发送，接收方仍需去重。接管后旧进程不能重新排队或关闭新任务。对同一 Run，未执行的低版本指令若晚于高版本到达，只保存并返回 `superseded`，不再触发运行。仅写入收件箱的指令保持待确认，不能返回 `applied`。

**容器与路径隔离**：镜像将应用与 `runtime.proto` 打包至 `/app`，以只读根文件系统运行（仅 `/tmp` 可写）；扩展外部 MCP 注册文件以父目录只读挂载支持原子替换。容器根目录、Git 仓库、宿主机目录与其他项目路径均在模型可访问范围之外。

**会话来源与可写作品归属。** Go 校验会话所属项目、空间与发起人。生成区会话可无画布。新画布和产物属于发起会话的空间，团队对话只向本人开放，团队画布按[固定身份与共享边界](../../archive/legacy-docs/design/01-用户系统总体设计.md#team-space-design)开放。新画布名称不取私人对话内容。不迁移旧个人画布，不把其他空间画布绑定为当前目标。选择已有画布须验证当前项目与读写资格。项目知识、执行授权与付款保持原归属。离队后停止访问原团队会话与作品。

<a id="7159-可观察性运行手册及放行条件"></a>

### 4.9 可观测性、Prompt 治理与内容评测

在模型网关、Pi 角色委派、MCP 工具运行与 Temporal 活动边界建立 OpenTelemetry Span，继承 Go 的 W3C `traceparent`；Langfuse 管理角色 Prompt 版本（受理固定版本与正文，不可达时降级本地兜底）；所有外发观测与评测样例遵循脱敏与授权筛选。

| 评测维度 | 验证口径 |
| --- | --- |
| 首次解析忠实度 | 双盲预标注逐集事实与原文证据；固定作品/模型/Skill 报告结构字段、事实与有据事实 F1 及错认/否定/闪回失败数（详见[设计50 §6](../../archive/legacy-docs/design/50-创作项目知识库设计.md#parse-content-evals)） |
| 项目查询 | 核对出场查全率、误报、正反查询一致性、无依据回答与引用版本 |
| 审稿与改稿可用性 | 对比标准证据与实际召回的误判率；由编剧/分镜师盲评可操作性并核对原文跳转与改稿复评 |
| 轨迹与资金正确性 | Jest + 可控模型回放与业务模拟器验证授权、取消、步数上限、原回执绑定与防重扣；短剧与第二领域（商品广告）同题对照验证通用性 |

<a id="first-agent-run"></a>
<a id="agent-production-contract"></a>
<a id="715-稳定服务再评估与详细执行合同"></a>
<a id="717-源码复核后的执行闭环设计"></a>

### 4.10 生产运行与六步交付合同

三入口统一沿以下六步闭环执行（第 4 步适用于请求写画布，第 5 步适用于收费制作；纯问答持久化答复即完成，剧本与资产归各自 Go 业务模块交付；首期普通画布单镜验收沿同一合同验证）：

| 次序与所有者 | 协议、持久化与交付不变量 |
| --- | --- |
| 1. 前端提交意图，Go 核实目标 | 前端提交稳定 `request_id`、意图、选中资料及版本、期望产物与目标对象；Go 核验身份、来源项目、目标归属、预算与 `expected_execution_revision`；同请求重试返回原会话、原 Run 与已受理交付目标 |
| 2. Agent 冻结能力，Go 受理交付义务 | Go `GoalContract` 记录本轮目标、目标作品与逐项交付义务；Agent 持久化目标摘要、Skill/附件/Prompt 内容哈希、模型发布与 `glowloom.delivery` 交付策略版本；受理响应丢失按原请求键回查 |
| 3. 宿主校验工具，Pi 产出候选 | Agent 按服务发现业务与画布能力，核验结构、效果、动作范围及本次授权。必需能力缺失则报告缺项。主角色与专家只提交有依据的候选 |
| 4. 宿主按策略写回，目标域提交 | 依据 `glowloom.delivery` 和本轮写入授权选择实际可用命令。先读目标与修订，再用稳定命令写入限定对象。独立 Canvas 在本域原子保存变更、修订及回执。跨域关联另行接续。Agent 核对目标后才展示已写入 |
| 5. 创作者确认报价，Temporal 推进制作 | 宿主依获准规格向 Backend 请求报价与提案。用户决定通过后才能由可信处理器确认。改规格、增项重报。Backend 管原任务，Temporal 等待已有业务回执。明确采用后才改对应目标 |
| 6. Go 核验逐项回执，前端投影作品状态 | Go 按目标、来源及版本核对单镜 `shot_delivery` 或多镜采用集合/时间线修订/导出工件，记录缺项与原因；**运行终态（`run.completed`）与作品交付完成严格分离**，前端展示作品完成必须检查 Go 逐项交付回执 |

**Agent 画布回执。** Agent 经 Canvas MCP 回读核验后，在 `canvas.scene.applied` 与 `run.completed.canvas_scene` 中携带同一份可选 `change`。第 1 版用 `version=1`、`kind`、`revision` 和 `commit_seq` 标识操作及提交位置。新建（`create`）沿用原节点引用。原位编辑（`update`）另给出 `base_revision` 和 `targets[].node_id`，每项的 `fields` 只列核验过的提交字段（`title`、`text`），不代表值一定改变。回执不复制正文，不授予读取或写入权限。再次打开时按当前权限读取节点并核对版本。旧记录缺少该字段时保留原展示，不能从新增数量为零推断原位编辑成功。

**短剧工作室「一场三镜」无媒体消费交接样例**：
1. **工作室 → Go → Agent**：选定剧本修订 `S4` 中一场、要求 3 张文字分镜；Go 受理请求 `R` 并绑定目标画布 `C`，默认媒体派发数为 0。
2. **Pi → 宿主 → Canvas**　Pi 输出三条候选及原句、对白、景别。宿主检查镜数与来源，按先行登记的操作 `W` 提交。目标域返回镜头 `H2`、节点 `N2` 与内容修订 `V1` 的对应关系。涉及 Backend 的作品关联按该回执另行核对。
3. **Go → 工作室 / 画布**：工作室按 `(C, N2)` 定位、画布按 `(H2, V1)` 打开字段；创作者手改对白得 `V2` 后要求仅改景别时，提交端校验修订并展示差异，采用新景别仍关联 `(H2, N2)`；若 `W` 响应丢失，查 `W` 即可找回原三行回执。

## 5. 异常、风险与恢复

| 故障 / 风险点 | 可观察表现与恢复边界 | 核对方式与防重保证 |
| --- | --- | --- |
| 输入授权撤回、成员移出或必需工具/Skill 下线 | Go 与 Agent 分别复核实时 Grant、Skill 版本与工具 Schema，立即停止新增副作用；前端标明受影响阶段 | 已交付作品按当前作品权限读取；在途运行暂停并给明原因，绝不按变更后的目录继续收费步骤 |
| 领域输出不合 Schema 或必交卡片缺失 | 宿主记录缺失路径，允许在本轮剩余步数与预算内修正一次；预算耗尽保留已产出有效候选并交用户处理 | 禁止将结构校验失败或未知证据编号的结果直接写回画布 |
| Go 已写画布或已扣费，但 Agent 响应超时丢失 | Agent / Temporal 恢复后按预先持久化的稳定操作 ID 查询 Go 原回执 | 已提交则直接补投影原节点与修订，确证未提交才允许重试；并发手改同字段时展示当前值与候选差异 |
| 审批已落库、Activity 崩溃或供应商回调丢失 | Temporal 重放历史后先向 Go 读取原批准、冻结项与业务任务；有上游任务则按原 ID 轮询或续传下载 | 身份不明的外部请求保持待核并进入对账；用户取消停发未派发项，已受理项按实耗结算 |
| 专家意见冲突或付费提案期间人工改稿 | 主 Agent 并列保留各方依据、适用修订与未决问题交给创作者裁决；提案失配时阻断原报价执行 | 改稿后回读最新目标并展示差异，继续收费制作必须重新生成与新内容匹配的报价与批准 |
| 部分资产归档或仅单一导出工件成功 | Go 记录逐项交付与缺项原因；前端可见已采用镜头、剪辑修订与已完成工件 | 宿主仅针对缺失项发起补绑或补导出，不覆盖已完成工件 |

## 6. 技术验证

产品验收条件见[PRD34](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md)与[PRD19](../../archive/legacy-docs/prd/19-完整创作Agent与Skill多Agent.md)，执行记录与真实证据见[Plan43](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md)与[Plan44](../../archive/legacy-docs/plan/44-AI短剧制作多Agent编排执行计划.md)。

| SRS ID | 设计章节或决策 | 技术保证与验证通过条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| `FR-AGV2-01`、`FR-AGV2-02` | §4.1、§4.3、§4.8 | NestJS 12 + Fastify 5 + `ts-proto` 双向 gRPC + 官方 `@modelcontextprotocol/sdk` 全链路贯通；AST 边界测试通过（零 Mastra、零 `capabilities/`、零裸 `fetch`、零硬编码 Skill 名） | [PRD34](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md) · [Plan43](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md) |
| `FR-AGV2-03`、`SRC-AGV2-06` | §4.2、§4.4 | 对话网关以 pi-ai 调用已验证线路，媒体按原授权路径处理，思考链同轮保真/跨轮剥离/`reasoningTokens` 计量准确；Seedance 720p 单镜隔离验证报价、派发、用量与钱包核销一致 | [PRD34](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md) · [Plan43](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md#ai-runtime-gateway-rollout) |
| `FR-AGV2-04`、`FR-AGV2-05` | §4.5、§4.10、§5 | 无运行时 DDL 通过受限 `agent` 角色启动；分别在审批未送达、Activity 派发未返回、素材待绑镜三处注入故障并制造并发竞争与旧历史重放，验证一次派发、一次有效核销与单一画布绑定 | [PRD34](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md) · [Plan43](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md#batch-approval-acceptance) |
| `FR-AGV2-06`～`14` | §2.1、§4.6、§4.7、§4.10 | 三入口分别联验：生成区无画布答复与显式转画布、画布空新建零调用与带词幂等建画布、短剧「一场三镜」双向定位与手改冲突差异恢复；上下文压缩与撤权阻断零越权泄漏 | [PRD34](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md#agent-contract-acceptance) · [Plan44](../../archive/legacy-docs/plan/44-AI短剧制作多Agent编排执行计划.md) |
| `NFR-AGV2-01`、`NFR-AGV2-02` | §4.9、§5 | 全链路 W3C `traceparent` 串联 Go / Agent / Temporal / Langfuse；短剧与商品广告同题验证同一套授权、审批与交付合同，离线/隔离真库/真供应商证据分列记录 | [PRD19](../../archive/legacy-docs/prd/19-完整创作Agent与Skill多Agent.md) · [Plan43](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md) |
| FR-AGV2-15～19、NFR-AGV2-03、DR-AGV2-01、IR-AGV2-01 | [跨服务分工](#agent-service-owners)、[恢复](#agent-failure-handoff)、§4.10 | 三入口核验原要求与动作，审批和回执分别注入丢失。控制决定、业务效果、素材、文档提交和交付逐项复核 | [AC-AGV2-18～22](../../archive/legacy-docs/prd/34-Agent服务架构重构与技术选型.md#agent-ownership-acceptance) · [阶段验收](../../archive/legacy-docs/plan/43-Agent服务Pi架构重构执行计划.md#agent-stage-exits) |

[返回设计导航](00-设计导航.md)
