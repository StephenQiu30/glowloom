# Agent 服务代码规范

本文件适用于 `agent/` 及其测试，继承[仓库工程规范](../AGENTS.md)。现行架构与技术选型合同由[设计48](../workspace/content/design/48-Agent服务Pi架构与技术选型设计.md)唯一维护。当前运行依赖以包清单和锁文件为准。

## Google TypeScript

1. 手写代码遵循 [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)。使用 ESM、具名导出、`const` 优先及单引号。类型和类用 `PascalCase`，值和方法用 `lowerCamelCase`，接口省略 `I` 前缀，缩写按单词处理，例如 `HttpUrl`。Prettier 执行基础格式。
2. 纯类型用 `import type`，对外部值以 `unknown` 收窄并使用 Zod 校验。避免 `any`、不安全断言和非空断言。手写业务代码禁止 `@ts-ignore`、`@ts-nocheck`。`@ts-expect-error` 仅用于验证类型错误的测试并说明预期。
3. NodeNext 项目约定相对导入使用运行时 `.js` 扩展名，Node 内置模块用 `node:`。不使用 NestJS 装饰器或 `reflect-metadata`。
4. 保持模块、函数与文件职责清晰。`src/` 遵循扁平两层包组织（`src/<package>/<module>.ts`），跨包相对导入不超过一层 `../<package>/<module>.js`，文件名统一 `kebab-case`，禁止手写 `index.ts` barrel 与无职责 `common`/`utils`。

领域包、角色指令、外部流程和产品评测的归属、扩展配置与版本装配见[设计48 §7.8](../workspace/content/design/48-Agent服务Pi架构与技术选型设计.md#agent-resource-layout)。

## Pi 服务、协议与职责边界

下列约定适用于已确认的 Pi 架构。Vercel AI SDK 是 Agent 模型网关的执行依赖。Temporal 负责需持久等待和跨中断恢复的长流程。现有 Mastra 在切换前承担原任务的审批恢复，模块的新用途按设计48单项评估。

1. `server.ts` 负责进程入口、配置加载（Zod）、连接池与组件装配、gRPC Server（`:4402`）与极简 HTTP 健康探针（`:4401`，仅 `/healthz`、`/readyz`）启动以及优雅停机。不引入 NestJS、Fastify、Swagger/OpenAPI 或 Prisma。
2. 传输层将请求交给会话和流程执行器。执行器装配 Pi 角色、Skill 和受权工具，持久化与观测按职责注入。
3. **跨服务通信**：
   - Go → Agent：强类型 `AgentRuntime` gRPC（唯一真源 `backend/api/proto/glowloom/agent/runtime.proto`），`StreamRunEvents` 使用 gRPC Server Streaming。
   - Agent → Go 业务工具：从织光宿主的 MCP 客户端装配受权 Pi 工具，连接 Go 内部 MCP Server（`/internal/agent-mcp`）。
   - Agent → Go 鉴权/配额/摘要：通过强类型 `AgentBusiness` gRPC 或受控内部接口。
   - Agent → LLM：由宿主向 Pi 注入模型调用适配器，每次推理通过 Agent 网关的 Vercel AI SDK Provider。由 Pi 运行工具，网关向模型传递工具描述并返回调用意图。当前 SDK 连 Go 派发入口，模型派发的目标归属为 Agent 网关。按已验收的[协议范围](../workspace/content/design/48-Agent服务Pi架构与技术选型设计.md#agent-gateway-support)使用模型能力。
4. **数据库与持久化**：
   - 复用 PostgreSQL 独立 `agent` schema 与受限 `glowloom_agent` 角色；`backend/db/schema.sql` 是唯一表结构真源，严禁任何运行时 DDL 或自动迁移。
   - 宿主在 PostgreSQL 保存会话、工作流身份映射、用户可见进度和业务回执引用。目标长流程以 Temporal 历史为恢复依据，PG 投影只随事件更新。服务级控制表（`service_sessions`、`service_runs`、`service_run_events`、`service_public_messages`、`service_control_inbox`、`recovery_backoff`）统一使用 `Kysely` + `pg` 访问。
5. **混合编排、记忆与 Skill**：
   - 制作人与专家用 `pi-agent-core` 执行模型与工具循环。Temporal 工作流按受理时固定的流程定义安排 Activity 并等待已核准的审批信号。Activity 读取项目资料或提交外部操作，复用稳定业务标识核对原结果。
   - 运行存储记录会话与偏好。剧本、设定集、分镜、画布等权威数据不复制到 Agent 向量库，由 Go MCP 按需拉取。
   - 新领域在 `capabilities/<id>/domain.json` 登记，随包方法存放于 `skills/<name>/SKILL.md`。工具依赖声明输入合同与效果，实际调用受角色与 Go 当前授权约束；Agent 容器内严禁执行任何动态或第三方脚本。
6. **可观测性与双轨 Evals**：
   - Pino 脱敏日志与 W3C `traceparent` 透传归 `observability/`；Langfuse 管理线上追踪与可选发布指令。默认角色指令随宿主代码发布，受理时固定实际正文及摘要。
   - 运行回归归 `tests/`，用 Jest 验证资源快照、授权、工具轨迹、审批与恢复。产品对标资料由评测方在仓库外保管。受测服务只接收该题导出的资料，评审标注与答案由评测方保管。

## 质量门禁

按变更范围执行 `pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm test` 和 `pnpm build`。`pnpm test` 验证服务。两侧实作与真人盲评使用独立保管的资料。记录实际执行结果、未执行项与环境限制。
