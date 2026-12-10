# Agent 服务 AI 运行时网关与 Prisma 数据层设计

> 关联需求：[需求33 · Agent服务架构重构与技术选型](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-06) · [需求04 · AI平台接入与预设管理](../requirement/04-AI平台接入与预设管理需求.md#src-ai-53) · [需求26 · 模型号池与多供应商路由](../requirement/26-模型号池与多供应商路由需求.md) · 关联设计：[Agent服务Pi架构](48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review) · [AI平台接入与统一模型网关](07-AI平台接入市场调研与架构设计.md#ai-gateway) · [模型号池与采购计量](40-模型号池与路由设计.md) · [推理链/Tool Calling/MCP与RAG协同](53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · 关联规范：[项目工程规范](../../PROJECT.md) · 评审状态：已确认（2026-12-03 定型独立 Agent 服务、Prisma 7 ORM 与 Vercel AI SDK 网关合同）

## 1. 设计目标、约束与对应规格

### 1.1 目标与独立服务定位

将 **`agent` 建设为完全独立运行、独立部署、独立扩缩容的 Node.js 24 TypeScript 服务（镜像 `glowloom/agent`）**，在统一 NestJS 11 工程骨架内以 **Prisma 7（`@prisma/client` + `@prisma/adapter-pg`）** 作为唯一 ORM 数据访问层，并基于 **Vercel AI SDK Core（`ai` + `@ai-sdk/*`）** 补全织光**AI 运行时网关（`GatewayModule`）**：

1. **独立服务边界（零耦合部署与运行）**：
   - `agent/` 拥有独立的 `package.json`、冻结锁文件、`Dockerfile`（只读根文件系统）、环境变量命名空间与 CI/CD 门禁，仅通过强类型双向 gRPC（`:4402`）和受控内部 MCP 与 Go 单体交互，通过 Fastify 5（`:4401`）暴露探针（`/healthz`、`/readyz`），不向浏览器直接暴露端口。
   - **数据库物理与权限隔离**：仅持受限 `glowloom_agent` PostgreSQL 角色读写 `agent` schema，严禁跨 schema 直读/直写 Go 的 `identity`、`catalog`、`billing`、`creation`、`media` 业务表；Redis 独立前缀 `glowloom:agent:gateway:*`。
2. **单一 ORM 收口（Prisma 7 替代 Kysely）**：
   - 全面采用 **Prisma 7 + `@prisma/adapter-pg` + `pg.Pool`** 替代原 Kysely，消除双套数据访问层，提升开发一致性与类型体验；同时严格遵守仓库**唯一 DDL 真源约束**（表结构只在 `backend/db/schema.sql` 维护，严禁 `prisma migrate`、`prisma db push` 与运行时 DDL）。
3. **基于 Vercel AI SDK 的统一 AI 运行时网关**：
   - 统一承接 Pi 主 Agent/领域专家的模型推理、Go 公开 `/api/ai/*`（Chat Completions / Responses / Messages）与普通文本/向量/媒体生成请求。
   - 完整闭环「幂等占位 → Go 鉴权与积分冻结 → 号池主备选路与共享配额占额 → 受控出站单次派发（`maxRetries: 0`）→ 真流式文本与思考链推送 → 可信用量归一化 → 幂等通知 Go 唯一钱包结算」。

### 1.2 对应规格与工程硬约束

- **承接规格**：[需求33](../requirement/33-Agent服务架构重构与技术选型需求.md) `FR-AGV2-01`～`06`、`SRC-AGV2-06`/`07`；[需求04](../requirement/04-AI平台接入与预设管理需求.md) `FR-AI-71`～`81`、`SRC-AI-53`；[需求26](../requirement/26-模型号池与多供应商路由需求.md) `FR-POOL-04`～`09`。
- **Go × Agent 权威分工**（沿用[设计48 §4.4](48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review)）：
  - **Go 持有**：模型目录、供应商连接、加密 API Key、模型发布与计价合同版本、项目权限校验、唯一积分钱包（余额/冻结/核销/释放流水）。
  - **Agent 网关持有**：运行态幂等派发记录（`agent.gateway_dispatches`）、逐次上游尝试轨迹（`agent.gateway_attempts`）、Redis 共享配额与渠道冷却、Vercel AI SDK 多 Provider 协议执行、Prompt Cache/思考链中间件、可信用量归一化与异步媒体 Temporal 等待。
  - **项目 RAG Embedding**：迁移后由 Agent `GatewayOrchestratorService.generateEmbedding` 执行多供应商模型调用；项目索引与查询必须走专用 `AgentBusiness.ResolveProjectEvidenceEmbeddingPlan` / `SettleProjectEvidenceEmbedding` 合同。Go 在该合同内按当前 `evidence_semantic_policy` 校验 generation、BudgetID、LimitCredits、用途（document/query）、release/profile，并负责项目预算冻结、唯一结算与 unknown reconciliation。通用 `ResolveDispatchPlan` 的 scope 钱包冻结不等价，不得用于项目 RAG。Agent 先经 Go 查询当前向量上下文；`agent_index_ready` 是独立逐项目读切换门禁，未回填/通过 canary 时继续走 Go 旧读路径。Embedding profile、维度与 release 必须固定绑定索引代次；当前 `ark_embedding` adapter 已在 Agent Gateway 实现，专用计划由 Go 返回维度、maxInput 与指令。切换验收仍须逐一核对所有已发布 Embedding route 的协议、用量和 unknown reconciliation parity；任何未等价 route 都阻止 canary。
- **代码与目录规范硬约束**：
  - 严格遵循 **Google TypeScript Style Guide**（Strict ESM、NodeNext `.js` 相对扩展名、具名导出、`import type`、单引号、`PascalCase`/`lowerCamelCase`/`kebab-case`、接口无 `I` 前缀、禁 `any`、禁手写 `index.ts` barrel、禁无职责 `utils`）。
  - 严格遵循 **NestJS 11 官方模块化分层规范**（`@Module()` 边界清晰、薄 Controller、Service 编排用例、Repository 封装 Prisma、显式 Injection Token、使用 `ZodValidationPipe`，禁用 `class-validator`/`class-transformer`/Swagger/`@nestjs/axios`）。
  - **Temporal Workflow 沙箱纯洁性**：`workflows/` 严禁导入 `@nestjs/*`、`reflect-metadata`、`@prisma/client`、`generated/prisma`、`pg`、`ioredis`、`undici` 或任何网络/文件 I/O，由 AST 边界单测强制拦截。
  - **出站网络统一收口**：全仓除 `OutboundHttpService`（基于 `undici`）外严禁裸调全局 `fetch()`。

## 2. 关键场景与流程

### 2.1 AI 运行时网关统一派发与结算时序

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
    Orch->>Go: 2. ResolveDispatchPlan (鉴权 + 取已发布候选渠道/计价快照/受控凭据 + 原子冻结积分)
    Go-->>Orch: freeze_id + 合格候选渠道列表 + 模型参数/计价约束
    Orch->>Redis: 3. RouteSelector 按主备层级选渠道并原子占并发/配额槽位
    Orch->>DB: 4. 事务落库 agent.gateway_attempts (status='prepared') —— 事务立即提交，绝不持锁等网络
    Orch->>SDK: 5. ProviderFactory (maxRetries: 0 + 受控 undici) + Middleware (PromptCache/CoT)
    SDK->>Up: 6. HTTPS 公开目标出站 (防 SSRF / DNS 重绑定 / 禁 30x 跨目标重定向)
    Up-->>SDK: 流式 text-delta / reasoning-delta / tool-call / 终态 usage + provider_request_id
    SDK-->>Orch: 实时推送流帧；终态经 UsageNormalizer 拆解 input/cached/output/reasoningTokens
    Orch->>Redis: 7. 释放并发槽位并记入周期配额桶（失败按范围触发单 Key/配额组/线路冷却）
    Orch->>DB: 8. 更新 gateway_attempts (succeeded/failed/unknown + raw_usage) 与 gateway_dispatches
    Orch->>Go: 9. SettleDispatch (按 attempt_id 幂等回传归一化 Usage 与终态，驱动 Go 唯一钱包核销/释放)
    Go-->>Orch: 结算回执
```

### 2.2 核心场景覆盖

| 场景 | 触发方式 | 关键流程与保障 |
| --- | --- | --- |
| 公开 `/api/ai/*` | Go 受理外接 SDK 请求后经 `AiRuntimeGateway` gRPC 调 Agent | Go 校验调用身份，Agent 执行流式推理与用量归集 |
| 普通生图、生视频 | Go 保留浏览器的报价与确认协议，经 `AgentRuntime.AdmitDirectCreation` 将结构化单项或批量命令交给 Agent | Agent 经 `AgentBusiness.ExecuteDirectCreation` 调用 Go 的原报价与确认逻辑。普通模式无需创建 Run 或调用语言模型 |
| Agent 模式生图、生视频 | Agent 在 Run 内通过授权工具完成报价与提案，获得创作者批准后提交原报价 | Go 复用普通模式的报价、积分冻结、入队、供应商回执、归档和结算能力。任务关联 `run_id`，普通模式无法确认 Agent 所属报价 |
| Pi 主 Agent / 领域专家多步工具循环 | `PiStreamAdapterService` 直接调用进程内 `GatewayOrchestratorService` | 同轮多步 Tool Calling 保真 `thinking` 与 `providerMetadata(signature)`，实时推 `assistant.reasoning.delta` 与 `assistant.text.delta`，父子调用共用 Run 预算 |
| 主路建连前失败安全换路 | 首选渠道发送前建连拒绝或超时未发出 | 确认 `status='prepared'` 且未向网络发出字节时，释放原槽位并在同一截止时间内选独立备用渠道记第 2 条 `attempt`（最多补尝试 1 次） |
| 发送后断流或进程崩溃 | 网络已发出字节后超时、响应丢失或容器重启 | 立即将 `attempt` 标记 `unknown` 并阻断自动补发；恢复任务按 `provider_request_id` / 原尝试向 Go 查单或等待采购对账 |
| 异步媒体任务（如 Seedance 2.0） | 创作者批准报价清单后由 Temporal Activity 调 `DispatchMediaTask` | 按稳定操作 ID 派发并落库上游任务 ID；Go 收到供应商回调先落业务回执再发 Temporal Signal 唤醒，缺回调由持久计时器受限回查 |

## 3. 备选方案与取舍

| 决策 ID | 选定方案 | 备选方案与取舍理由 | 复评条件 |
| --- | --- | --- | --- |
| `DEC-AGW-01` ORM 选型 | **Prisma 7（`@prisma/client` + `@prisma/adapter-pg` + `pg.Pool`）** 作为 Agent 服务唯一 ORM，彻底移除 Kysely | 放弃继续维护 Kysely 或 Prisma+Kysely 双轨：Prisma 生态成熟、团队协作成本低；Prisma 7 采用纯 TS Driver Adapter（无重型 Rust 引擎），配合「`backend/db/schema.sql` 唯一 DDL 真源 + 禁用 `prisma migrate` + 高并发锁原语走强类型 `$queryRaw`」兼顾开发效率与资金安全 | 若出现 Prisma 生成类型与 `schema.sql` 漂移，以 CI schema 核对门禁拦截，不恢复第二套 ORM |
| `DEC-AGW-02` 独立服务形态 | `agent/` 保持独立进程、独立镜像、独立 Prisma Client 与受限 `agent` schema，通过强类型 gRPC 对接 Go | 放弃把 Agent 并入 Go 或让 Agent 直连 Go 业务表：隔离 Node 24/AI SDK/Temporal 生态依赖与故障半径，保护 Go 钱包与业务表唯一写入权威 | 保持独立服务直至部署架构发生根本变化 |
| `DEC-AGW-03` 模型协议层 | **Vercel AI SDK Core（`ai` + `@ai-sdk/*`）+ 强制 `maxRetries: 0` + 注入受控 `undici` `fetch`** | 放弃手写各厂商 HTTP 解析或引入 LiteLLM Python 代理：Vercel AI SDK 原生支持多厂商流式、Tool Calling、Prompt Cache 与 Reasoning 扩展，统一 `undici` 传输层可完整落实 SSRF/重绑定/禁重定向安全边界 | 仅当某供应商协议缺乏官方 AI SDK 兼容实现时在 `provider-factory` 增加受限协议适配 |
| `DEC-AGW-04` 幂等与配额分层 | **Prisma（PG `agent` schema）存不可变派发与尝试事实，Redis 存易失共享配额与冷却状态** | 放弃纯内存限流（多副本失效）或把资金幂等放进 Redis（淘汰即双扣）：PG 保证单次受理与尝试事实持久可靠，Redis 提供低延迟跨副本并发与滚动窗口配额 | Redis 故障时网关返回可重试 `503` 或按安全策略降级，严禁放宽资金幂等 |

## 4. 详细设计

### 4.1 独立 Agent 服务的 Google TS + NestJS 11 标准目录组织

遵循 Google TypeScript Style Guide 与 NestJS 11 模块化规范，禁止无职责 `utils/` 与手写 `index.ts` barrel；所有业务文件使用 `kebab-case` 与明确职责后缀（`.module.ts`、`.controller.ts`、`.service.ts`、`.repository.ts`、`.types.ts`、`.guard.ts`、`.pipe.ts`）：

```text
agent/
├── package.json                         # 独立包清单（prisma, @prisma/client, @prisma/adapter-pg, ai, @ai-sdk/*, @nestjs/*, fastify, undici, zod）
├── prisma.config.ts                     # Prisma 7 配置（指向 prisma/schema.prisma；严禁启用自动迁移）
├── prisma/
│   └── schema.prisma                    # 严格镜像 backend/db/schema.sql 的 agent schema（provider = "prisma-client", output = "../src/generated/prisma"）
├── Dockerfile                           # 多阶段构建：pnpm prisma:generate -> pnpm build -> 精简只读运行镜像
├── resources/skills/                      # 内置标准 Skill 开发真源（生产同步至 Go PG，Dev 支持热覆盖）
├── prompts/                             # 角色本地兜底 Prompt（Langfuse 不可达时使用）
├── src/
│   ├── main.ts                          # NestJS Hybrid 启动（Fastify 5 :4401 探针 + gRPC :4402 + 优雅停机）
│   ├── app.module.ts                    # 根模块装配
│   ├── config/
│   │   ├── env.schema.ts                # Zod 环境变量强校验
│   │   └── config.module.ts             # 全局只读配置提供者
│   ├── generated/
│   │   ├── proto/                       # ts-proto (nestJs=true) 自动生成（禁手改）
│   │   └── prisma/                      # Prisma 7 ESM Client 自动生成（禁手改）
│   ├── common/                          # 横切原语（禁止业务逻辑与无职责 utils）
│   │   ├── tokens.ts                    # 显式 DI Injection Tokens
│   │   ├── errors/rpc-exception.filter.ts
│   │   ├── guards/service-auth.guard.ts
│   │   ├── interceptors/trace-context.interceptor.ts
│   │   └── pipes/zod-validation.pipe.ts
│   ├── infrastructure/                  # 跨服务通信与存储基础设施（仅单向被 modules/ 消费）
│   │   ├── prisma/
│   │   │   ├── prisma.module.ts         # @Global() 注册 PrismaService
│   │   │   └── prisma.service.ts        # pg.Pool + PrismaPg Adapter + PrismaClient 生命周期
│   │   ├── http/
│   │   │   ├── http-client.module.ts
│   │   │   ├── http-client.service.ts   # 全仓唯一出站 undici 封装（SSRF/DNS 固定/禁 30x 重定向/traceparent）
│   │   │   └── http.errors.ts
│   │   ├── redis/
│   │   │   ├── redis.module.ts
│   │   │   └── redis.service.ts         # ioredis 连接管理与共享配额 Lua 原子脚本
│   │   ├── go-business/
│   │   │   ├── go-business.module.ts
│   │   │   └── business-grpc.service.ts # 强类型 AgentBusiness gRPC 客户端
│   │   ├── milvus/                      # Agent 私有 agent_* 与项目 RAG adapter 分离；项目向量仅存稳定 ID / 过滤字段
│   │   └── observability/               # nestjs-pino / OTel / Langfuse / AsyncLocalStorage
│   └── modules/                         # 领域业务模块（严格单向依赖，由 AST 单测守护）
│       ├── gateway/                     # ★ Vercel AI SDK AI 运行时网关模块
│       │   ├── gateway.module.ts
│       │   ├── gateway.types.ts         # 派发计划、尝试状态、归一化 Usage 类型合同
│       │   ├── provider-factory.service.ts     # 多厂商 @ai-sdk/* 装配 + maxRetries:0 + 受控 undici
│       │   ├── route-selector.service.ts       # 主备选路 + Redis 共享配额占额与分级冷却
│       │   ├── gateway-middleware.ts           # wrapLanguageModel（PromptCache 锚点 + CoT 参数 + 预算前检）
│       │   ├── usage-normalizer.service.ts     # 跨厂商 Usage / reasoningTokens / providerRequestId 归一化
│       │   ├── gateway-dispatch.repository.ts  # Prisma 仓储（gateway_dispatches / gateway_attempts）
│       │   ├── gateway-orchestrator.service.ts # 统一文本/流式/向量派发、恢复与 Go 结算状态机
│       │   └── media-dispatcher.service.ts     # 异步媒体任务协议适配与原单回查
│       ├── transport/
│       │   ├── transport.module.ts
│       │   ├── grpc/agent-runtime.controller.ts
│       │   ├── grpc/ai-gateway.controller.ts   # 薄 gRPC 控制器，委托 GatewayOrchestratorService
│       │   └── http/health.controller.ts
│       ├── reasoning/                   # 跨厂商思考链策略与脱敏
│       ├── context/                     # 8 层上下文装配、预算、压缩摘要与 Prisma MemoryRepository
│       ├── skill/                       # 零硬编码动态 Skill 三层提供者
│       ├── mcp/                         # 官方 @modelcontextprotocol/sdk 会话与命名空间管理
│       ├── tool-calling/                # 四重授权交集、幂等、裁剪与 HITL 门禁
│       ├── pi/                          # Pi Producer / 专家委派与真流式 PiStreamAdapterService
│       ├── delivery/                    # 按 glowloom.delivery 分发的零硬编码交付策略注册表
│       ├── session/                     # 会话、Run 受理、审批、事件流与 Prisma SessionRepository
│       └── orchestration/temporal/      # workflows/ 物理沙箱隔离 + activities/ NestJS DI 注入
└── tests/
    ├── architecture/module-boundaries.test.ts  # AST 静态门禁（单向依赖 + Temporal 纯洁性 + 禁裸 fetch + 禁 Prisma 进沙箱）
    ├── gateway/                                # Provider 工厂、选路冷却、SSRF、断流/未知恢复、Usage 归一化单测与集成测
    └── ...                                     # 会话、审批、Skill 与隔离 PG 集成测试
```

### 4.2 Prisma 7 数据层规范与防漂移约束

1. **Prisma 7 配置与运行模式**：
   - `agent/prisma/schema.prisma` 顶部声明：
     - `generator client { provider = "prisma-client", output = "../src/generated/prisma", moduleFormat = "esm" }`
     - `datasource db { provider = "postgresql", schemas = ["agent"] }`
   - 每个 Model 显式使用 `@@schema("agent")` 与 `@@map("<table_name>")`，字段使用 `@map("<column_name>")`，保证 TypeScript 端遵循 Google TS `lowerCamelCase` 命名，PostgreSQL 端保持 `snake_case` 与 `backend/db/schema.sql` 逐列一致。
   - **唯一 DDL 真源纪律**：严禁提交 `agent/prisma/migrations/`，严禁在 CI、Dockerfile 或服务启动时执行 `prisma migrate` / `prisma db push`；新增或修改表结构必须先修改 `backend/db/schema.sql` 并同步更新 `agent/prisma/schema.prisma`，再运行 `pnpm prisma:generate`。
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
| `agent.gateway_dispatches` | `id uuid PK`、`request_id uuid`、`scope_id uuid`、`org_id uuid`、`actor_id uuid`、`project_id uuid?`、`run_id uuid?`、`idempotency_key text`、`input_hash text`（SHA-256）、`model_key text`、`protocol text`、`model_release_id uuid?`、`freeze_id uuid?`、`status text`（`admitted / dispatching / succeeded / failed / unknown / cancelled`）、`settlement_status text`（`pending / settled / reconciliation_required`）、`final_attempt_id uuid?`、`error_code text?`、`created_at`、`updated_at`、`completed_at`；`UNIQUE (scope_id, idempotency_key)` | 一次逻辑模型/生成调用的唯一幂等锚点。同 `(scope_id, idempotency_key)` 同 `input_hash` 重放返回原派发与回执；异 `input_hash` 拒绝 `409 idempotency_conflict` |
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

### 4.5 选路、共享配额与双向 gRPC 协议扩展

1. **`RouteSelectorService`（遵循[设计40](40-模型号池与路由设计.md#pool-select)）**：
   - 消费 Go 下发的已过滤合格候选渠道列表（Go 已完成规格/模式/地区/数据策略/固定端点硬过滤）；
   - 按「主备优先级分组 → 同级均分 → 渠道内轮询合法 Key」筛选，经 Redis Lua 脚本原子检查冷却键并占用并发槽位与周期配额桶（如方舟每分钟出图张数桶）；
   - 故障分级隔离：鉴权错误（401/403）冷却单 Key；余额耗尽冷却整个共享配额组；5xx/连接错误隔离该端点并按供应商 `Retry-After` 指数冷却。
2. **`backend/api/proto/glowloom/agent/runtime.proto` 扩展合同**：
   - **`service AiRuntimeGateway`（Go → Agent）**：
     - `GenerateText(GatewayTextRequest) returns (GatewayTextResponse)`
     - `StreamText(GatewayTextRequest) returns (stream GatewayStreamFrame)`（帧类型：`text_delta`、`reasoning_delta`、`tool_call_delta`、`tool_call`、`finish`、`error`）
     - `GenerateEmbedding(GatewayEmbeddingRequest) returns (GatewayEmbeddingResponse)`
     - `DispatchMediaTask(GatewayMediaDispatchRequest) returns (GatewayMediaDispatchResponse)`
     - `QueryMediaTask(GatewayMediaQueryRequest) returns (GatewayMediaQueryResponse)`
     - `EstimateVideoTokens(EstimateVideoTokensRequest) returns (EstimateVideoTokensResponse)`（保留现行接口）
   - **`service AgentBusiness`（Agent → Go）**：
     - `ResolveDispatchPlan(ResolveDispatchPlanRequest) returns (ResolveDispatchPlanResponse)`（Go 原子完成权限核验、模型/发布/计价快照查询、积分冻结与受控凭据签发）
     - `SettleDispatch(SettleDispatchRequest) returns (SettleDispatchResponse)`（Agent 按 `(dispatch_id, attempt_id)` 幂等上报 `provider_request_id`、归一化 Usage 与交付/费用状态，驱动 Go 唯一积分钱包核销与释放）
3. **Pi 真流式接入（升级 `PiStreamAdapterService`）**：
   - 替换原缓冲 `doGenerate` 调用：对已通过流式与取消验收的线路使用 Vercel AI SDK `streamText`，实时把 `text-delta`、`reasoning-delta`、`tool-call` 映射为 Pi 事件并经 `StreamRunEvents` 推给前端；同轮多步 Tool Calling 原样回传 `thinking + providerMetadata(signature)`，跨轮上下文装配自动剥离旧轮思考正文。

## 5. 异常、风险与恢复

| 异常 / 风险场景 | 可观察表现与恢复边界 | 防重与资金安全保证 |
| --- | --- | --- |
| 发送前建连失败 / 配额占额失败 | 在 `attempt` 仍处于 `prepared` 且未向网络发出请求时释放槽位，允许在原始截止时间内切换独立合格备用渠道（最多补尝试 1 次） | 已尝试渠道从本 `dispatch` 排除；业务参数错误（400）、内容审核拒绝与用户取消直接终止不换路 |
| 发送后超时、流中断或 Agent 容器崩溃 | 立即将当前 `attempt` 标为 `unknown`、返回明确中断态，**彻底阻断自动换路重发** | 重启后由恢复任务扫描超期 `prepared/dispatched/unknown` 记录：确证未出站才释放冻结，已获 `provider_request_id` 沿原单回查或转采购对账 |
| 上游响应成功但缺失终态 `usage` | 交付结果仍可正常返回调用方，同时 `settlement_status` 置 `reconciliation_required` | 通知 Go 保留冻结等待采购账单或人工对账收敛，**严禁按 0 结清或静默退款** |
| Go `SettleDispatch` 回调超时或暂不可用 | 网关本地 `gateway_attempts` 已持久化最终 `raw_usage` 与 `normalized_usage`，入队有限退避重试 | Go 侧按 `(dispatch_id, attempt_id)` 幂等结算，重复回调不产生二次扣费或二次释放 |
| Redis 不可用或被清空 | 无法执行必要并发/共享配额占额时返回可重试 `503`，不放任超额击穿供应商配额 | 资金幂等与尝试轨迹在 PostgreSQL `agent` schema 持久保存，Redis 丢失不导致双扣或丢单 |
| 凭据紧急撤销或通道被 Go 停用 | Go 在 `ResolveDispatchPlan` 即刻排除已撤销凭据；在途调用完成后不复用失效凭据 | Agent 不持久化明文 API Key，撤销后各副本零残留 |
| `schema.prisma` 与 `schema.sql` 漂移 | CI 隔离库核验或启动探活直接失败拦截发布 | 严禁运行 `prisma migrate` 掩盖差异，必须先改 `backend/db/schema.sql` 再同步 `schema.prisma` |

## 6. 技术验证

产品验收条件见[PRD34](../prd/34-Agent服务架构重构与技术选型.md)与[PRD20](../prd/20-模型与供应商接入扩展.md#ai-gateway)，执行与证据记录归[Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#ai-runtime-gateway-rollout)与[Plan29](../plan/29-模型与供应商接入扩展实施计划.md#model-onboarding-acceptance)。

| SRS ID | 设计章节或决策 | 技术保证与验证通过条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| `FR-AGV2-01`、`DEC-AGW-01`/`02` | §4.1、§4.2 | Agent 独立构建与容器启动通过；Prisma 7（`@prisma/adapter-pg`）无 DDL 权限通过受限 `glowloom_agent` 角色运行全量集成测试；AST 边界单测验证零 Kysely、零裸 `fetch`、Temporal 沙箱零 NestJS/Prisma/I/O 导入 | [PRD34](../prd/34-Agent服务架构重构与技术选型.md) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md) |
| `FR-AGV2-03`、`SRC-AGV2-06`、`FR-AI-71`～`76` | §2.1、§4.4、§4.5 | 通过隔离库 + 合成供应商验证 OpenAI Chat/Responses、Anthropic Messages、Google 与 OpenAI-Compatible 非流/真流式、思考链同轮保真与 `reasoningTokens` 拆解；验证 `maxRetries: 0`、私网 IP/DNS 重绑定/30x 跨目标重定向拦截全通过 | [PRD20](../prd/20-模型与供应商接入扩展.md#ai-gateway) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#ai-runtime-gateway-rollout) |
| `FR-POOL-04`～`09`、`FR-AI-77`～`81` | §4.3、§4.5、§5 | 注入双供应商/共享配额耗尽/发送前崩溃/发送后断流/缺 usage/重复结算回调与并发同幂等键异参请求：验证零未知补发、唯一冻结核销、`unknown` 留待对账、日志与 Langfuse 零明文 Key 泄漏 | [PRD26](../prd/26-模型号池接入与路由.md) · [Plan29](../plan/29-模型与供应商接入扩展实施计划.md#model-onboarding-acceptance) |

[返回设计导航](00-设计导航.md)
