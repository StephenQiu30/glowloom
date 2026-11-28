# Agent 服务 Mastra 架构重构执行计划

唯一来源 PRD：[PRD34：Agent服务架构重构与技术选型](../prd/34-Agent服务架构重构与技术选型.md)。技术合同沿 [设计48](../design/48-Agent服务Mastra架构与技术选型设计.md) 展开；实施进度、阻塞与下一步只在 [BACKLOG](../../../BACKLOG.md) 维护。本计划在技术底座层替代原 NestJS/Pi Durable 工程实施项，承接全量原地重构落地。

## 1. 前置条件与实施原则

1. **知识库先行（本轮已完成）**：先完成需求33 → 设计48 → PRD34 → Plan43 与研究71 的规范化沉淀与站点检查，再启动源码、SQL 与 Proto 改造。
2. **一步到位全量原地重构**：按已确认策略，同步更新工程规范（`workspace/PROJECT.md`、`agent/AGENTS.md`）、`backend/db/schema.sql` 与 `runtime.proto`，同步改造 Go 统一渠道网关与内部 MCP Server，清空并基于 Mastra 原地重建 `agent/`，**不保留新旧双轨或兼容分支**。
3. **数据库红线不变**：所有 Mastra 框架表与 Kysely 服务控制表均静态声明于 `backend/db/schema.sql`，显式关闭 `@mastra/pg` 运行时 DDL；严禁新增 `migrations/` 或运行时建表。
4. **未决前置确认**：开工前确认自托管 Langfuse 的 Compose 接入方式及本地/测试环境 `agent` schema 的重置窗口。

## 2. 重构任务与退出条件

| ID        | 阶段 | 对应接受   | 文件责任与核心动作                                                                                                                          | 退出条件                                                                            |
| --------- | ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| T-AGV2-01 | P0   | AC-AGV2-01 | 沉淀需求33、设计48、PRD34、Plan43、研究71，同步 `index.mdx` 与各目录导航                                                                    | Workspace `format:check`、`types:check`、`lint` 全通过，无断链；不改动业务源码      |
| T-AGV2-02 | P1   | AC-AGV2-02、AC-AGV2-05 | 同步更新 `workspace/PROJECT.md`、`agent/AGENTS.md`、`backend/db/schema.sql`（移除旧 `runtime_*` 表，静态声明 Mastra 表与 Kysely 控制表）及 `backend/api/proto/glowloom/agent/runtime.proto`（强类型 `AgentRuntime` / `AgentBusiness`） | `buf lint`/`buf generate` 零漂移，`backend/tests/db/schema_source_test.go` 通过     |
| T-AGV2-03 | P2   | AC-AGV2-03 | 改造 Go `backend/`：升级 `execution/gateway` 原生协议透传端点与账本闭环；实现 Go 内部 MCP Server 暴露核心业务工具；对接强类型 `AgentRuntime` 客户端与 `AgentBusiness` 服务端 | Go 单元测试与 `go test -race` 全绿；透传网关与 MCP 鉴权隔离测试通过                 |
| T-AGV2-04 | P3   | AC-AGV2-02、AC-AGV2-05 | 原地清空重建 `agent/`：初始化 Mastra + Vercel AI SDK + Kysely + Zod + `@grpc/grpc-js` + `@mastra/mcp` + `@mastra/pg`（`disableInit`），实现 `transport/`、`database/`、`business/` 与 `sessions/`（租约锁、事件日志、可插拔 EventBus、恢复泵） | `agent/` 无 NestJS/Fastify/Prisma/Pi Durable 残留；受限 DB 角色冷启动与读写测试通过 |
| T-AGV2-05 | P4   | AC-AGV2-06、AC-AGV2-07 | 实现 `mastra/`（Producer 主 Agent、专家子 Agent、HITL Workflow `suspend/resume`、分离式 Memory）、声明式 `skills/`、Langfuse OTel/Prompt 集成（带本地兜底）及 `evals/`（Mastra Scorers + Vitest） | 审批跨重启恢复、`Last-Event-ID` 断线重放、轨迹评测与 Langfuse 兜底测试全绿        |
| T-AGV2-06 | P5   | AC-AGV2-01～07 | 同步 `docker-compose.yml` / `docker-compose.dev.yml` 与 CI 工作流；执行 Go、Agent、Frontend、Canvas 全仓门禁与端到端联调验收                 | 全仓 lint/typecheck/build/race/evals 通过，Compose 健康启动，公开 `/api`/SSE 零破坏 |
| T-AGV2-07 | P6   | AC-AGV2-08     | **Harness 阶段一（零手写出网 + 协议/缓存/超时/持久预算）**：升级 `business/gateway-provider.ts` 为官方 `@ai-sdk/{openai,anthropic,google,openai-compatible}` 多协议路由并移除手写 `fetch`；迁移 `skills/run-skills.ts` 私有 Skill 拉取至 `AgentBusiness` gRPC/`@mastra/mcp`；新增 `wrapLanguageModel` 中间件实现 Prompt Cache 稳定锚点前移与 PG `service_runs` 派发前原子预算预扣；配置 SDK 原生 `timeout.{totalMs,stepMs,chunkMs}`；同步 `backend/db/schema.sql` 预算列 | `agent/src/` 零出网手写 `fetch/http`；多协议、Cache 锚点、超时与崩溃不重置预算测试全绿 |
| T-AGV2-08 | P7   | AC-AGV2-09     | **Harness 阶段二（画布分层投影 + 写链 Rebase + 混合异步等待）**：Go/Canvas 补齐基础分页、JSON Pointer 子字段读取、确定性 `operationId` 幂等与标准 MCP Tool `task.wait`（≤25s 长轮询分片）及 Workflow 终态回调；Agent 侧新增 `business/canvas-bridge.ts` 实现 `<40KB` 有界裁剪、`complete: false` 标记、同轮局部写链 Rebase、`canvas_context_changed` 熔断、`<canvas_changes>` 增量摘要与中短任务确定性等待 + 超时 Yield | 大画布分页/下钻、并发 Rebase/熔断、`operationId` 防重扣费与混合等待集成测试全绿 |
| T-AGV2-09 | P8   | AC-AGV2-09     | **Harness 阶段三（Mock MCP 离线结果态评测门禁）**：在 `agent/evals/` 搭建内存版 Mock MCP 业务模拟器（`sim-business`）与 AI SDK 原生 Mock 模型，落地终态画布/绑定/零重复扣费断言与请求效率预算门禁（覆盖大画布定位、同轮多改、崩溃续跑与长流程） | `pnpm eval` 零模型费、零手写 HTTP 桩全绿，接入 CI PR 必跑门禁 |

## 3. 验证方法

### 3.1 P0（本轮知识库整理）

在 `glowloom-server/workspace/` 执行：

1. `pnpm exec prettier --check content/...`（对新增与变更文档做格式校验）
2. `pnpm types:check`
3. `pnpm lint`
4. 核对所有相对链接、锚点与 `git status --short`

### 3.2 P1～P5（全量原地重构实施阶段）

- **协议与数据库**：`buf lint`、`buf generate` 一致性核对、`go test ./tests/db/...`。
- **Go 后端**：`gofmt`、`goimports`、`go vet ./...`、`golangci-lint run ./...`、`go test -race -count=1 ./...`、`govulncheck ./...`。
- **Agent 服务**：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm test`（含隔离 PostgreSQL 集成测试、租约恢复、Workflow `suspend/resume`、`Last-Event-ID` 重放与 Mastra Scorers 轨迹评测）、`pnpm build`。
- **前端与部署**：`frontend/` `pnpm api:check`、`pnpm exec tsc --noEmit`、`pnpm exec vitest run`；`docker compose --env-file /dev/null config --no-interpolate --quiet`。

### 3.3 Agent 资源目录与版本装配

T-AGV2-10 承接 [PRD34 AC-AGV2-10](../prd/34-Agent服务架构重构与技术选型.md#agent-resource-acceptance)。保持现有包结构，按以下顺序实施。

1. 在 Agent 的 `config.ts` 校验两个现有扩展目录配置，由 `server.ts` 向 Skill 和 Pipeline 注册表注入。校验重复标识、入口文件、合法资源路径与工作流引用。核对 Docker 打包清单，以及 Compose 从宿主机只读扩展目录到容器路径的映射。
2. 在 Run 受理和恢复边界固定工作流定义、阶段身份、已选 Skill 摘要和已用 Prompt 版本。先核对已受理的运行能否从已有快照恢复。缺原定义时保留原审批和结果，进入受控停止或重新确认流程。
3. 在 Agent 单测覆盖配置与路径解析，在只读容器执行默认及扩展目录的启动检查。在隔离 PostgreSQL 让短剧工作流于审批点挂起，替换目录并重启，再检查旧 Run 与新 Run 分别使用的版本。用两个独立项目和撤销授权的原 Run 验证私有资源及工具边界。使用隔离业务回执比对是否出现重复提交或核销。

退出条件以 AC-AGV2-10 为准。单一 Agent 和同一 PostgreSQL 负责升级前后的 Run。停用扩展后重启，已挂起任务从原快照恢复；新任务使用当前配置。本阶段隔离测试库由完整 `schema.sql` 和 `data.sql` 初始化，无历史快照的旧测试合同退出使用。

**2026-11-27 隔离验收。** 以受限 `glowloom_agent` 角色连接全新 PostgreSQL 18。编译 Agent 后，子进程 A 加载 v1 并在审批点挂起，退出后替换工作流 JSON、Skill 正文与附件、Prompt。子进程 B 加载 v2，对同一存储中的原工作流批准并恢复，执行器实际读取 v1 的阶段、附件和 Prompt，已完成的准备步骤没有重跑。新 Run 读取 v2。另从包目录之外启动编译后的 Agent，缺失扩展目录时启动失败，默认资源及隔离库有效时 `/healthz` 和 `/readyz` 返回成功。文件工作流使用注入的隔离执行器，Go 产品级费用审批与真实供应商回执仍待产品接入验证。

<a id="ai-runtime-gateway-rollout"></a>

### 3.4 统一模型运行时网关

T-AGV2-11 承接 [PRD34 AC-AGV2-04、AC-AGV2-11](../prd/34-Agent服务架构重构与技术选型.md#ai-runtime-gateway-acceptance)。现有 Go 执行链作为基线，本任务验收 Agent 网关和 Go 钱包分工后的运行路径。

| 顺序 | 工作 | 退出条件 |
| --- | --- | --- |
| 1 | 明确 Go 已发布模型和计价快照的读取接口、Go 钱包命令，以及 Agent 网关的内部提交与查询契约。沿现有强类型服务通信实施 | 权限、报价版本、调用身份、冻结与结算回执均可验证。Agent 角色无钱包表写权限 |
| 2 | 用受控 Seedance 2.0 Mini、720p、16:9、5 秒单镜覆盖报价、单次批准、冻结、派发、用量、核销与释放 | 可核对原生成与资金回执。重复提交、上游受理后超时和回退均保持同一身份且零重复扣费 |
| 3 | 接入文本授权段计费并验证已支持的原生协议 | Producer 与专家共享授权段预算。并发预算上限、精确汇总、一次整数取整和未知用量待核对通过 |
| 4 | 逐个切换画布、工作台、对话及 SDK 调用入口 | 同一已发布版本和计价合同在各入口一致。普通生成无需对话 Run。切换与回退仅改变新请求归属 |

接入前核对在途记录及余额，切换时以原请求身份区分执行所有者。实际供应商试跑与积分账单以受控验收证据为准，单元或模拟测试单独记录。

## 4. 迁移与回退边界

- **P0（文档）**：纯知识库变更，不影响现有运行代码，可直接按 Git 提交回退。
- **P1～P5（全量原地重构）**：在独立开发分支完成一次性切换与全仓门禁验收后再合入主干；合并前不破坏主干现有可运行状态。已有存量库升级须由管理员依据最新 `backend/db/schema.sql` diff 离线执行受控事务变更，严禁对存量库直接重放空库 SQL。

- **T-AGV2-11 运行时入口切换。** 按 §3.4 对新请求逐入口切换或回退。已经受理的请求和资金冻结由原执行路径恢复。

[Plan导航](00-Plan导航.md) · [唯一来源PRD34](../prd/34-Agent服务架构重构与技术选型.md)

## 2026-11-28 Agent 模块依赖验收

现有 Vitest 质量门禁检查生产源码的导入方向和文件级循环。类型检查、lint 与离线 Eval 8 项通过。使用隔离 PostgreSQL 的 `glowloom_agent` 角色运行全部 25 项测试，覆盖持久 Skill 和重启恢复。临时复制源码中的反向导入和同目录循环分别被门禁拒绝。
