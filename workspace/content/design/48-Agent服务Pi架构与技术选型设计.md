# Agent 服务 Pi 架构与技术选型设计

本页维护织光新 Agent 服务的技术合同。按需求33的[运行时选择](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-11)与[向量库变更](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-12)，以 Pi、Vercel AI SDK、Mastra、Temporal、PostgreSQL 和 Milvus 从头设计。[完整选型](#agent-stack-contract)及[上下文与记忆](#agent-context-and-memory)从业务需求推导，[迁移起点](#agent-implementation-baseline)用于存量盘点。创作业务合同由[设计32](32-完整创作AgentHarness与Skill多Agent架构设计.md)维护。

## 1. 设计目标、约束与对应规格

承接 FR-AGV2-01～14 和 NFR-AGV2-01～02 的统一宿主、长任务、模型、授权和上下文规格。 [需求33](../requirement/33-Agent服务架构重构与技术选型需求.md)。

### 1. 摘要

织光在一个 Node.js 24 + TypeScript 服务内使用 `@earendil-works/pi-agent-core` 执行主 Agent 和专家的工具循环，向 Pi 注入 `streamFn`，将已授权的文本和多模态理解请求交给服务内的 Vercel AI SDK Core 与官方 Provider。Pi 负责角色委派与单次创作执行。需要跨进程恢复、等待批准或回调的任务进入 Temporal，由 Worker 执行相应 Activity。媒体生成沿独立的异步任务合同执行。Go 核验项目授权和业务写入，独占钱包记账。

PoC 验收的是这套 Pi 服务能否正确解析剧本、跨集取证、生成可定位的画布建议，并在重启后安全继续。迁移只切换新请求的执行归属，已经受理的任务沿原运行、批准和回执核对。

### 2. 参与者

| 参与者          | 职责                                                                           |
| --------------- | ------------------------------------------------------------------------------ |
| 项目所有者      | 确认全量原地重构边界、技术选型、网关/评测方案与切换窗口                        |
| Agent 维护者    | 维护 Pi 角色、Temporal Workflow 与 Activity、模型适配、评测与观测   |
| Go 后端维护者   | 维护模型目录和钱包的权威写入，提供内部 MCP 与强类型 gRPC   |
| 前端维护者      | 验证公共 `/api` 与对话 SSE 合同零破坏、审批交互与断线续传体验一致              |
| 运维 / DBA      | 维护 `backend/db/schema.sql` 离线变更、独立 `agent` 角色与自托管 Langfuse 部署 |

### 3. 背景

§3 的旧实现信息用于迁移盘点。全新实现以 §7 的技术合同和 §8 的可复验条件为依据。

#### 3.1 重构前的 Agent 服务

基于 2026-11-25 对仓库 `agent/`、`backend/api/proto/glowloom/agent/runtime.proto` 与 `backend/internal/execution/` 的源码核查：

| 痛点维度     | 现状事实                                                                             | 工程代价                                                                     |
| ------------ | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 传输层双轨   | 同时运行 NestJS/Fastify HTTP（4401）+ OpenAPI/oapi-codegen + gRPC `Invoke` HTTP 隧道 | 维护四套协议与生成链；gRPC 仅是 HTTP method/path/body_json 包装，失去强类型  |
| 核心生态小众 | 依赖 `@earendil-works/pi-durable` 1.5.0 及定制 `runtime_*` 持久化表                  | 与 Vercel AI SDK、MCP、主流 Prompt Cache/Thinking/Eval 生态脱节              |
| 数据层冗余   | `pg` + Prisma 7（`@prisma/adapter-pg`）+ Kysely 三套访问层并存                       | 仅 4–5 张核心控制表却维护完整 Prisma 生成链，构建与心智负担重                |
| 校验体系分裂 | `class-validator` / `class-transformer` + `TypeBox` 并存                             | 与 Mastra / Vercel AI SDK 原生 Zod 生态割裂                                  |
| 评测与观测弱 | 缺少标准化的轨迹评测（Trajectory Evals）与线上 Prompt 版本/Bad Case 闭环             | Prompt 迭代与多步工具调用回归难以量化拦截                                    |

<a id="agent-implementation-baseline"></a>

**2026-11-30 迁移记录。** 当时的迁移文档记录服务使用 Mastra Agent、Workflow 和 Memory。模型工厂已经使用 Vercel AI SDK 的 Provider 与 `wrapLanguageModel` 连接 Go 受权网关。迁移时复用其协议、身份头和预算中间件，解除工厂返回值对 `MastraModelConfig` 的依赖。[模型工厂](../../../agent/src/business/gateway-provider.ts) · [中间件](../../../agent/src/business/model-middleware.ts)

现有 `@mastra/mcp` 接 Go 业务工具，`@mastra/pg` 保存框架状态。Pi 服务复用现有 gRPC、会话与运行标识、Kysely 控制层、项目工具、审批和钱包约束。既有可复现结果作为迁移回归基线。实施进度与近期隔离验证见[执行计划](../plan/43-Agent服务Pi架构重构执行计划.md)。

#### 3.2 不可绕过的约束

1. **数据库唯一真源**：`backend/db/schema.sql` 是仓库唯一 PostgreSQL 结构定义；严禁 `migrations/` 目录、自动迁移工具与服务启动/运行时动态 DDL。`agent` 继续使用独立 `agent` schema 与受限数据库角色。
2. **Go 单体权威边界**：身份认证、组织/项目授权、积分/预算预冻结与结算账本、权威业务数据（剧本、设定集、分镜、画布、素材）仍归 Go 模块化单体（[设计47](47-Go模块化单体架构与RPC集成设计.md)）。
3. **公共前端合同不变**：浏览器仍经 Frontend 同站代理访问 Go 公开 `/api` 与 SSE，不直接暴露内部 gRPC 或内部 MCP。
4. **编码规范**：Go 代码遵循 Google Go Style Guide 与 `adapter → application → domain`；Agent TypeScript 代码遵循 Google TypeScript Style Guide（strict ESM、扁平模块、禁止无职责 `common`/`utils` 与手写 barrel）。

### 4. 目标

#### 4.1 设计目标

- 通用创作和单项创作共用 Vercel AI SDK 模型网关、受权工具与同一套运行记录。主 Agent 可直接答复、委派专家或启动已提交的流程图。
- 以已有 gRPC 和内部 MCP 连接 Go。每个模型调用、工具操作和画布交付都可追溯到原请求、项目、资源快照及证据。
- 持久化关键事件、阶段结果、等待条件和执行身份，使流程可在服务重启后恢复。生产切换须经封存剧本质量、业务权限和资金回执联验。

#### 4.2 实施边界

首版允许第三方自助公开发布声明式 Skill 及静态资料。代码执行工具、供应商连接与资金操作由平台持有。平台维护者可以登记领域专家及其依赖。工作室开放配置的范围、第三方托管独立专家和代表客户接入外部企业服务，各自需要产品决策。DSH 的作用域和资源装配用于设计参考，BeefTV 用于创作交付对标。[既有范围确认](../research/03-短剧制作平台源码与发行包对照调研.md) · [领域接入范围](32-完整创作AgentHarness与Skill多Agent架构设计.md#domain-extension-contract)

### 6. 价值

同一事实可从镜头评审卡跳回原剧本并按修订复评。单一运行身份串联授权、付费任务、画布更新与重放。运行存储和评分输入由织光定义，模型或 Skill 更换后仍可用同一批作品复现质量差异。

## 2. 关键场景与流程

### 5. 使用场景

| 场景 | 运行路径 | 可观察的结果 |
| --- | --- | --- |
| 自由创作与委派 | Go 受理，Pi 主 Agent 在请求内完成短任务或向专家传递选区、目标和工具范围 | 用户可直接解析某一集，查看结果引用的原文 |
| 多阶段创作与收费 | 流程调度就绪节点，写入已拟定的媒体报价清单并等待用户确认 | 用户可编辑生成参数，明确批准列出的多项后继续 |
| 修改一镜与重连 | Go 校验目标修订，前端凭运行事件和业务回执定位原镜头 | 手工变更得到保留，有冲突时展示待采纳的建议 |
| 重启后继续 | Temporal Worker 重放流程历史，按稳定操作身份核对待决审批及供应商回执 | 重放同一业务操作取得原结果，创作者可重新打开原评审卡 |
| 内容质量评估 | 在获准、封存的剧本上分别评解析、检索和审稿 | 开发者可区分漏抽事实、漏召回证据和证据齐全时的误判 |

## 3. 备选方案与取舍

本设计沿用需求33已确认的 Pi 角色循环、Vercel AI SDK 模型网关、Mastra MCP 工具连接及 Temporal 长任务调度。PostgreSQL 和 Milvus 的项目证据边界见设计50。一次结构化生成、带 Skill 的单主 Agent、按需委派的多 Agent 均可在此合同内做同题比较。AI SDK ToolLoopAgent 与 LangGraph.js 是重新评估循环或可中断图时的候选。保留同模型、同预算和同题的对照结果，再决定是否变更既有选型。[选型来源](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-11) · [调研12](../research/12-Agent与项目RAG产品方向决策报告.md) · [项目检索设计](50-创作项目知识库设计.md)

## 4. 详细设计

### 7. 方案

#### 7.1 Pi 服务目标拓扑

```mermaid
flowchart LR
  UI["创作者 · 画布 / 工作台 / 对话"] <-->|"HTTP / SSE"| Go["Go API · 项目授权 / 目录 / 钱包"]
  Go -->|"AgentRuntime gRPC"| H["Node.js Agent 服务"]
  H --> C["上下文装配 · 会话、约束、选区与证据"]
  D["领域包 · 专家职责、Skill、工具依赖、工作流"] -->|"按作用域和版本发现"| C
  C --> P["通用主 Agent · Pi"]
  P <-->|"受限子任务与候选、出处或不足"| E["按需委派的领域专家 · Pi"]
  H -->|"按业务 Run ID 启动或查回"| W["Temporal 服务 · 长任务历史 / 消息 / 计时器"]
  W <-->|"任务队列"| WK["Agent Worker · Workflow / Activities"]
  WK -->|"有界创作步骤"| C
  P --> M["Mastra MCP · 工具连接"]
  E -->|"专家获准的工具"| M
  M -->|"受权调用"| MCP["Go 内部 MCP · 剧本 / 证据 / 画布"]
  C -->|"经 Go 核验并回源"| MCP
  P -->|"streamFn · 单次推理"| GW["Agent AI 网关 · Vercel AI SDK + 官方 Provider"]
  E -->|"同一 Run 的预算"| GW
  Go -->|"已批准的异步媒体任务"| Media["Agent 网关的媒体任务适配"]
  GW -->|"已发布模型线路"| Up["理解模型供应商"]
  Media -->|"提交与按原任务查询"| MP["媒体供应商"]
  Media -->|"冻结与结算命令"| Go
  GW -->|"冻结与结算命令"| Go
  C <-->|"原消息、区间摘要与显式偏好"| PG[("PostgreSQL · Agent 数据")]
  WK -->|"产物引用与用户进度投影"| PG
  WK -->|"按原操作提交或查询"| Media
  MCP --> K[("项目证据 · PostgreSQL + Milvus")]
  H -.-> O["OpenTelemetry / Langfuse"]
```

Go 接收作品与资金写入，Canvas/Yjs 计算协作变更，Agent 保存会话、独立摘要和运行投影，Temporal 持久化长任务执行历史。历史派发线路与切换盘点见[§7.4](#agent-gateway-support)。

<a id="agent-stack-contract"></a>

#### 7.2 Agent 服务完整技术选型

下表是从创作、权限、恢复和数据一致性要求推导的新服务技术合同。SDK 包的能力和织光业务责任分别列明。Pi 提供可注入的模型调用函数、工具循环、订阅和取消。模型协议的统一执行者是 Vercel AI SDK。[Pi Agent Core](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/README.md) · [Vercel AI SDK Core](https://ai-sdk.dev/docs/ai-sdk-core/generating-text) · [BeefTV 对标](../research/01-Agent服务架构与技术选型调研.md#beeftv-service-integration)

| 层 | 选用技术 | 职责与落地边界 |
| --- | --- | --- |
| 服务与通信 | Node.js 24、TypeScript strict ESM、Protobuf、`@grpc/grpc-js`、`@grpc/proto-loader`、内部 MCP | Go 通过 `AgentRuntime` 调度并转发 SSE。Agent 通过 `AgentBusiness` 取得运行授权，经 MCP 适配器将受权 Go 工具映射为 Pi 工具。Mastra MCP 负责连接与工具发现。Agent 依据角色、Skill 和项目授权装配调用。协议兼容性与取消通过 PoC 核验。[MCP 客户端](https://github.com/modelcontextprotocol/typescript-sdk#packages) |
| 模型网关 | Vercel AI SDK Core（`ai`）、项目已有 `@ai-sdk/*` 官方 Provider 与 `wrapLanguageModel` | 所有 Agent 的 LLM 请求归此处。按 Go 发布的模型、协议、线路和授权选择 Provider。Pi 的 `streamFn` 负责消息与事件转换，独立解析节点也调用同一网关。使用自有获准端点，官方 SDK 可在织光服务内运行。 |
| 多 Agent 与长任务 | `@earendil-works/pi-agent-core`、Temporal 服务与 TypeScript SDK | Producer 和专家以 Pi 执行。短问答可直接完成。带人工审批、供应商回调或需跨进程恢复的流程由 Temporal 推进，Worker 在有界 Activity 中运行专家、调用模型网关和受权业务工具。 |
| 网关与资金 | Agent AI 运行时网关、Go 模型目录及钱包 | Agent 选路并派发模型和异步媒体任务，归集可信用量、编排结算。Go 发布目录与价格，唯一写钱包。当前供应商派发仍在 Go，已接入的 Agent 视频 Token 预估仅覆盖计量。 |
| 持久化与记忆 | PostgreSQL 18、受限 `agent` schema、Kysely、`pg`、Zod | 应用库保存原始消息、独立的压缩摘要、显式偏好、资源快照、业务引用与用户进度投影。SSE 按应用库序号续传。Temporal 历史负责长流程重放。两者以稳定运行身份关联。应用表结构归 `backend/db/schema.sql`，Temporal 内部存储独立管理。 |
| 项目知识与私有画布 | Go 创作与证据域、PostgreSQL + Milvus、Canvas/Yjs、对象存储 | 按权限检索分集事实、来源修订和原文。向量模型经统一网关调用并固定发布版本，基准模型沿用已确认的豆包 embedding。创作落入私有画布，Go 提交画布修订并返回实际节点，媒体字节存对象存储。 |
| Skill 市场 | 声明式 `SKILL.md`、静态附件、内容摘要、平台工具白名单 | 用户手选或接受推荐。第三方可自助公开发布声明式包。织光独立编写参考 BeefTV 的自有规则、Skill 和验收样例，Go 在实际调用时核验工具权限。 |
| 质量与观测 | Jest、独立内容评分器、Pino、OpenTelemetry、自托管 Langfuse | 解析评事实及有原文依据的事实 F1，检索评 Recall@6、MRR 及无答案误报，分镜建议由创作者盲评。运行回归检查审批、恢复和画布交付。Langfuse 用于追踪与获准样例分析。[评测设计](50-创作项目知识库设计.md#parse-content-evals) |

Pi 上游另提供面向编码的宿主及标为实验性的 `pi-durable`。`pi-agent-core` 驱动 Agent 循环，适配层可沿用 `pi-ai` 的消息和事件类型。只有 Vercel AI SDK 网关持有本次调用所选的出站模型，Temporal 恢复长任务调度，Go 回执确定已经发生的收费与交付。该取舍保留原会话、作品与资金身份。[Pi Durable 状态](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/durable/README.md#L1-L7)

<a id="workflow-engine-choice"></a>

**长任务的执行归属。** 已确定引入 Temporal。跨集批量解析可按集扇出并等待合并，付费制作可跨越用户审批、供应商回调和素材落库。一个 Workflow ID 对应一个业务 Run，由同一份冻结流程图决定下一步。简短对话、已有资料的一次检索可由 Pi 直接完成。目标是缩小故障后的返工范围、恢复等待中的步骤和并行处理独立节点，供应商单次渲染耗时另行计量。

**Mastra 在新服务中的分工**

| 模块 | 在织光的价值、使用边界与退出条件 |
| --- | --- |
| Agent / Workflow | Pi 执行新角色循环。现有 Mastra 流程有真实的步骤定义和挂起快照，旧 Run 先由原 Worker 收尾。生产长流程首选原生 Temporal TypeScript SDK。固定模板可用官方实验性 `@mastra/temporal` 做同题验证，复用步骤定义，执行历史仍归 Temporal。适配器与动态画布的具体限制见下文。 |
| Memory / PG 存储 | 会话由 Agent PostgreSQL 管理。Mastra Observational Memory 作为压缩方法对照，评估关键约束保留、摘要成本、撤权处理和质量。用现有会话合同承接数据。项目证据检索归 Go。 |
| MCP / Skill | 新服务采用 `@mastra/mcp` 接 Go 内部 MCP。适配层核验工具发现、调用、超时、取消与连接释放，按运行授权向 Pi 暴露工具。Skill 发布、权限、冻结归织光。 |
| Evals / Studio | 优先复用现有短剧与轨迹 Scorers 作开发、CI 评测，可比较同一份 Pi 产物的错误定位与维护成本。关键事实及有据事实 F1、检索召回和盲评沿独立口径计算。Studio 可用于本地调试，线上画布继续通过公开事件与回执呈现运行。 |
| 观测 | 仓库有 Mastra Langfuse exporter 的构造函数，需由实际 Trace 验证发出链路。已有 Prompt 注册器直接使用 Langfuse；新路径关联 Pi、网关、Temporal Activity、Go 回执的追踪。在迁移前后验证同一操作能查全且无重复上报，决定旧 exporter 的停用时点。 |

**原生 SDK 与 Mastra 步骤定义的 PoC。** 原生路线以一个已部署、可重放的 Workflow 读取冻结的 DAG 摘要和拓扑，执行节点种类由平台预先登记。对照路线仅用锁定版 `@mastra/temporal` 将同一固定模板编译为 Temporal Workflow 与 Activities。官方适配器在构建时解析静态流程链，`resume` 支持按步骤恢复，`stream` 不支持，Studio 没有对应运行历史。现有流程使用 `state/setState`，画布图又由用户运行时提交，需分别评估改写量、审批和 SSE 投影。两路在隔离环境复用同一活动、固定模型结果与幂等用例，各自拥有单一执行历史。记录编译能否通过、编辑后能否运行、重启后的回执、历史重放、运维和依赖成本。当前适配器的实验状态限定其验证范围；插件稳定性和实测功能都满足后，才考虑固定模板的正式接入。[集成兼容表](https://mastra.ai/integrations/deploy/temporal#compatibility) · [模块与来源](../research/01-Agent服务架构与技术选型调研.md#workflow-engine-fit)

**统一入口与数据一致性**

1. 自有 Agent 和 AI 公共接口按业务命名。SDK 的目标基址为 `/api/ai`，完整资源为 `GET /api/ai/models`、`POST /api/ai/chat/completions`、`POST /api/ai/responses` 和 `POST /api/ai/messages`。现有工作区实现与调用方尚有数字版本段，切换时仅登记这组公开路由，同步调整客户端、接口说明和合同测试。原业务表、对象 ID 和账本继续沿用。各条路径保留授权、幂等键、错误语义和响应约定。供应商 URL 按供应商协议配置。
2. 作品、镜头、媒体和钱包由各自 Go 业务域权威写入。Agent 只写运行记录，传递作品身份、来源修订和证据位置。可重建的索引随来源修订更新或失效。画布写入携带预期修订和稳定操作身份，冲突时回读最新状态。
3. 幂等键绑定调用主体和业务操作。同一逻辑请求跨重试、重连或切换继续使用原操作身份、输入摘要、已批清单和计价快照。重放返回原任务及其回执，同键换参应被拒绝。改提示词、增项或重抽需新的明确确认。结果未知时先核对原任务，再决定如何推进。切换只改变新请求的执行归属。
4. 运行冻结实际流程、Skill/Prompt 内容和模型配置，恢复沿用原快照并复核当前权限。上述修订与摘要使同一镜头的旧建议、改稿后复评和对应费用都可追溯。系统以一个公开合同和一套正式数据提供这些能力。[产品验收](../prd/34-Agent服务架构重构与技术选型.md#agent-contract-acceptance)

#### 7.3 跨服务协议设计（已确认方向，字段细化为设计建议）

1. **`backend/api/proto/glowloom/agent/runtime.proto`（唯一协议真源，Buf 管理）**：
   - `service AgentRuntime`（Go → Agent）：
     - 会话与历史：`CreateSession`、`GetSession`、`ListSessions`、`UpdateSession`、`ListMessages`、`GetMessage`
     - 运行与控制：`StartRun`、`GetRun`、`GetCurrentSubmission` 和 `ApplyDecision`（受理审批或取消）
     - 流式订阅：`StreamRunEvents(run_id, last_event_id, identity)` → `stream RunEventFrame`
     - 探针：`CheckHealth`
   - `service AgentBusiness`（Agent → Go）：
     - `AuthorizeRun` / `ReserveBudget` / `ReportUsage`（与 Go 账本闭环）
     - `GetProjectDigest`（返回轻量项目目录与当前状态摘要，供 Run 启动注入）
     - `RecordApprovalAudit`（审批决策回写业务审计）
   - 鉴权：内部服务令牌 + audience 校验（非 local 环境叠加 mTLS），携带 W3C `traceparent` metadata。
2. **Go 内部 MCP Server（Agent → Go 业务工具）**：
   - 基于标准 MCP Streamable HTTP（内网监听，带服务令牌与每次调用的 `actor_id` / `project_id` / `org_id` / `run_id` 上下文透传）。
   - 暴露领域工具分组：项目/剧本读写、设定集（Bible）与主体库查询/更新、分镜与画布节点操作、媒体异步生成任务提交与状态查询。
   - 每个工具声明清晰 JSON Schema 与只读/写操作/计费副作用标签，供 Skill 白名单与审批拦截使用。

#### 7.4 现有 Go 模型调用链与协议基线

当前 Go 的 `backend/internal/execution/gateway` 按已发布模型代理供应商，Agent 使用内部受权入口。迁移时对照原始请求与回执核验工具调用、原生用量、缓存、取消和错误语义。已发布能力以实际线路为准。宿主通过 SDK、MCP 或 gRPC 发起出站请求。[网关协议](33-多设计模式驱动的模型与供应商接入扩展体系设计.md#ai-gateway) · [计价合同](41-模型销售定价与结算设计.md)

**Pi 与 Vercel AI SDK 的接线。** 宿主向每个 Pi 角色注入同一个受权网关的 `streamFn`。适配层把 Pi 消息、媒体输入和可见工具的参数定义转给 SDK。一次调用只产生一个模型步骤。SDK 返回文本、工具提议及调用 ID、结束原因、取消或错误和用量，适配层按 Pi 的事件合同交付。业务工具的执行函数只在 Pi 侧装配，由 Go 校验实际权限。普通单步抽取可直接走同一个网关。模型与媒体任务收到的供应商请求身份分别保留，遇到未知结果先查原回执。 [Pi 自定义模型调用](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/README.md#L202-L256) · [AI SDK 工具声明](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

**当前协议与验收。** 现有 Go Run 受权入口只接受非流式模型调用。首个接线用 SDK 的 `generateText` 取完整响应，再生成 Pi 所需的结束事件和工具调用。支持供应商增量、取消和可信用量的线路通过验收后，才启用 `streamText` 并标记真实增量。适配测试验证工具调用 ID 与结果匹配、一次工具提议只执行一次、取消信号到达上游、错误终态以及缺失用量时待核对。由授权网关控制尝试次数和预算，关闭 SDK 层自动重试，避免与宿主重试叠加。[Vercel AI SDK 的完整与增量响应](https://ai-sdk.dev/docs/ai-sdk-core/generating-text) · [Go 受权入口](../../../backend/internal/agent/adapter/http/llm_gateway.go)

异步媒体由 Activity 按稳定操作身份提交。Go 接收供应商回调并保存回执，通知 Temporal。Workflow 等待消息或持久计时器，计时到期才派短 Activity 按原任务查状态；等待期间释放 Worker 槽位。

<a id="agent-gateway-support"></a>

**当前支持范围（2026-11-27）。** Go SDK 网关的 Chat Completions、Responses 和 Messages 有独立 SSE 合同。Mastra 现有工作流通过内部 Agent 模型入口发起非流式请求，该入口在授权路径上拒绝模型流式请求。Gemini 客户端接线已存在，仍缺统一计量、授权和账本验收。Agent 进度事件、MCP 任务状态和供应商模型流分别验收。Pi 对应线路的协议保真为实施目标，发布范围以协议、型号和用量证据为准。 [接入与计费底座](33-多设计模式驱动的模型与供应商接入扩展体系设计.md#agent-gateway-billing)

<a id="ai-runtime-ownership-review"></a>

##### 7.4.1 模型接入与 AI 运行时网关的职责

[需求33 SRC-AGV2-06](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-06) 已确认目标分工。§7.4 的 Go 调用入口是现有实现，切换按 [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#ai-runtime-gateway-rollout) 执行。

| 边界 | 已确认职责 |
| --- | --- |
| Go 模型接入与目录 | 管理供应商、连接及凭据生命周期、模型预设、上游型号、能力和计价合同版本。受理验证并依据可信回执发布可用模型 |
| Agent 服务的 AI 运行时网关 | 读取获授权的模型与合同，使用 Vercel AI SDK 调用 LLM。网关负责选路、运行时预估、预算校验、派发、可信用量归集和结算编排。异步媒体使用其任务协议 |
| 产品调用入口 | 画布、工作台和对话共用运行时网关。普通生成以业务操作身份直接调用，支持无需对话 Run 的幂等提交与查询 |
| Go 积分钱包 | 唯一写入余额、冻结、实扣、释放、充值、赠送和流水。以稳定业务身份受理幂等命令并返回原回执 |

```mermaid
flowchart LR
    UI["画布 · 工作台 · 对话 · SDK"] --> API["Go 公开 API 与业务授权"]
    API -->|普通生成| Runtime["Agent 服务 · AI 运行时网关"]
    API -->|启动对话| Run["Agent 对话编排"]
    Run --> Runtime
    Catalog["Go 模型目录 · 供应商接入与验证发布"] -->|已发布模型与计价快照| Runtime
    Runtime -->|申请冻结与提交结算| Wallet["Go 积分钱包"]
    Runtime <-->|派发、结果与可信用量| Provider["模型供应商"]
```


- **服务边界与命名。** 管理台归 `ai-service`，供应商和模型配置归 `model-onboarding`。AI 网关归 Agent 服务，普通生成可独立于对话生命周期受理。浏览器继续经 Go 的公开 API。Go 接受并核验调用者、空间、项目和收费批准，再转交 Agent 网关。面向 SDK 的业务路径和切换约定见[统一入口与数据一致性](#agent-stack-contract)。
- **版本和凭据。** Go 提供绑定发布版本、报价合同、付款空间和权限的调用快照。供应商密钥的持久化、轮换和吊销归 Go。Agent 通过受控服务身份使用与批准线路绑定的凭据，调用身份关联供应商回执。Agent 的运行记录、日志和前端响应不存储明文凭据。
- **计费合同。** Agent 向 Go 申请预算冻结并凭回执派发，在可信用量到达后按原报价版本提交幂等结算。Go 在写入事务内验证余额、权限、稳定业务身份和冻结上限。每元 10 积分，文本授权段合计后向上取整，每个付费媒体任务须在已确认清单中，一次可确认多项，详见[设计41](41-模型销售定价与结算设计.md#agent-text-billing)。结果或实际用量待核对时保留原冻结。
- **切换条件。** 先用 Seedance 2.0 Mini 的 720p 单镜规格隔离验收报价、冻结、派发、用量、核销与释放，再接文本授权段和其他入口。每次尝试只有一个派发与结算所有者。切换影响新请求，在途请求沿原身份和冻结快照恢复。用受理后超时、重复恢复、并发预算和回退案例验证。

#### 7.5 持久化、静态 Schema 与控制层

1. **运行身份。** Go 传入用户、空间、项目、画布、请求及批准范围。Kysely 通过受限角色访问 PostgreSQL，沿用 `service_sessions`、`service_runs`、`service_run_events` 和 `service_control_inbox` 的业务身份。已确认的消息、流程节点产物、待批清单和工具回执须有可读的持久记录，表结构只在 `backend/db/schema.sql` 定义。
2. **开始与预算。** 受理事务写入业务 Run、冻结的图和资源引用、稳定 Workflow ID 与待启动指令。事务提交后可重复转发 Start，按同一 ID 查回已启动流程；终态重复请求返回原 Run。历史、任务队列、等待和重放由 Temporal 服务维护，数据库租约仅处理尚由旧引擎持有的工作或业务去重。Pi 付费调用在 Activity 内先校验授权与剩余预算。每个有副作用的操作按 Run、节点及逻辑动作分配稳定身份，跨 Activity 尝试沿用；旧调用结果未知时先核对。
3. **事件与续传。** Workflow 受确定性约束，仅传业务身份、产物引用及小型控制数据。模型、MCP、读写数据库或对象存储、媒体调用放在 Activity 中。产物和用户可见事件按稳定事件键幂等保存；异常中断后按原操作回执修复投影。Go 按 PG 公开序号向前端续传，控制流程由 Temporal 历史重放。剧本正文、媒体和凭据通过授权引用由 Activity 按需取得。
4. **审批、回调与取消。** Go 先验证当前权限、报价和输入摘要，在业务事务内保存决定与待投递通知。通知携带 decision ID / 业务事件 ID，以 Signal 唤醒对应 Workflow，需要同步返回流程处理结果时可选 Update。发送失败可重试，Workflow 接收重复或早到消息时按 ID 合并；Activity 派发前再次核对原批准。Go 对供应商回调先落业务回执再投递。消息缺失时由持久计时器触发受限回查。用户取消时停止尚未派发的节点，已受理的媒体任务按供应商取消能力和实际用量核对后结算。长 Activity 可按可恢复的进度记录 heartbeat；生产发布须验证旧历史能用兼容 Worker 重放。[Temporal 消息](https://docs.temporal.io/develop/typescript/workflows/message-passing) · [Activity 的幂等](https://docs.temporal.io/activity-definition#idempotency)
5. **存量承接。** 切换前盘点现有框架会话、消息、快照、待批操作和在途租约。给可转换的记录建立同一业务 ID 下的状态对应并隔离演练，核对输入、权限、预算、已完成步骤和回执。尚未能证明可恢复的运行由原所有者收尾。每个请求只有一个执行所有者。DBA 根据实际存量结构离线变更并验数。新进程以无 DDL 权限的角色启动。

#### 7.6 Pi 多 Agent 编排、记忆与声明式 Skill

**自由创作。** Producer 通过 Pi Agent 循环读取用户选区和项目摘要。一次明确的抽取任务可单次调用同一 Vercel AI SDK 网关。需要分工时，宿主创建子角色，把原 Run、任务目的、已准证据、所选 Skill 和工具交集交给该专家。每个角色只能使用本次授予的能力。子角色提交结构化产物、证据位置和明确的不足项，Producer 汇总成用户可审阅的结果。父子调用共用授权预算，取消信号传递到进行中的模型与工具调用。

**可编辑流程。** 创作者可编辑有向无环图。受理时校验节点、连线、Skill 和条件，固定流程定义与来源修订。Temporal Workflow 按冻结依赖调度就绪节点。一个节点只读取显式连入的产物，按连线声明决定输入顺序。模型角色使用 Pi。控制图的分支、定时和等待可确定性重放，报价及画布提交经 Activity 取得业务回执。节点成功后保存输出及目标引用。节点失败时显示出错阶段及已交付产物，后继节点等待处理。

**记忆与项目事实。** 织光按本节定义装配会话、任务约束和受权证据。Go 负责项目事实、权限与业务修订。MCP 返回的画布视图裁剪至既有的 40 KB 上限，截断标记和 JSON Pointer 支持继续读取。局部写入携带 `expectedRevision` 和 `operationId`。宿主可承接同轮已确认的局部变更。遇到外部改稿应回读目标并展示差异。[项目知识与跨集评估](50-创作项目知识库设计.md)

**Skill 装配。** 织光解析 `SKILL.md` 和静态附件，保存正文、摘要、来源及允许的工具绑定。实际工具取角色、Skill、流程阶段、当前项目授权的交集。适配器把已获准的 Go MCP 工具映射为 Pi 可调用的工具，将结果和原回执映射回节点。模型按需读取绑定的资料，第三方只能公开发布声明式资源。

<a id="domain-capability-contract"></a>

##### 领域包注册与委派

注册的领域包是一起发现和版本化的一组能力。宿主可在同一服务内装配这些能力，领域名称或供应商品牌无需成为主 Agent 的路由分支。业务上如何在 Skill、子 Agent、直接调用和工作流之间选择见[设计32](32-完整创作AgentHarness与Skill多Agent架构设计.md#creative-agent-composition)。

| 阶段 | 领域提供 | 宿主核验与执行 |
| --- | --- | --- |
| 注册与发现 | 作用域、来源、版本、适用任务与排除条件、输入及输出类型、依赖的专家或 Skill、可用工具及其副作用 | 校验资源引用、版本和输入输出能否衔接。只向该项目展示可用能力；若依赖未配置，说明缺少的能力，在用户同意的范围内交付可完成的部分 |
| 委派与取证 | 任务、目标作品及修订、需要的来源、预期交付、步数和额度上限 | 固定角色指令、Skill、附件和工具契约版本。分配的子预算计入父 Run 总额；父任务取消或项目撤权时停止新增操作。按任务只送必要来源引用、修订及摘录，打开历史引用和恢复时重验权限 |
| 返回与采用 | 候选产物和差异、证据位置、未完成项及已发生操作的回执 | 主 Agent 汇总后展示给用户。写入以预期修订做并发校验，遇手改保留候选。收费生成由 Go 按获批清单落实，重试先查原业务身份 |
| 升级与下线 | 新版本及兼容的依赖、样例与回退版本 | 新运行重新解析；旧运行沿受理快照复核当前授权。某版本失去授权或依赖已下线时，在对应步骤暂停并指出原因 |

Agent Skills 规范中的 `allowed-tools` 为实验字段，作者填写的版本可用于展示。宿主另行校验内容摘要和当前工具授权。MCP 可用于发现工具和读取输入契约，Go 仍需对每次业务调用校验权限、修订和费用。即梦等第三方 CLI 或企业 API 可另做供应商适配实验，验证账号授权、价格、原任务查询和产物绑定后再决定接入。供应商适配器可被多个领域复用。[Agent Skills 规范](https://agentskills.io/specification) · [MCP 工具协议](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [即梦两类接入的依据](../research/12-Agent与项目RAG产品方向决策报告.md)

<a id="agent-context-and-memory"></a>

##### 7.6.1 上下文装配与记忆归属

按全新服务设计。Agent 宿主负责组装每次模型调用的上下文，并把同一份结果交给 Pi 的上下文转换与模型适配。Pi 运行角色循环。Vercel AI SDK 网关基于选定模型的窗口、输出上限和多模态能力校验实际请求，报告用量。Mastra MCP 只负责受信任端点的工具发现、传输和连接生命周期；会话、运行授权、上下文与业务写入归各自所有者。[技术对照](../research/01-Agent服务架构与技术选型调研.md#pi-langchain-langgraph)

| 信息 | 存放与写入者 | 装配规则 |
| --- | --- | --- |
| 完整会话 | Agent PostgreSQL，按组织、空间、项目、会话与有权主体读写，保留按序消息、Run 与正文可见性 | 可回看原文。近期完整问答优先入模，分页历史与运行历史独立；重试按本轮的逻辑请求定位上下文，避免把自己的上一版答案或后来消息当成新输入 |
| 任务和已确认约束 | Agent 记录当前目标、创作者确认的约束、未解决问题与来源消息。报价、审批、资金和产物状态从 Go 权威读取 | 任务目标、当前选区、固定约束和必要工具协议属于保留内容。审批状态只由业务回执确定 |
| 对话摘要 | Agent PostgreSQL，按会话和消息序号区间保存可重建的派生记录 | 摘要只覆盖已结束的旧区间，保留来源引用。可按访问权重新生成。摘要与覆盖的原文在同一请求里去重 |
| 持久偏好 | Agent PostgreSQL，用户明确保存，用户范围或明确的项目范围 | 支持查看、编辑、删除；装配当前范围的有效偏好。当前操作的明确要求优先于一般偏好。跨项目只带明确保存为通用的偏好 |
| 作品知识 | Go 项目证据服务和 PostgreSQL，Milvus 保存可重建向量 | 按当前授权读取项目事实、来源修订与准确摘录。用户批准采用前，AI 建议保持草稿身份。详情见[设计50](50-创作项目知识库设计.md#project-vector-retrieval) |
| 工作流状态 | Temporal 执行历史、应用 PostgreSQL 用户可见投影与 Go 业务回执 | Temporal 保存流程控制和指向记录的引用。恢复活动先查原回执与当前权限，再重新装配必要上下文 |

装配顺序为平台指令及本轮授权工具、当前用户请求与选区、任务约束、授权项目证据、有效偏好、旧轮摘要与最近完整轮次。在调用前生成模型专属输入预算，扣除预留输出、推理占用及协议安全余量。计数涵盖指令、Skill、工具 Schema、工具返回、附件和多模态内容。使用网关提供的已校验模型限制，按模型可用的计数器或保守估算计算，并以实际用量校准。证据不足时缩小查询范围或请创作者补资料。预算不足时优先缩短低相关证据和历史，也可拆分长文档任务；仍超限时提供缩小范围的提示。运行中的调用保留成对的工具调用和返回及协议连续性。

每轮记录受限的装配清单，含 Run、角色、选区、消息区间、摘要 ID、证据回执及修订、Prompt 和 Skill 摘要、模型发布及预算。记录标识用于复评和故障排查。恢复沿原任务和输入边界核对当前授权；来源撤回或用户失权时，将相关项从新上下文和依赖摘要剔除。返回结果前再次校验影响输出的证据。无细粒度引用时，对受影响的整段内容采取限制。普通诊断日志只含标识、计数、耗时和失败类别。

主 Agent 委派时提交目的、截止范围、输入引用、可用工具交集和共享额度。专家拿到自己的角色指令、受权证据和任务邻近内容，返回候选、出处与不足。宿主按结构化合同汇集，后续节点只领取明确连接的产物和证据。不同会话、不同项目和未获授权的私有画布分别校验，不自动共享全文或摘要。

<a id="agent-compaction"></a>

##### 7.6.2 压缩与恢复

1. 触发。输入估算达到配置的压缩点、连续工具返回挤占预算，或网关明确判定窗口超限时，宿主选择较早的完整问答区间。保留当前请求、最近完整轮次、在途工具对和已确认约束。切片以消息边界为单位；剧本与附件通过引用和按需读取保留原文。
2. 生成。摘要是受预算约束的一次独立模型调用，经同一 Vercel AI SDK 网关，可按相同固定样本比较 Pi coding-agent 的保留机制和 Mastra 的观察式记忆方法。输出 Schema 包含保留的目标、创作者明确确认的约束、未决事项、产物引用和来源消息。禁止把模型猜测当成用户确认或项目事实。原消息保持可回看。长对话采用有出处的区间摘要，合并摘要时继续保留原消息指针。
3. 落库。摘要记录覆盖区间、输入摘要、当前访问范围、证据回执、模型／Prompt 和生成时间。并发按相同边界与输入幂等，发布核对原消息边界和访问条件。来源变化、删除或撤权时先阻断相关摘要读取，再按仍有权的范围重建。
4. 失败。摘要超时、输出无效或核验失败时回退到满足预算的完整近期轮次和可回读的关键约束。若无法保留关键约束，则保留用户输入并提示分拆或重试。窗口错误只在确认尚未产生外部效果的推理步骤重装一次。任何已受理工具、付费或画布写入，恢复时按稳定操作 ID 查询回执。
5. 产品表现。历史页面继续显示有权查看的原对话。Agent 使用了旧约束时可回指用户确认过的消息，用到项目知识时展示版本化引用。对来源变化、证据不足或用户需要补充的内容给出具体提示。偏好管理入口支持查看、修改和删除已保存项。审查依据显示来源、约束和更改建议。

数据保留期、记忆删除适用边界、模型窗口预留、各角色预算和质量门槛由产品、安全与开发集共同定稿。摘要和上下文装配的 PoC 见[Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#context-memory-poc)。

#### 7.7 可观测性、Prompt 治理与内容评测

采用 Pino、OpenTelemetry、自托管 Langfuse 和 Jest 回归。织光在模型网关、Pi 角色委派、工具运行和流程边界建立 Span，继承来自 Go 的 W3C `traceparent`。Langfuse 管理角色 Prompt，运行固定实际版本和正文。不可达时使用已发布的本地兜底。对外发送的观测字段按项目授权和脱敏规则筛选，样例进入评测集需取得授权。

| 要验证的问题 | 验证方法 |
| --- | --- |
| 首次解析是否忠实 | 两位标注者在看候选前确定逐集事实和证据。固定作品、模型与 Skill，分别算结构字段、事实及有据事实 F1，报告错认、否定、闪回和失败数。 |
| Agent 能否找到足够的证据 | 对同一问题用参考事实与实际解析结果分别检索，比较 Recall@6、MRR 和无答案误报。复核来源是否可见和当前有效。 |
| 分镜判断和建议能否使用 | 分别向 Pi 审稿角色提供标准证据和实际召回，比较误判。由编剧或分镜师盲评建议是否可操作，核对画布可跳回原文、接受建议后可按新修订复评。 |
| 多步执行与退出是否正确 | 宿主记录 Pi 调用轨迹，Jest 配合可控模型回放和业务模拟器验证授权、取消、步数、输入输出、实际绑定及重复收费。业务终态与评分口径独立于框架事件名。 |

PoC 使用同一批获准作品和固定预算，现有实现的历史输出可作为对照。结果用于定位 Pi 接入、上下文、Skill 和业务工具的问题，并决定交付范围及切换时机。耗时与成本随质量报告附列。[内容评测口径](50-创作项目知识库设计.md#parse-content-evals) · [调研依据](../research/01-Agent服务架构与技术选型调研.md#parse-harness-trial)

<a id="agent-resource-layout"></a>

#### 7.8 Agent 服务目录与运行资源

承接[运行资源需求](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-04)。在现有 Node 服务内按职责替换执行内核，业务数据和服务入口各自独立。

| 资源或模块 | Pi 目标职责 |
| --- | --- |
| `agent/capabilities/<id>/` | 每个领域包用 `domain.json` 声明版本、输入输出、资料范围、工具及专家。直接使用的方法及附件随包发布。 |
| `agent/src/server.ts`、`config.ts`、`transport/` | 配置校验、依赖装配、gRPC、健康探针和优雅关闭。 |
| Pi 模型与角色装配 | 把统一网关的 `streamFn` 和角色受权工具装配到 Producer 与专家。Vercel AI SDK 负责受权 Provider。现有 `src/mastra/` 是迁出位置。 |
| `src/business/`、`src/skills/` | 连接 Go 授权与标准 MCP，映射 Pi 工具及受控业务回执，加载和固定 Skill 资源。 |
| `src/sessions/`、`src/database/` | Kysely + `pg` 保存会话、资源、结果、回执和用户进度。Temporal Worker 执行版本兼容的 Workflow 与 Activities。 |
| `src/observability/`、`agent/tests/` | 服务记录 Pino、OTel 和 Langfuse 观测，Jest 与隔离 PostgreSQL 验证宿主、审批和恢复合同。 |
| 服务仓库外的产品评测资料 | 产品评测方保存作品、输入分发、权限变体、盲评表及计分器。运行镜像只包含服务资源。 |

Go 管理供应商、凭据、模型目录和计价合同，以 MCP 和 gRPC 提供项目资源。模型可读的附件只来源于运行快照及显式授权的工具结果。[网关职责](#ai-runtime-ownership-review) · [创作项目知识库](50-创作项目知识库设计.md)

##### 资源配置与启动校验

本地从 Agent 包的 `package.json` 定位资源，独立于进程启动目录。镜像将资源打包到 `/app`，以只读根文件系统运行，`/tmp` 为临时空间；会话与资源快照在应用 PostgreSQL 中持久化，长流程恢复沿 Temporal 历史。gRPC 合同源位于 `backend/api/proto/glowloom/agent/runtime.proto`，镜像读取打包的 `/app/proto/runtime.proto`。

| 资源 | 默认来源 | 扩展与版本规则 |
| --- | --- | --- |
| 角色指令 | 宿主默认角色指令，可选 Langfuse 发布版本 | 受理时固定实际正文、摘要和可用的发布版本。 |
| 领域包 | `capabilities/<id>/domain.json`、同包 `skills/<name>/SKILL.md` 及附件 | `GLOWLOOM_AGENT_DOMAINS_DIRS` 追加只读包根目录。包标识唯一。无项目上下文的目录仅展示已公开的本轮文本方法。运营方可在 `access.discoverable` 开启领域目录展示，`access.projects` 限制可见项目。Go 核验当前用户的项目访问权后请求该项目目录，返回类型、版本与内容摘要。发起任务时重新校验项目、版本及撤权状态。 |
| 独立 Skill 与外部工作流 | 运营部署按需挂载 | 分别用 `GLOWLOOM_AGENT_SKILLS_DIRS` 和 `GLOWLOOM_AGENT_PIPELINES_DIRS` 配置。未配置时两项均为空。 |
| 项目私有 Skill | Go MCP `skill_load_bundle` | 按项目授权及 `skill_id / version / resource_hash` 读取并固定原始附件。业务操作时再由 Go 校验当前授权 |

扩展目录的配置统一从 `src/config.ts` 解析，再由 `src/server.ts` 注入注册表。默认镜像随服务发布内置领域包。运营方可以额外挂载只读资源。工作流标识、Skill 标识和业务资源 ID 由请求选择，物理目录由部署选择。容器根目录、Git 仓库、用户主目录和其他项目目录均在模型的文件访问范围之外。

需要发布平台扩展时，可在部署专用的 Compose 覆盖配置中按以下方式注入。各类目录可以独立启用。

```yaml
services:
  agent:
    environment:
      GLOWLOOM_AGENT_DOMAINS_DIRS: /opt/glowloom/capabilities
    volumes:
      - /srv/glowloom/capabilities:/opt/glowloom/capabilities:ro
```

##### 智能体一次运行如何使用目录

1. Go 核对创作空间、项目、Run 及授权，提交意图、所选工作流或画布修订、模型与预算范围，并提供允许的业务资源引用。Producer 承接自由创作；有阶段和审批的任务由 Workflow 调度相应专家。
2. Agent 在受理时固定流程、Skill 正文和附件。Pi 角色先收到可用能力描述，再通过只读资源工具从该快照读取正文和相对附件。加载器核验路径、内容摘要和授权，附件只作为数据提供。
3. 角色、工作流阶段和 Skill 提供工具范围，Go 以当前 Run 授权再次核验实际调用。一般创作通过现有 MCP 工具读取或提交业务操作，收费阶段使用 Go 生成的报价和用户审批回执，具体出站、恢复与计费沿同一网关。
4. 发布新资源后，新 Run 使用新版本。等待审批或恢复的 Run 沿原资源快照执行，项目与工具权限按当前授权核验。原定义缺失、审批内容不再匹配或权限撤回时，保留已完成阶段和原回执，结束或请求重新确认，不按当下目录内容继续收费步骤。

随包的 `proposal-questions` 只读本轮提案，主 Agent 直接使用问题清单。`material-check` 可委派素材核查专家，从获准工具读取当前画布。缺少可选依赖时，只有请求显式允许部分交付才可继续，输出应说明证据缺口。收费动作通过独立审批合同处理。

**资源发布与执行。** 平台预设 Skill 和文件工作流随 Git/CI 发布，角色 Prompt 由 Langfuse 管理。第三方作者可在市场自助公开发布声明式 Skill，创作者可在画布上编辑流程图。运行时记录本次选用的内容摘要和流程。Producer 在项目授权内推荐或加载 Skill，Go 校验业务写入和付费清单。通用运行底座使用文件型工作流验证暂停与恢复。单项与整批生成使用 Go 正式报价、提案、授权延续及逐项业务回执，Temporal 等待创作者决定。执行范围与复验记录见[Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#batch-approval-acceptance)。

**单一服务与持久化。** 所有 Run 使用同一个 Agent 服务合同、业务 Run ID 和受限 PostgreSQL `agent` schema。长任务额外关联唯一 Temporal Workflow ID，执行历史归 Temporal。会话受理时固定 Skill 摘要与实际 Prompt。流程首次执行时把定义、Skill 附件和角色指令持久化为运行快照，恢复时读取同一份记录。发布资源只改变新 Run 的资源解析结果。Langfuse 版本号和内容摘要用于追溯来源。测试库用完整 SQL 初始化，新结构要求会话 Run 具备 Prompt 快照。 [成熟 Agent 服务调研](../research/01-Agent服务架构与技术选型调研.md#durable-agent-platforms) · [验收标准](../prd/34-Agent服务架构重构与技术选型.md#agent-resource-acceptance)

##### 会话来源与可写作品

Go 保留发起会话的项目、空间和创作者身份。团队来源的私有创作用作者个人空间的独立项目承载作品；显式选择现有团队画布时，作品目标是所选画布。会话回执必须包含本次已授权的绑定，重复创建使用相同目标。客户端凭 `canvas_id` 调用定位接口，取得当前可访问的作品项目和空间。

项目知识、执行授权和付款归属均来自发起会话的空间。写入卡片或提交 Yjs 命令时，Go 在提交事务中复核授权与目标。团队成员资格撤销后，原会话和来源读取失效；个人画布的访问取决于作品自身的权限。实时共享、交付工程副本与跨空间实际扣费分别验收。[私有入口验收记录](../plan/44-AI短剧制作多Agent编排执行计划.md#私有创作入口验收记录)

#### 7.9 用户故事与来源追踪

问题与确认编号见[需求33](../requirement/33-Agent服务架构重构与技术选型需求.md#agent-problem-to-design)，交付范围编号见[PRD34](../prd/34-Agent服务架构重构与技术选型.md#agent-product-scope)。

| 故事 ID    | 角色       | 场景与目标                                                                   | 来源                      |
| ---------- | ---------- | ---------------------------------------------------------------------------- | ------------------------- |
| US-AGV2-01 | 创作者     | 发起创作对话并动态调用剧本/分镜/画布工具，始终基于最新项目数据而非过时缓存   | SRC-AGV2-02、FR-AGV2-02/05 |
| US-AGV2-02 | 创作者     | 触发高成本批量生成时收到清晰审批卡片，刷新页面或服务重启后批准仍能续跑完成   | SRC-AGV2-02、FR-AGV2-04/05 |
| US-AGV2-03 | 平台维护者 | 在 Go 渠道表灵活配置直连厂商或中转路由，所有文本与多模态消耗统一计入计费账本 | SRC-AGV2-02、FR-AGV2-03    |
| US-AGV2-04 | 研发维护者 | 在 PR 阶段通过轨迹评测拦截工具调用回归，在线上通过 Langfuse 追溯全链路 Trace | SRC-AGV2-02、FR-AGV2-06    |

#### 7.10 待定问题

- **Temporal 部署。** 自托管或托管服务、命名空间与保留期、Worker 发布兼容和历史重放测试按运维条件确定。引入长任务运行时为已确认方向。
- **领域开放与自主范围。** 第三方自助发布声明式 Skill 沿既有范围执行。工作室自定义专家、第三方远程 Agent、供应商企业账户的代调用和专家接手对话分别评审。负责人需结合样例确定哪些候选草稿可自动写入、哪些修改先展示差异。所有收费媒体任务仍须列入用户明确批准的清单。
- **Langfuse 部署拓扑**：在 `docker-compose.yml` 中作为同栈服务启动，还是作为共享外部基础设施通过环境变量注入端点与密钥。
- **Redis Pub/Sub 启用时机**：单实例可用进程内总线，多实例使用 Redis 通知的部署时机按负载与联验决定。

<a id="first-agent-run"></a>

#### 7.11 首期普通画布运行合同

[SRC-AGV2-05](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-05) 确认先完成 Seedance 真实接入，再以普通画布单镜验收 Agent。Pi 在 Node 服务内执行角色和受控工具。Go 负责业务授权、模型发布、钱包及画布写入。以下流程是首期产品合同。

| 环节 | 运行职责 |
| --- | --- |
| 受理 | 画布侧栏展示平台选定的已验证文本模型和本轮最高积分。Go 核对用户、创作空间、项目及画布，固定文本授权段和发布版本。Node 固定实际 Prompt、Skill 正文与附件摘要，在受理回执中保留运行资源。 |
| Agent Loop | Producer 通过 Pi Agent 循环根据简报和当前画布选择直接回答、调用工具或委派专家。专家共用同一文本模型发布版本与授权段。每个模型步骤派发前取得稳定调用身份，受累计额度、步数、时限、取消和权限约束。工具返回结构化结果供下一步使用。运行以答复、需用户输入、到达预算、等待审批或失败显式结束或挂起。 |
| Tool | 读取通过 Go MCP 获取有界项目或画布视图。写入携带镜头身份、预期修订和稳定操作身份，由 Go 核验权限及修订后提交。遇到同字段冲突，返回实际修订和可复核差异。涉及消费的操作先交 Go 出具报价。 |
| Skill 与 Prompt | 平台发布声明式 `SKILL.md` 及附件。Producer 先根据描述选择本轮相关能力，需要正文及引用时按版本读取。系统 Prompt 管角色与行为，Skill 管工作方法，项目上下文提供事实。工具范围取角色、Skill 和当前 Run 授权交集，Go 审查实际调用。Prompt 由 Langfuse 版本化，发布版本以本地兜底支撑，运行使用固定正文。 |
| 媒体审批与恢复 | 每个 Seedance 任务都须列在用户已确认的报价清单内，用户可一次确认多项。Temporal 收到批准，Activity 按原操作身份发起 Go 业务操作，等待原任务得到终态，无需另调模型去轮询。视频归档后绑定到目标镜头的候选版本，用户显式采用。重连先补持久事件，重复确认、重启及未知结果先读取原回执。 |

迁移前的 Producer 通过现有非流式受权入口调用模型并推送持久运行事件。Pi 首次接入按 §7.4 核验实际协议，模型 Token 增量单独联验。短剧六阶段的定义和隔离恢复可复用同一资源发布与审批合同，生产阶段执行器仍需接入。[计费合同](41-模型销售定价与结算设计.md#agent-text-billing) · [普通画布验收](../plan/31-对话工作台与参考输入一致性实施计划.md#t-conv-24)

## 5. 异常、风险与恢复

撤权先排除证据和旧摘要，重试核对原审批和业务回执。过长上下文缩小装配范围。业务动作按原身份恢复，不能重复派发或收费。

## 6. 技术验证

由[PRD34](../prd/34-Agent服务架构重构与技术选型.md)定义产品接受范围，[Plan43](../plan/43-Agent服务Pi架构重构执行计划.md)负责复现、记录版本与证据。下面的技术验证按各场景的适用范围执行。

### 8. 实施与验收

#### 8.1 技术验收条件

1. **Pi 与模型网关接入。** 正常创作入口由 Pi 运行角色循环并经 Vercel AI SDK 调用模型。轨迹可定位父子角色、每次模型尝试、工具和实际成果。在途运行与回执核对完成、新长流程通过 Temporal 重放和回执核对后，再退役已排空的 Mastra 执行路径。`runtime.proto` 与公开业务路径保持同一语义。
2. **数据与恢复。** 受限 `agent` 角色可在无运行时 DDL 的前提下运行。验证同一会话、项目、镜头、批准、钱包回执和画布记录在迁移前后保持身份。分别中断审批已提交但消息未送达、Activity 派发已受理但未返回、素材已入库待绑镜三个位置；让两个 Worker 竞争同一重试、发送重复或早到消息，并用下一版 Worker 回放旧历史。核对一次派发、一次有效钱包核销和一个画布绑定，记录恢复耗时、人工接管及多集并行吞吐。
3. **协议与业务工具。** 用相同发布模型和授权入口检查实际请求、工具回执、取消、超时、输入/输出用量、缓存和可用的增量协议。Pi 只能使用本次授予的工具与预算。普通生成、工作台和对话沿同一网关，Go 钱包唯一核销。
4. **端到端创作。** 分集解析生成私有画布概览，跨集评审得到带证据和修改建议的评审卡，采用后生成新镜头修订并可复评。明确批准收费清单，再受理异步派发、查询和绑定。
5. **质量与观测。** 封存集按解析、检索、审稿分别出报告，记录使用的模型/Prompt/Skill、失败数和关键错例，达到预定发布门槛。Jest 运行确定性回归，获准任务可按同一 `traceparent` 在 Langfuse 中定位。PoC 的退出条件是质量与服务合同得到验证。
6. **第二领域接入。** 以短剧审稿和商品广告包装替换共用的主 Agent、预算、写回和恢复过程验证注册合同。加入仅含 Skill 的扩展，再加入需要独立取证的领域专家。实测同名匹配、缺参数、已撤回来源、旧包恢复、重复提交和并发改稿，核对实际授权与产物差异。产品采用率和单位采用成本按[设计32](32-完整创作AgentHarness与Skill多Agent架构设计.md#domain-extension-contract)的同题方法评估。

#### 8.2 实施承接

产品范围与验收标准见唯一对应 [PRD34](../prd/34-Agent服务架构重构与技术选型.md)，全量原地重构步骤、文件责任、验证命令与回退边界见 [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md)，实施状态与调度见 [BACKLOG](../../../BACKLOG.md)。文档评审通过不代表源码改造或验收完成。

[设计导航](00-设计导航.md) · [需求33](../requirement/33-Agent服务架构重构与技术选型需求.md) · [PRD34](../prd/34-Agent服务架构重构与技术选型.md)
