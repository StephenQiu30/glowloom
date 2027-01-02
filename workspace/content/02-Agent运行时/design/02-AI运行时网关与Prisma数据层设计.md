---
owner: agent
status: migrating
---

# Agent 服务 AI 运行时网关与 Prisma 数据层设计

> 关联需求：[需求33 · Agent服务架构重构与技术选型](../requirement/01-Agent服务架构重构与技术选型需求.md#src-agv2-06) · [需求04 · AI平台接入与预设管理](../../../archive/legacy-ai-gateway/requirement/04-AI平台接入与预设管理需求.md#src-ai-53) · [需求26 · 模型号池与多供应商路由](../../../archive/legacy-ai-gateway/requirement/26-模型号池与多供应商路由需求.md) · 关联设计：[Agent服务Pi架构](01-Pi架构与技术选型设计.md#ai-runtime-ownership-review) · [AI平台接入与统一模型网关](../../../archive/legacy-ai-gateway/design/07-AI平台接入市场调研与架构设计.md#ai-gateway) · [模型号池与采购计量](../../../archive/legacy-ai-gateway/design/40-模型号池与路由设计.md) · [推理链/Tool Calling/MCP与项目取证](03-Agent推理链路与工具调用及MCP与RAG协同设计.md) · 关联规范：[项目工程规范](../../../PROJECT.md) · 评审状态：**2026-12-23 技术选型重定型**（对话/推理/工具全面切换至 `@earendil-works/pi-ai`，媒体/向量直连受控 `undici`，彻底移除 Vercel AI SDK 与 Temporal）

## 1. 设计目标、约束与对应规格

### 1.1 目标与独立服务定位

将 **`agent` 建设为完全独立运行、独立部署、独立扩缩容的 Node.js 24 TypeScript 服务（镜像 `glowloom/agent`）**，保留 **NestJS 12** 作为极薄的 Fastify 5 + `ts-proto` gRPC 传输外壳，以 **Prisma 7（`@prisma/client` + `@prisma/adapter-pg`）** 作为唯一 ORM 数据访问层，并以 **`@earendil-works/pi-ai`（对话/推理/工具）+ 受控 `undici`（媒体/向量直连）** 构成极简、无双轨转换的**AI 运行时网关（`GatewayModule`）**：

1. **独立服务边界（零耦合部署与运行）**：
   - `agent/` 拥有独立的 `package.json`、冻结锁文件、`Dockerfile`（只读根文件系统）、环境变量命名空间与 CI/CD 门禁，仅通过强类型双向 gRPC（`:4402`）和受控内部 MCP 与 Go Backend 及独立 Go Canvas 交互，通过 Fastify 5（`:4401`）暴露探针（`/healthz`、`/readyz`），不向浏览器直接暴露端口。
   - **数据库物理与权限隔离**：仅持受限 `glowloom_agent` PostgreSQL 角色读写 `agent` schema，严禁跨 schema 直读/直写 Go 的 `identity`、`catalog`、`billing`、`creation`、`media` 业务表；Redis 独立前缀 `glowloom:agent:gateway:*`。
2. **单一 ORM 收口（Prisma 7 替代 Kysely）**：
   - 全面采用 **Prisma 7 + `@prisma/adapter-pg` + `pg.Pool`** 替代原 Kysely，消除双套数据访问层，提升开发一致性与类型体验；同时严格遵守业务库的结构约束（表结构在 `backend/db/schema.sql` 引入的模块中维护，严禁 `prisma migrate`、`prisma db push` 与运行时 DDL）。
3. **基于 `pi-ai` + 受控 `undici` 的极简 AI 运行时网关（彻底移除 Vercel AI SDK）**：
   - **文本 / 对话 / 工具 / 思考链**：统一由 `@earendil-works/pi-ai` 执行，注入受控 `fetch` 与 `maxRetries: 0`，直连 Pi `Agent`（零消息格式转换、零双轨适配器、零 `WeakMap` 签名绕路）。
   - **图片 / 视频 / 音频 / 向量**：去掉空壳 Vercel AI SDK 包装，直接经 `OutboundHttpModule.createControlledFetch` 发受控 HTTP 请求并向 Go 返回原始回执用于精确计费。
   - 完整闭环「幂等占位 → Go 鉴权与积分冻结 → 号池主备选路与共享配额占额 → 受控出站单次派发（`maxRetries: 0`）→ 真流式文本与思考链推送 → 可信用量归一化 → 幂等通知 Go 唯一钱包结算」。

### 1.2 对应规格与工程硬约束

- **承接规格**：[需求33](../requirement/01-Agent服务架构重构与技术选型需求.md) `FR-AGV2-01`～`06`、`SRC-AGV2-06`/`07`；[需求04](../../../archive/legacy-ai-gateway/requirement/04-AI平台接入与预设管理需求.md) `FR-AI-71`～`81`、`SRC-AI-53`；[需求26](../../../archive/legacy-ai-gateway/requirement/26-模型号池与多供应商路由需求.md) `FR-POOL-04`～`09`。
- **Go × Agent 权威分工**（沿用[设计48 §4.4](01-Pi架构与技术选型设计.md#ai-runtime-ownership-review)）：
  - **Go 持有**：模型目录、供应商连接、加密 API Key、模型发布与计价合同版本、项目权限校验、唯一积分钱包（余额/冻结/核销/释放流水）。
  - **Agent 网关持有**：运行态幂等派发记录（`agent.gateway_dispatches`）、逐次上游尝试轨迹（`agent.gateway_attempts`）、Redis 共享配额与渠道冷却、Vercel AI SDK 多 Provider 协议执行、Prompt Cache/思考链中间件、可信用量归一化。业务媒体任务、钱包及正式输出仍由 Backend 持有。
  - **项目资料读取**按 [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) 查询，不创建嵌入请求、用量或项目检索账单。通用模型能力与历史结算独立保留。
- **代码与目录规范硬约束**：
  - 严格遵循 **Google TypeScript Style Guide**（Strict ESM、NodeNext `.js` 相对扩展名、具名导出、`import type`、单引号、`PascalCase`/`lowerCamelCase`/`kebab-case`、接口无 `I` 前缀、禁 `any`、禁手写 `index.ts` barrel、禁无职责 `utils`）。
  - **NestJS 12 极薄传输外壳规范**：NestJS 仅承接 Fastify 5 HTTP 与 `ts-proto` gRPC 路由、Guard、Filter 与模块装配；参数校验统一使用 Zod v4，禁用 `class-validator`/`class-transformer`/Swagger/`@nestjs/axios`。
  - **零 Temporal 沙箱依赖**：2026-12-23 已决定物理移除 Temporal，不再维护 `workflows/` 沙箱目录与 `workflows.cjs` 打包。
  - **出站网络统一收口**：全仓除 `OutboundHttpService`（基于 `undici`）外严禁裸调全局 `fetch()`。

## 2. 关键场景与流程

<a id="gateway-business-boundary"></a>

2026-12-29 的[独立网关架构评审稿](../../01-AI网关/design/02-独立AI网关与号池调度架构设计.md#gw-ownership)描述派发从 Agent 进程迁出后的职责和版本兼容。下面保留现行设计与迁移背景。当前 HTTP 接口和独立运行限制见[源码核对](../../01-AI网关/research/01-Magpie与织光AI网关路由调研.md#gw-current)。

### 同一次创作的三类调用

按[服务分工](01-Pi架构与技术选型设计.md#agent-service-owners)分开记录下表的身份。**一次模型推理、一次批准和一次供应商尝试的数量可能各不相同。** 当前 RPC 以 `backend/api/proto/glowloom/agent/runtime.proto` 为准。统一网关是接入方向，每种模型按已验证发布能力分别开放。

| 调用方与目的 | 谁先落记录 | 结果与恢复边界 |
| --- | --- | --- |
| Pi 推理、文本或向量调用 | Agent 网关按步骤和请求摘要登记技术派发。Backend 通过 `ResolveDispatchPlan` 核准可用资源和计费条件 | Agent 记录协议帧及尝试，归一用量交给 `SettleDispatch`。Backend 核验原身份并写账。回报超时只补报，流式工具参数不完整禁止执行 |
| 普通生成或已批准的媒体清单 | Backend 核验原报价、用户决定、发布版本与预算，持久绑定请求和尝试。`SelectChannel` 仅选路，未产生生成效果 | 网关在已核准尝试内执行 `GenerateMedia`，大引用沿 `UploadMedia` 分块传输。Backend 保存原生回执、取回及审核结果。恢复先查原任务，不能把上传、选路、重复通知分别计成新订单 |
| 查看、采用、导出 | Backend 提供可读输出、任务与资产，Canvas 另存文档提交。导出按已选时间线版本办理 | 查看或重新绑定不再调用生成模型。导出有独立原单及结果。用户只重试失败交付物时，已成功的文件和费用保持原归属 |

**切换检验**　分别注入发送前确定失败、字节已发后断流、供应商已受理但未归档、归档成功但账务无响应。只有能证明未发出的失败才可按同一预算规则切换线路。其余情况按原尝试查证、补取或补报。对比业务请求数、技术尝试数、供应商受理数和有效核销数。缺少可查身份的通道停止自动重派。[故障复验](../plan/08-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)。

**对话失败提示**　文本调用仅根据网关明确返回的 `provider_pre_send_failed` 向助手传递本次模型请求未发出的状态。流式与非流式使用同一错误码。供应商返回的说明不能充当未发送凭证。该提示不触发自动换模型，不替代网关的逐次派发判断或整轮结算，对账与已有写入回执优先。

**发送前的解析边界。** 仅对已配置的目标且系统全部返回基准测试网段的情况，使用既有公共 DNS 解析器。解析器自身超时且调用仍有效时只重查一次地址，重查结果仍校验全部记录。连续两次地址查询超时可认定为连接前失败。此机制不重放供应商请求，也不改变主动取消、已有 HTTP 回执或发送后结果不明的结算规则。历史请求不能仅凭耗时追溯为未发送。

### 2.1 AI 运行时网关统一派发与结算时序

[设计07](../../../archive/legacy-ai-gateway/design/07-AI平台接入市场调研与架构设计.md#gateway-ownership)定义唯一准入。技术派发可从 Pi 或 Go 发起，统一以 Go 的 request_id 关联，技术占位不授予出站权。已冻结请求校验原许可，不再建单。GatewayModule 不依赖会话、Skill 或画布；普通生成可直接调度。参数和价格由 Go 冻结，Agent 校验合同版本和驱动能力、解析用量，不能改价。路由规则与补尝试上限只在[设计40](../../../archive/legacy-ai-gateway/design/40-模型号池与路由设计.md#pool-select)维护。

```mermaid
sequenceDiagram
    participant Caller as Go 公开 API / Pi Producer
    participant Ctrl as AiGatewayController (gRPC :4402) / 进程内调用
    participant Orch as GatewayOrchestratorService
    participant DB as PrismaService (agent schema)
    participant Go as Go AgentBusiness gRPC (目录/钱包)
    participant Redis as Redis (共享配额/冷却)
    participant SDK as Vercel AI SDK + 受控 undici
    participant Up as 模型供应商 API

    Caller->>Ctrl: StreamText / GenerateText / GenerateEmbedding (含 scope_id, idempotency_key, input_hash)
    Ctrl->>Orch: 校验参数 (Zod) 并进入编排状态机
    Orch->>DB: 1. 幂等占位 agent.gateway_dispatches (同键同参复用 / 异参 409)
    Orch->>Go: 2. ResolveDispatchPlan (鉴权 + 取已发布候选渠道/计价快照/凭据引用 + 新冻结或核原许可)
    Go-->>Orch: freeze_id + 合格候选渠道列表 + 模型参数/计价约束
    Orch->>Redis: 3. RouteSelector 按主备层级选渠道并原子占并发/配额槽位
    Orch->>DB: 4. 事务落库 agent.gateway_attempts (status='prepared') —— 事务立即提交，绝不持锁等网络
    Orch->>Go: 按已选尝试复核撤权与派发许可，仅取本次所需凭据
    Orch->>SDK: 5. ProviderFactory (maxRetries: 0 + 受控 undici) + Middleware (PromptCache/CoT)
    SDK->>Up: 6. HTTPS 公开目标出站 (防 SSRF / DNS 重绑定 / 禁 30x 跨目标重定向)
    Up-->>SDK: 流式 text-delta / reasoning-delta / tool-call / 终态 usage + provider_request_id
    SDK-->>Orch: 实时推送流帧；终态经 UsageNormalizer 拆解 input/cached/output/reasoningTokens
    Orch->>Redis: 7. 释放并发槽位并记入周期配额桶（失败按范围触发单 Key/配额组/线路冷却）
    Orch->>DB: 8. 更新 gateway_attempts (succeeded/failed/unknown + raw_usage) 与 gateway_dispatches
    Orch->>Go: 9. SettleDispatch (按 attempt_id 幂等回传归一化 Usage 与终态，驱动 Go 唯一钱包核销/释放)
    Go-->>Orch: 结算回执
```

**SDK 已冻结的 Chat 请求。** 上图的 `SettleDispatch` 用于 Agent 主动向 Go 申请授权的调用。公开 SDK 首批文本入口在 Go 已经产生请求和冻结，向 Agent 传入一条已审核候选、发布 ID、请求 ID 和冻结 ID。授权预算 ID 不充当 Agent Run ID。Agent 负责 Redis 租约、SDK 调用及用量证据，经原 RPC 返回终态。Go 在原单上保存回执后核销，沿用 `ai.settle` 任务向 Agent 调用 `AcknowledgeSettlement`。该方法只确认派发记录，要求服务身份和原请求、空间、冻结、发布一致。扣费确认还需核对成功派发、最终尝试与上游编号。未发送的释放确认仅匹配同一幂等键下有明确未发送证据的失败派发。两种确认均保留原始执行状态。确认丢失可重复处理，禁止重复冻结与采购。部署先确保 Agent 能识别驱动和结算确认方法，再开启该发布。回执型号须等于请求标识或已核准的精确快照。缺少实际型号、处理档、最终用量或明确结果时冻结保留，进入原单核对。

<a id="reviewed-dispatch"></a>

**已发布模型的关联与恢复**。Go 的 `ai.request.id` 对应冻结单和 Agent 的 `gateway_dispatches.id`、`freeze_id`。已派发尝试使用 Go 批准的 `ai.attempt.id`，与 `gateway_attempts.id` 相同。按技术派发、最终尝试、模型发布及上游凭证核对回执。Pi 的 `gateway_dispatches.request_id` 另存业务请求，不作为冻结键。原有历史尝试按其已保存关联读取。

Pi 只在发布规格允许且当步声明工具时接收工具调用。流式参数合并校验后交给工具执行方。带回工具结果的下一步独立准入、计量并核销，沿用原运行预算和模型选择。

Agent 生成提案从原报价读取发布版本、预占和授权上限。新批次用 `quote_unit=credits` 标记积分，零补扣仍以积分展示。审批和确认都核对原报价中的版本、金额、明细和上限。单项的 `quote_micros` 或批次的 `total_micros` 表示预占，`budget_micros` 表示本次授权上限。高于预占时，候选与对应分项另列 `authorized_micros`。批准前不冻结。确认时复核原单、各项授权、项目和运行余额，逐项绑定回执，一次事务冻结整批预占。某项少用后释放的余额可用于其他已获授权的补扣，各项扣款上限分别执行。

| 方向 | 准入和派发 | 丢失响应时 |
| --- | --- | --- |
| Pi 发起文本请求 | Agent 登记派发，Go 校验运行身份、模型选择和预算。`ResolveDispatchPlan` 只给已核验的候选与 `authorized_attempt_id`。缺少匹配尝试禁止发送 | Agent 持久化尝试和 `pending_report`，用同一身份补报 `SettleDispatch`。即使 Go 已扣款也只确认原账 |
| Go 发起 SDK 或媒体请求 | 已确认的报价或授权预算进入同一准入事务。Agent 用共享配额派发，Go 保存原始计量依据。媒体接受任务号、终态回执和结果归档是三个阶段 | 视频受理响应丢失时，`GetMediaTask` 只查匹配原身份、发布、请求和尝试的技术记录。取回任务号后沿原凭据轮询。没有唯一凭证时保留待核，不再提交生成。Go 完成核销或释放后可补发 `AcknowledgeSettlement` |

### 2.2 核心场景覆盖

| 场景 | 触发方式 | 关键流程与保障 |
| --- | --- | --- |
| 公开 `/api/ai/*` | Go 受理外接 SDK 请求后经 `AiRuntimeGateway` gRPC 调 Agent | Go 校验调用身份，Agent 执行流式推理与用量归集 |
| 普通生图、生视频 | Go 保留浏览器的报价与确认协议，经 `AgentRuntime.AdmitDirectCreation` 将结构化单项或批量命令交给 Agent | Agent 经 `AgentBusiness.ExecuteDirectCreation` 调用 Go 的原报价与确认逻辑。普通模式无需创建 Run 或调用语言模型 |
| Agent 模式生图、生视频 | Agent 在 Run 内通过授权工具完成报价与提案，获得创作者批准后提交原报价 | Go 复用普通模式的报价、积分冻结、入队、供应商回执、归档和结算能力。任务关联 `run_id`，普通模式无法确认 Agent 所属报价 |
| Pi 主 Agent / 领域专家多步工具循环 | `PiStreamAdapterService` 直接调用进程内 `GatewayOrchestratorService` | 同轮多步 Tool Calling 保真 `thinking` 与 `providerMetadata(signature)`，通过 `assistant.reasoning.delta` 发布角色进度，正文经 `assistant.text.delta` 发布，父子调用共用 Run 预算 |
| 主路建连前失败安全换路 | 首选渠道发送前建连拒绝或超时未发出 | 确认 `status='prepared'` 且未向网络发出字节时，释放原槽位并在同一截止时间内选独立备用渠道记第 2 条 `attempt`（最多补尝试 1 次） |
| 发送后断流或进程崩溃 | 网络已发出字节后超时、响应丢失或容器重启 | 立即将 `attempt` 标记 `unknown` 并阻断自动补发；恢复任务按 `provider_request_id` / 原尝试向 Go 查单或等待采购对账 |
| 异步媒体任务 | 原报价获准，Backend 沿同一业务任务协调网关执行 | 回调或查询结果先由业务域核验并落回执。需要跨步继续时，Temporal 按原请求核对结果。通知丢失只补查，页面关闭不影响原单 |

## 3. 备选方案与取舍

| 决策 ID | 选定方案 | 备选方案与取舍理由 | 复评条件 |
| --- | --- | --- | --- |
| `DEC-AGW-01` ORM 选型 | **Prisma 7（`@prisma/client` + `@prisma/adapter-pg` + `pg.Pool`）** 作为 Agent 服务唯一 ORM，彻底移除 Kysely | 放弃继续维护 Kysely 或 Prisma+Kysely 双轨：Prisma 生态成熟、团队协作成本低；Prisma 7 采用纯 TS Driver Adapter（无重型 Rust 引擎），配合「`backend/db/schema.sql` 唯一 DDL 真源 + 禁用 `prisma migrate` + 高并发锁原语走强类型 `$queryRaw`」兼顾开发效率与资金安全 | 若出现 Prisma 生成类型与 `schema.sql` 漂移，以 CI schema 核对门禁拦截，不恢复第二套 ORM |
| `DEC-AGW-02` 独立服务形态 | `agent/` 保持独立进程、独立镜像、独立 Prisma Client 与受限 `agent` schema，通过强类型 gRPC 对接 Go | 放弃把 Agent 并入 Go 或让 Agent 直连 Go 业务表：隔离 Node 24/AI SDK/Temporal 生态依赖与故障半径，保护 Go 钱包与业务表唯一写入权威 | 保持独立服务直至部署架构发生根本变化 |
| `DEC-AGW-03` 模型协议层 | **对话/推理/工具：`@earendil-works/pi-ai`（强制 `maxRetries: 0` + 注入受控 `undici` `fetch`）；媒体/向量：受控 `undici` 直连返回原始回执** | **2026-12-23 彻底移除 Vercel AI SDK（`ai` + `@ai-sdk/*` 5 个包）**：① 对话侧与 `pi-ai` 100% 重叠并强迫维护 ~900 行双向适配层；② 实测 `image-gateway` / `media-gateway` 仅将其作空壳包装，实际仍靠劫持 `fetch` 收原始 `receipt` 供 Go 计费；③ 向量侧 Ark 已直连 `controlledFetch`。彻底移除后依赖更轻、零格式转换、调试直达协议层 | 仅当新增官方无标准 HTTP 协议的特殊外部网关时另行评审 |
| `DEC-AGW-04` 幂等与配额分层 | **Prisma（PG `agent` schema）存不可变派发与尝试事实，Redis 存易失共享配额与冷却状态** | 放弃纯内存限流（多副本失效）或把资金幂等放进 Redis（淘汰即双扣）：PG 保证单次受理与尝试事实持久可靠，Redis 提供低延迟跨副本并发与滚动窗口配额 | Redis 故障时网关返回可重试 `503` 或按安全策略降级，严禁放宽资金幂等 |

## 4. 详细设计

### 4.1 独立 Agent 服务的 Google TS + NestJS 12 标准目录组织

通用目录与模块依赖见[设计48](01-Pi架构与技术选型设计.md#agent-resource-layout)，NestJS 规范见[PROJECT](../../../PROJECT.md#nestjs-服务)。网关由 `transport/grpc` 接收调用，`modules/gateway` 处理选路、派发、用量归一与回执，`infrastructure/prisma` 管理数据库连接。恢复先核对原派发身份和供应商回执。

### 4.2 Prisma 7 数据层规范与防漂移约束

1. **Prisma 7 配置与运行模式**：
   - `agent/prisma/schema.prisma` 顶部声明：
     - `generator client { provider = "prisma-client", output = "../src/generated/prisma", moduleFormat = "esm" }`
     - `datasource db { provider = "postgresql", schemas = ["agent"] }`
   - 每个 Model 显式使用 `@@schema("agent")` 与 `@@map("<table_name>")`，字段使用 `@map("<column_name>")`，保证 TypeScript 端遵循 Google TS `lowerCamelCase` 命名，PostgreSQL 端保持 `snake_case` 与 `backend/db/schema.sql` 逐列一致。
   - **唯一 DDL 真源纪律**：严禁提交 `agent/prisma/migrations/`，严禁在 CI、Dockerfile 或服务启动时执行 `prisma migrate` / `prisma db push`；新增或修改表结构先更新 `backend/db/schema.sql` 引入的 SQL 模块 并同步更新 `agent/prisma/schema.prisma`，再运行 `pnpm prisma:generate`。
2. **`PrismaService`（NestJS 基础设施封装）**：
   - 使用标准 `pg.Pool`（`max`、`connectionTimeoutMillis: 5000`、`idleTimeoutMillis: 30000`、`statement_timeout: 10000`）创建 `new PrismaPg(pool)` 并传入 `new PrismaClient({ adapter })`。
   - 实现 `OnModuleInit`（执行 `SELECT 1` 探活校验受限角色连通性）与 `OnModuleDestroy`（优雅关闭 `$disconnect()` 与 `pool.end()`）。
3. **标准 Prisma API 与强类型 `$queryRaw` 边界**：
   - 常规查询、分页、单行更新与交互事务统一使用 Prisma Client 强类型 API。
   - 涉及 PostgreSQL 专有并发控制原语（如 `SELECT ... FOR UPDATE SKIP LOCKED` 领取待恢复任务、`INSERT ... ON CONFLICT DO NOTHING RETURNING` 原子幂等占位、单调递增事件序号）时，统一封装在对应 `*.repository.ts` 内部，使用参数化 `Prisma.sql` + `$queryRaw` 并经 Zod 校验返回行，严禁字符串拼接 SQL。
   - **事务铁律**：所有 Prisma 事务仅包裹本地数据库读写，**严禁在 `$transaction` 回调内发起 gRPC、MCP、Redis 或 LLM 网络调用**。

### 4.3 AI 运行时网关持久化模型（`agent` Schema 新增表）

新增两张表统一定义于 `backend/db/schema.sql` 并镜像至 `agent/prisma/schema.prisma`，仅授予受限角色 `glowloom_agent` `SELECT, INSERT, UPDATE` 权限：

| 表名 | 核心字段与约束 | 权威职责与不变量 |
| --- | --- | --- |
| `agent.gateway_dispatches` | `id uuid PK`、`request_id uuid`、`scope_id uuid`、`org_id uuid`、`actor_id uuid`、`project_id uuid?`、`run_id uuid?`、`idempotency_key text`、`input_hash text`（SHA-256）、`model_key text`、`protocol text`、`model_release_id uuid?`、`freeze_id uuid?`、`status text`（`admitted / dispatching / succeeded / failed / unknown / cancelled`）、`settlement_status text`（`pending / settled / reconciliation_required`）、`pending_report text?`、`final_attempt_id uuid?`、`error_code text?`、`created_at`、`updated_at`、`completed_at`；`UNIQUE (scope_id, idempotency_key)` | 一次逻辑模型/生成调用的唯一幂等锚点。同 `(scope_id, idempotency_key)` 同 `input_hash` 重放返回原派发与回执；异 `input_hash` 拒绝 `409 idempotency_conflict` |
| `agent.gateway_attempts` | `id uuid PK`、`dispatch_id uuid FK gateway_dispatches`、`attempt_no int`（`>=1`）、`channel_id uuid`、`provider_id text`、`upstream_model_id text`、`credential_version text`、`pricing_version_id uuid`、`status text`（`prepared / dispatched / succeeded / failed / unknown / cancelled`）、`provider_request_id text?`、`finish_reason text?`、`raw_usage jsonb?`、`normalized_usage jsonb?`、`error_code text?`、`started_at`、`finished_at`；`UNIQUE (dispatch_id, attempt_no)` | 每次实际派发的不可变审计与恢复轨迹。同一 `dispatch_id` 至多存在 **1 条** `dispatched / unknown / succeeded` 尝试，严禁覆盖历史尝试行 |

### 4.4 Vercel AI SDK 多 Provider 工厂、中间件与安全出站

1. **`ProviderFactoryService`（协议适配矩阵）**：
   - 根据 Go `ResolveDispatchPlan` 返回的 `channel.protocol` 与精确 `upstreamModelId` 实例化官方 Provider：
     - `openai-chat` → `createOpenAI({ baseURL, apiKey, fetch: controlledFetch }).chat(upstreamModelId)`
     - `openai-responses` → `createOpenAI({ baseURL, apiKey, fetch: controlledFetch }).responses(upstreamModelId)`
     - `anthropic` → `createAnthropic({ baseURL, apiKey, fetch: controlledFetch })(upstreamModelId)`
     - `google` → `createGoogleGenerativeAI({ baseURL, apiKey, fetch: controlledFetch })(upstreamModelId)`
     - `openai-compatible` → `createOpenAICompatible({ name, baseURL, apiKey, fetch: controlledFetch }).chatModel(upstreamModelId)`
     - `embedding` → 对应 Provider 的 `.textEmbeddingModel(upstreamModelId)`
   - **强制护栏**：
     - 所有 `generateText` / `streamText` / `embed` 调用一律显式传入 **`maxRetries: 0`**，禁止 AI SDK 隐式重试；
     - 自定义 `controlledFetch` 委托 `OutboundHttpService`（`undici`）：仅允许 HTTPS 公开目标（按连接策略拦截回环/私网/链路本地/云元数据 IP）、固定 DNS 解析结果防重绑定、强制 `redirect: 'error'`（防 30x 携带 `Authorization` 跨目标泄漏）、自动绑定级联 `AbortSignal` 与 W3C `traceparent`；
     - 上游 `apiKey` 仅存在于本次单次调用栈内存，构造 Provider 后不缓存、不落库、不进 Pino/OTel/Langfuse 日志。
2. **`GatewayMiddleware`（`wrapLanguageModel` V3）**：
   - **Prompt Cache 锚点固定**：复用 `pinPromptCacheAnchor`，把动态尾部块（`<project_digest>`、`<canvas_changes>`、`<storyboard_targets>`、`<plan>`）排除在 Anthropic `ephemeral` 缓存断点之外；
   - **思考链策略注入**：调用 `ReasoningPolicyService` 将统一的 `effort: 'none' | 'low' | 'medium' | 'high'` 与 `budgetTokens` 映射为各厂商原生 `providerOptions`；
   - **预算前检**：派发前核验 Run 步数与模型调用上限，超限抛出 `ModelBudgetExhaustedError` 阻止出站。
3. **`UsageNormalizerService`（精确计量归一化）**：
   - 将 AI SDK 终态 `usage` 与各厂商 `providerMetadata` 归一化为强类型对象：`{ inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens, source: 'provider_usage' | 'missing' }`；
   - 防止重复计费：遵循各厂商口径区分 `reasoningTokens` 是否已包含于 `outputTokens`，原样保留 `raw_usage` 供采购对账；
   - 若流中断、超时或上游未返回终态用量，置 `source = 'missing'` 且标记 `settlement_status = 'reconciliation_required'`，**绝不按 0 结清或按估算强扣**。

#### 剧本卡片和审稿的输出格式

全剧拆解首轮曾有 4 集未写卡，其中一集返回额外字段，三集无法按卡片 JSON 读取。相邻集审稿还出现判断枚举越界及缺少判断列表。请求正常停止不能证明已经交付。仅要求 `json_object` 不能约束字段、类型或枚举。按[方舟结构化输出说明](https://ark.volcengine.com/region%3Acn-beijing/docs/structured-output-beta)和[模型能力页](https://ark.volcengine.com/region%3Acn-beijing/model/detail?name=deepseek-v4-1-flash)，在支持的 Chat 版本使用 `json_schema` 与 `strict: true`，实际可用性以目标渠道回执为准。

- Agent 根据已确定的交付目标，给无工具的单次拆解或审稿选择 `asset_cards_v1` 或 `review_findings_v1`。内部 HTTP 传固定枚举 `response_profile`。审稿还可附带 `review_labels`，只取本轮已授权、打开且版本匹配的原文编号。两者都纳入请求指纹。拒绝带工具、预授权候选或缺失运行范围的混用。用户正文、剧本、技能文本不能指定 Schema。
- 网关按实际授权的驱动与上游模型判断能力。本次仅覆盖 `ark_deepseek_text_v1` 的 `deepseek-v4-1-flash-261214`。从同一套 Zod 结构生成闭合对象、必填字段、数组和枚举。其他模型保留原始协议，拒绝后不追加一次普通文本请求。
- 业务端仍检查非空、限长、引用位置、证据所属集数、目标版本及写入回执。仅凭格式正确不能认定人物出场或道具归属。诊断只关联格式名、严格模式、编号数量和尝试标识，按尝试回查真实结算。
- 审稿发起模型请求时才读取本轮的可引用编号，允许编号不连续。网关只接受合规、无重复且不超过单轮工具步数上限的编号列表。根据[方舟严格模式支持的枚举](https://docs.volcengine.com/docs/ark/structured-output-beta?lang=zh)逐次约束 `citations`。历史客户端未传编号时沿用原结构，网关不从提示词推断编号。交付前分别拦截未打开、缺少引用和正文夹带编号的判断。
- 授权校验在工具步数预留前因 HTTP 超时中断，单轮可重新读取一次当前授权。撤销、权限拒绝、运行取消都停止。恢复分支不重放工具执行、模型调用或计费请求。预读日志分开标记历史、项目状态与审稿取证阶段。

### 4.5 选路、共享配额与双向 gRPC 协议扩展

1. **`RouteSelectorService`（遵循[设计40](../../../archive/legacy-ai-gateway/design/40-模型号池与路由设计.md#pool-select)）**：
   - 消费 Go 下发的已过滤合格候选渠道列表（Go 已完成规格/模式/地区/数据策略/固定端点硬过滤）；
   - 按「主备优先级分组 → 同级均分 → 渠道内轮询合法 Key」筛选，经 Redis Lua 脚本原子检查冷却键并占用并发槽位与周期配额桶（如方舟每分钟出图张数桶）；
   - 故障分级隔离：鉴权错误（401/403）冷却单 Key；余额耗尽冷却整个共享配额组；5xx/连接错误隔离该端点并按供应商 `Retry-After` 指数冷却。
2. **现行 gRPC 方向与关键方法**　源合同为 `backend/api/proto/glowloom/agent/runtime.proto`。
   - **`service AiRuntimeGateway`（Go → Agent）**：
     - `GenerateText(GatewayTextRequest) returns (GatewayTextResponse)`
     - `StreamText(GatewayTextRequest) returns (stream GatewayStreamFrame)`（帧类型：`text_delta`、`reasoning_delta`、`tool_call_delta`、`tool_call`、`finish`、`error`）
     - `GenerateEmbedding(GatewayEmbeddingRequest) returns (GatewayEmbeddingResponse)`
     - `SelectChannel(GatewaySelectionRequest) returns (GatewaySelectionResponse)`
     - `GenerateMedia(GatewayMediaRequest) returns (stream GatewayMediaChunk)`
     - `UploadMedia(stream GatewayMediaRequest) returns (stream GatewayMediaChunk)`
     - `EstimateVideoTokens(EstimateVideoTokensRequest) returns (EstimateVideoTokensResponse)`（保留现行接口）
   - **`service AgentBusiness`（Agent → Go）**：
     - `ResolveDispatchPlan(ResolveDispatchPlanRequest) returns (ResolveDispatchPlanResponse)`（Go 原子完成权限核验、模型/发布/计价快照查询、积分冻结与受控凭据签发）
     - `SettleDispatch(SettleDispatchRequest) returns (SettleDispatchResponse)`（Agent 按 `(dispatch_id, attempt_id)` 幂等上报 `provider_request_id`、归一化 Usage 与交付/费用状态，驱动 Go 唯一积分钱包核销与释放）
3. **Pi 真流式接入（升级 `PiStreamAdapterService`）**：
   - 替换原缓冲 `doGenerate` 调用：对已通过流式与取消验收的线路使用 Vercel AI SDK `streamText`，实时把 `text-delta`、`reasoning-delta`、`tool-call` 映射为 Pi 事件并经 `StreamRunEvents` 推给前端；同轮多步 Tool Calling 原样回传 `thinking + providerMetadata(signature)`，跨轮上下文装配自动剥离旧轮思考正文。

## 5. 异常、风险与恢复

图片订单由 Go 将本次已授权的 `attempt_id` 写入网关请求的 `request_id`。Agent 核对派发身份后，向支持的图片适配器传递同一关联标识。它只用于排查一次请求，不能替代供应商回执或用作重试许可。

图片请求已发出但缺少可用结果时，Agent 将合法的上游请求号写入 `provider_request_id`。`finish_reason` 只记录 HTTP 状态和允许的错误类别。错误体最多读取 16 KiB，不落原文、提示词或凭据。工作室显示“结果待核对”，重新查询只读原单。只有权威结算凭证才能触发扣款或释放。

原请求人查看待核对的图片详情时，Go 完成鉴权和账务读取，结束事务后再通过 `/internal/gateway/media/tasks/lookup` 传递原派单标识和 `operation=image.generate`。Agent 按用户、组织、空间、项目、模型发布、冻结单和最终尝试核对身份。仅返回允许的 `failure_code`。单独的 HTTP 429 只表示请求受限，只有明确的限速或额度类别才显示对应原因。无法核实时保留原状态。查询不联系供应商，不返回上游请求号，不授予重发权限。

派单前按运行授权、用户与项目、原执行授权的顺序加锁并核对有效期。读取阶段遇到数据库死锁、序列化冲突或锁冲突，原任务可重新校验，唯一派单权仍由原子认领控制。只有所有尝试明确未发送、没有回执、实扣为零且预占已全额释放，详情才显示“生成请求未发出，预占已释放”。

| 异常 / 风险场景 | 可观察表现与恢复边界 | 防重与资金安全保证 |
| --- | --- | --- |
| 发送前建连失败 / 配额占额失败 | 在 `attempt` 仍处于 `prepared` 且未向网络发出请求时释放槽位，允许在原始截止时间内切换独立合格备用渠道（最多补尝试 1 次） | 已尝试渠道从本 `dispatch` 排除；业务参数错误（400）、内容审核拒绝与用户取消直接终止不换路 |
| 授权应答丢失，网关没有尝试记录 | 网关按页核对超时且没有发送尝试、终态或待提交报告的文本派发。`verify_grant_release` 只查原结算回执。 | Go 核对原身份、项目、运行、冻结单及无尝试事实。只有原单已释放且编号匹配，网关才可在再次确认状态未变后关闭派发。该检查不触发解冻、计费或重发。 |
| 发送后超时、流中断或 Agent 容器崩溃 | 立即将当前 `attempt` 标为 `unknown`、返回明确中断态，**彻底阻断自动换路重发** | 重启后由恢复任务扫描超期 `prepared/dispatched/unknown` 记录：确证未出站才释放冻结，已获 `provider_request_id` 沿原单回查或转采购对账 |
| 上游响应成功但缺失终态 `usage` | 保留已有回执，已发布驱动按待核对处理。媒体结果可暂存，未结算前不可用 | Go 保留冻结，待同一上游任务的有效用量或未计费凭证。禁止用估算量代扣 |
| Go `SettleDispatch` 回调超时或暂不可用 | 网关本地 `gateway_attempts` 已持久化最终 `raw_usage` 与 `normalized_usage`，入队有限退避重试 | Go 侧按 `(dispatch_id, attempt_id)` 幂等结算，重复回调不产生二次扣费或二次释放 |
| Redis 不可用或被清空 | 无法执行必要并发/共享配额占额时返回可重试 `503`，不放任超额击穿供应商配额 | Go 持久化资金幂等，Agent 持久化尝试轨迹，Redis 丢失不导致双扣或丢单 |
| 凭据紧急撤销或通道被 Go 停用 | Go 在 `ResolveDispatchPlan` 即刻排除已撤销凭据；在途调用完成后不复用失效凭据 | Agent 不持久化明文 API Key，撤销后各副本零残留 |
| `schema.prisma` 与 `schema.sql` 漂移 | CI 隔离库核验或启动探活直接失败拦截发布 | 严禁运行 `prisma migrate` 掩盖差异，必须先改 `backend/db/schema.sql` 再同步 `schema.prisma` |

## 6. 技术验证

产品验收条件见[PRD34](../prd/01-Agent服务架构重构与技术选型.md)与[PRD20](../../../archive/legacy-ai-gateway/prd/20-模型与供应商接入扩展.md#ai-gateway)，执行与证据记录归[Plan43](../plan/01-Agent服务Pi架构重构执行计划.md#ai-runtime-gateway-rollout)与[Plan29](../../../archive/legacy-ai-gateway/plan/29-模型与供应商接入扩展实施计划.md#model-onboarding-acceptance)。

| SRS ID | 设计章节或决策 | 技术保证与验证通过条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| `FR-AGV2-01`、`DEC-AGW-01`/`02` | §4.1、§4.2 | Agent 独立构建与容器启动通过；Prisma 7（`@prisma/adapter-pg`）无 DDL 权限通过受限 `glowloom_agent` 角色运行全量集成测试；AST 边界单测验证零 Kysely、零裸 `fetch`、Temporal 沙箱零 NestJS/Prisma/I/O 导入 | [PRD34](../prd/01-Agent服务架构重构与技术选型.md) · [Plan43](../plan/01-Agent服务Pi架构重构执行计划.md) |
| `FR-AGV2-03`、`SRC-AGV2-06`、`FR-AI-71`～`76` | §2.1、§4.4、§4.5 | 通过隔离库 + 合成供应商验证 OpenAI Chat/Responses、Anthropic Messages、Google 与 OpenAI-Compatible 非流/真流式、思考链同轮保真与 `reasoningTokens` 拆解；验证 `maxRetries: 0`、私网 IP/DNS 重绑定/30x 跨目标重定向拦截全通过 | [PRD20](../../../archive/legacy-ai-gateway/prd/20-模型与供应商接入扩展.md#ai-gateway) · [Plan43](../plan/01-Agent服务Pi架构重构执行计划.md#ai-runtime-gateway-rollout) |
| `FR-POOL-04`～`09`、`FR-AI-77`～`81` | §4.3、§4.5、§5 | 注入双供应商/共享配额耗尽/发送前崩溃/发送后断流/缺 usage/重复结算回调与并发同幂等键异参请求：验证零未知补发、唯一冻结核销、`unknown` 留待对账、日志与 Langfuse 零明文 Key 泄漏 | [PRD26](../../../archive/legacy-ai-gateway/prd/26-模型号池接入与路由.md) · [Plan29](../../../archive/legacy-ai-gateway/plan/29-模型与供应商接入扩展实施计划.md#model-onboarding-acceptance) |

[返回设计导航](../../index.mdx)
