# Agent 服务代码规范

本文件适用于独立运行的 `agent/` 服务及其测试，继承[仓库工程规范](../AGENTS.md)。现行架构、AI 运行时网关与 Prisma 7 数据层合同由[设计48](../workspace/content/design/48-Agent服务Pi架构与技术选型设计.md)与[设计54](../workspace/content/design/54-Agent服务AI运行时网关与Prisma数据层设计.md)唯一维护。当前运行依赖以包清单和锁文件为准。

## Google TypeScript 与 NestJS 工程规范

1. 手写代码遵循 [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)。使用 Strict ESM、具名导出、`const` 优先及单引号。类型和类用 `PascalCase`，值和方法用 `lowerCamelCase`，接口省略 `I` 前缀，缩写按单词处理，例如 `HttpUrl`。Prettier 执行基础格式。
2. 纯类型用 `import type`，对外部值以 `unknown` 收窄并统一使用 **Zod** 校验（`ZodValidationPipe`）。避免 `any`、不安全断言和非空断言。手写业务代码禁止 `@ts-ignore`、`@ts-nocheck`。`@ts-expect-error` 仅用于验证类型错误的测试并说明预期。
3. NodeNext 项目约定相对导入使用运行时 `.js` 扩展名，Node 内置模块用 `node:`。**NestJS 11** 用于服务模块化与依赖注入（仅限应用与基础设施模块，严禁引入 `class-validator`、`class-transformer`、Swagger/OpenAPI、Kysely 或 `@nestjs/axios`）。
4. 严格模块化组织与单向依赖：`src/main.ts` / `src/app.module.ts` 为根装配入口，`src/config/` 承载 Zod 配置模块，`src/common/` 仅放横切原语（Errors/Pipes/Guards/Interceptors，禁止无职责 `utils`），`src/infrastructure/` 封装跨服务通信与存储基础设施（`prisma`、`http`、`redis`、`go-business`、`milvus`、`observability`），`src/modules/` 按领域职责拆分（`gateway`、`transport`、`session`、`skill`、`mcp`、`reasoning`、`context`、`tool-calling`、`pi`、`delivery`、`orchestration`）。文件名统一 `kebab-case`（带 `.module.ts`/`.controller.ts`/`.service.ts`/`.repository.ts` 等职责后缀），禁止手写 `index.ts` barrel。
5. **Temporal Workflow 沙箱物理隔离铁律**：`src/modules/orchestration/temporal/workflows/**` 必须保持纯确定性 TypeScript，**严禁导入任何 `@nestjs/*`、`reflect-metadata`、`@prisma/client`、`generated/prisma`、`pg`、`undici`、`ioredis` 或业务 I/O 模块**，由 `temporal-workflow.bundler.ts` 输出确定性 bundle。
6. **禁止绕过封装直调网络**：除 `src/infrastructure/http/http-client.service.ts` 外，全仓 `src/` 严禁直接调用全局 `fetch()`。
7. **禁止按业务 Skill 名称硬编码**：`modules/delivery/`、`modules/session/`、`modules/pi/` 只按声明式 `metadata['glowloom.delivery']` 交付协议类型与标准接口路由，严禁写死具体业务 Skill 名称分支。

资源目录、Skill 生命周期与版本装配见[设计48 §7.8](../workspace/content/design/48-Agent服务Pi架构与技术选型设计.md#agent-resource-layout)。

## NestJS + Pi 服务、协议与职责边界

下列约定适用于已确认的 **NestJS 11 + Fastify 5 + `ts-proto` gRPC + Pi + Vercel AI SDK + 官方 MCP SDK + Temporal + Milvus(私有向量)** 全量目标架构。已彻底移除 Mastra 运行时与 `capabilities/` 双轨目录。

1. **进程与传输层（Hybrid Application）**：
   - `main.ts` 启动 NestJS Hybrid 应用：入站 HTTP 使用 **`@nestjs/platform-fastify`（Fastify v5，`:4401`，仅 `/healthz`、`/readyz` 与受控内部端点）**，入站 gRPC 使用 **`@nestjs/microservices`（`Transport.GRPC`，`:4402`）**；日志统一 `nestjs-pino`，并处理 `SIGTERM` / `SIGINT` 优雅停机与 Temporal Worker 排空。
   - **强类型双向 gRPC**：唯一协议真源为 `backend/api/proto/glowloom/agent/runtime.proto`，经 `ts-proto (nestJs=true)` 生成强类型 TS 契约至 `src/generated/proto/`（禁止手改）。Go → Agent 调用 `AgentRuntime` / `AiRuntimeGateway`（含 `StreamRunEvents` Server Streaming）；Agent → Go 授权、预算、审批提案/确认、回执、项目摘要与 Skill 读取统一收口至强类型 **`AgentBusiness` gRPC**，淘汰散落的内部 HTTP 业务接口。
   - **出站 HTTP**：统一经 `src/infrastructure/http/`（基于 Node 24 原生同源 `undici`）封装，强制 `redirect: 'error'`、独立凭据隔离、自动透传 W3C `traceparent`、级联 `AbortSignal`、Zod 响应校验与脱敏日志。
2. **MCP 服务与画布操控**：
   - 彻底移除 `@mastra/mcp`，直接基于官方 **`@modelcontextprotocol/sdk`**（`Client` + `StreamableHTTPClientTransport`）实现 `McpModule`。
   - Agent 通过标准 MCP 消费 Go 内部 MCP Server（`/internal/agent-mcp`）暴露的画布与项目工具，Go 守住权限、Yjs 协作与 `expected_revision` 乐观锁；外部 MCP 通过独立注册表按项目授权、SHA-256 绑定、命名空间隔离（`mcp__<server>__<tool>`）与本地只读二次核验。
3. **模型网关与思考链（Reasoning / CoT）**：
   - 制作人与专家用 `@earendil-works/pi-agent-core` 执行推理与工具循环，通过 `PiStreamAdapterService` 接入服务内 Vercel AI SDK Core（`ai` + `@ai-sdk/*`）。
   - `ReasoningModule` 统一跨供应商思考链策略（`effort` / `budgetTokens`），在同轮多步 Tool Calling 中原样保真 `thinking` 与 `providerMetadata`（如 `signature`），流式推送 `assistant.reasoning.delta` 供前端折叠展示，脱敏后持久化至 `service_public_messages(kind='reasoning')` 供刷新回看，但在下一轮拼装 LLM Context 时自动剥离旧轮思考正文；原始轨迹与 `reasoningTokens` 上报 Langfuse 与 Go 账本。
4. **数据库（Prisma 7）、Context 与知识库分工**：
   - 复用 PostgreSQL 独立 `agent` schema 与受限 `glowloom_agent` 角色；`backend/db/schema.sql` 是模块化表结构的唯一空库加载入口，严禁 `prisma migrate`、`prisma db push` 或任何运行时 DDL。统一采用 **Prisma 7（`@prisma/client` + `@prisma/adapter-pg` + `pg.Pool`）** 访问控制表、`context_*` 记忆表与 `gateway_dispatches` / `gateway_attempts` 网关表；`agent/prisma/schema.prisma` 严格镜像 `agent` schema，PG 专有锁与原子冲突原语在 Repository 内部以参数化 `$queryRaw` + Zod 校验封装，严禁在 Prisma 事务内持锁等待上游网络 I/O。
   - **知识库分层协作**：项目权威知识与 `project_evidence` Milvus 集合归 Go 控制面独占守门（保证 ACL 与撤权即时生效）；Agent 侧承接 Temporal 异步大剧本解析/切分流水线、Embedding/Rerank 网关与 `ContextModule` Agentic RAG 编排，并仅在 Agent 侧 `MilvusModule` 管理非项目权威的私有向量集合（如 Skill 语义路由、跨会话记忆）。
5. **零硬编码动态 Skill 生命周期**：
   - 彻底废除 `agent/capabilities/`。所有标准 Skill 遵循 `agentskills.io` 规范（`SKILL.md` + `metadata['glowloom.*']` + `references/` + `agents/openai.yaml`）。
   - 采用 **Git 真源（`.agents/skills/`）→ 离线幂等同步入库（Go PostgreSQL `agent_business.skill_version` 为生产唯一运行时目录）→ Dev 本地热覆盖（`GLOWLOOM_SKILL_LOCAL_OVERRIDE=true`）** 策略，运行时执行三阶段渐进加载（目录索引 → 按需激活 → 按需读附件）；Agent 容器内严禁执行任何 Skill 自带脚本。
6. **可观测性与双轨 Evals**：
   - `AsyncLocalStorage` 贯穿 gRPC / Temporal / Pi / AI SDK / MCP 透传 W3C `traceparent`，衔接 `nestjs-pino`、OpenTelemetry 与自托管 Langfuse。
   - 架构依赖边界由 `tests/architecture/module-boundaries.test.ts` 静态门禁守护，运行回归与轨迹评测归 `tests/`（Jest）。

## 质量门禁

按变更范围执行 `pnpm prisma:generate`（如改动 `schema.prisma`）、`pnpm proto:generate`（如改动 proto）、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm test` 和 `pnpm build`。记录实际执行结果、未执行项与环境限制。
