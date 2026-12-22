# 织光画布协作核心

提供 tldraw 场景、Yjs 业务文档、Tiptap 绑定、增量接受、个人撤销、本地恢复日志、重连查证和历史恢复。

Compose 的 `canvas` 镜像同时运行 Go Canvas 和 Node 协作服务。Go 负责鉴权、持久化、事件投递和 MCP，通过内部 `grpc://127.0.0.1:4402` 调用候选计算与双向 `SyncScene`。前端从 `@glowloom/canvas` 的共享子路径使用同一数据合同。架构与职责见[设计17](../workspace/content/design/17-画布Yjs协作编辑设计.md#tldraw-scene)。

本地 Backend 的 api、worker、relay、all 角色启动时必须配置 `GLOWLOOM_CANVAS_LIFECYCLE_ORIGIN` 和独立服务凭据。Compose 已配置服务地址。

在本目录执行 `pnpm install --frozen-lockfile` 和 `pnpm build`，再安装前端本地依赖或运行 Go 协作集成测试。`pnpm test` 会先编译，再对产物运行测试。

服务不直连业务库。Yjs 在隔离文档中计算候选，tldraw 的 `TLSocketRoom` 按画布和 epoch 维护场景记录、同步时钟与在线成员。仅 Go 已接受的修改可以写入场景记录。进程内房间在最后一个成员离开后释放。部署多个副本时需保证同一画布路由到同一活动房间。

最初导入的 JavaScript 基线及逐文件摘要见 `source-manifest.json`；第三方许可见前端公开许可声明。

## NestJS 运行时开发

Canvas 使用 Nest CLI Standard mode 并按 `agent/` 同款分层组织。`src/main.ts` 启动应用，`AppModule` 装配 `ConfigModule`、`HealthModule` 和 `RuntimeModule`。`src/config/` 校验配置，`src/common/` 维护守卫与错误分类。`src/modules/runtime/grpc/` 中的 Controller 通过 `RuntimeService` 调用 `engine/` 中的无状态 Yjs 候选计算，`SyncScene` 由 `SceneRooms` 管理。`src/modules/health/` 提供 HTTP 健康探针。前后端共享的文档、会话及编解码分别位于 `src/document/`、`src/collaboration/`、`src/protocol/`。规范见 [项目工程规范](../workspace/PROJECT.md#nestjs-服务)。

在 `canvas/` 设置 `GLOWLOOM_COLLAB_RUNTIME_TOKEN` 后运行 `pnpm dev`。新增功能用 `pnpm exec nest generate module modules/<feature>`，再按需生成 Controller 或 Service。RPC 定义使用 `pnpm proto:generate` 生成 TypeScript 绑定。运行 `pnpm lint`、`pnpm format:check`、`pnpm typecheck` 和 `pnpm test` 验证改动。

## 浏览器编辑器与应用宿主

`frontend/src/components/canvas-editor/` 维护编辑器源码。`frontend/src/components/canvas/` 负责账号与空间、业务适配及协作会话装配。正式 `/canvas` 通过 `YjsCanvasWorkspace` 使用编辑器与技能工作流。源码归属见[设计 10](../workspace/content/design/10-画布交互设计.md)。

前端视口基于 [Infinite Canvas v1.1.0](https://github.com/basketikun/infinite-canvas/tree/v1.1.0)，直接渲染 DOM 节点。协作记录仍使用 tldraw Store，`TLSyncClient` 和服务端 `@tldraw/sync-core` 需保持版本一致。商业部署前仍需核对[剩余依赖许可](https://tldraw.dev/community/license)。本地双账号和弱网验证见[计划19](../workspace/content/plan/19-画布协作编辑实施计划.md#tldraw-verification)。

场景升级先部署带 `SyncScene` 的 Canvas 服务，再部署前端。新前端的场景握手依赖新版服务，旧页面仍可使用原连接协议。若回退，先切回旧前端，待新协议连接退出后再回退服务。此次升级无需清空画布或迁移数据库。

tldraw、React、Tiptap、ProseMirror、Yjs 的实例一致性由前端包边界测试检查。服务 Dockerfile 使用协作运行时代码与私有 RPC 合同；前端 UI 由 Next.js 编译。来源清单记录最初导入的历史路径，许可见前端声明。

验证命令：

- Canvas 与前端构建及验证见 [CI 工作流](../.github/workflows/ci.yml)。
- 独立交互夹具：在 frontend 执行 `pnpm canvas:browser`，打开 `/tests/browser/canvas.html`。夹具使用合成数据，不代表真实身份、供应商或生产接受。

存储评估见[SQLite 调研](../workspace/content/research/58-2026-11-16-画布存储压力与SQLite适配评估.md)，实际验证见[计划13](../workspace/content/plan/13-画布编辑与素材实施计划.md)。

## 独立 Canvas MCP 本地联调

用两个空白隔离库联调。Backend 库加载 `backend/db/schema.sql` 和 `backend/db/data.sql`，Canvas 库加载 `backend/db/canvas.sql`。为 Go Canvas 配置一个仅继承 `glowloom_canvas` 的专用登录。启动会校验独立 schema 和实际登录角色。 [数据库规范](../backend/AGENTS.md) · [Canvas 空库入口](../backend/db/canvas.sql)

| 进程                                     | 本地配置                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend API、Relay、Media 和 Flow Worker | Backend 启用 Access 会话协议、`GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR` 和 `GLOWLOOM_CANVAS_AUTHORITY_TOKEN`。跨库流程联调另设 `GLOWLOOM_CANVAS_LIFECYCLE_ORIGIN=grpc://127.0.0.1:4411` 和专用 `GLOWLOOM_CANVAS_SERVICE_TOKEN`                                                                             |
| Go Canvas                                | 在 `backend` 运行 `go run ./cmd/glowloom --role=canvas`。配置独立 `GLOWLOOM_CANVAS_DB_DSN`、两个方向与 Backend 匹配的令牌、`GLOWLOOM_CANVAS_AUTHORITY_ORIGIN`、同源前台 `GLOWLOOM_PUBLIC_ORIGIN` 及 Node Yjs 地址和令牌。HTTP/MCP 默认监听 `127.0.0.1:4410`，生命周期 gRPC 默认监听 `127.0.0.1:4411` |
| Agent                                    | 启动时设置 `GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN=http://127.0.0.1:4410`，从绑定了明确画布的会话发起运行                                                                                                                                                                                                  |
| 前端                                     | 启动开发服务器前设置 `GLOWLOOM_CANVAS_LIVE_ORIGIN=http://127.0.0.1:4410`，浏览器继续通过原同源 WebSocket 地址连接                                                                                                                                                                                    |

也可按[仓库本地部署说明](../README.md)启动基础设施并准备独立库、Access 会话和令牌，再从仓库根目录执行 `docker compose up -d --build --wait`。Compose 接入 `canvas:4410` 的 MCP 与同源实时代理、`canvas:4411` 的生命周期 RPC 和 `backend:4403` 的鉴权 RPC。

在 `backend` 运行 `go test -race ./tests/canvas -run '^TestIndependentCanvas' -count=1 -v`。设置 `GLOWLOOM_TEST_CANVAS_DB_DSN`、`GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN`、`GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN`、`GLOWLOOM_TEST_CANVAS_REDIS_URL` 和隔离的测试存储配置，Canvas 测试库名为 `canvas_service_test`。浏览器验收时在 `frontend` 启动 `pnpm canvas:browser`，设置 `GLOWLOOM_TEST_CANVAS_BROWSER_VITE=http://127.0.0.1:5198` 和 `GLOWLOOM_TEST_CANVAS_BROWSER_EXE` 指向 Chrome。设置 `GLOWLOOM_TEST_CANVAS_KAFKA_BROKERS` 可验收创建和撤权事件的真实 Kafka 重放。实际 Pi 工具循环使用脚本化模型，执行前需安装 Canvas、Agent 与前端依赖，并编译 Node Yjs 运行时。

这些配置用于隔离验收。Canvas 可用 `GLOWLOOM_KAFKA_BROKERS` 发布自身的事务 outbox，Backend Relay 消费主画布内容更新并更新项目最近活动。已入库素材通过 Backend 的版本化事实校验，再由 Canvas 在提交事务中校验回收屏障。资产写入、项目复制和到期清理、生成绑定及分镜卡片经生命周期 RPC 提交。项目复制修复命令也需要生命周期地址和令牌。 [独立 Canvas 切换设计](../workspace/content/design/59-独立Canvas服务架构设计.md)

## 存量画布离线搬迁

从停写后的 Backend 备份或受保护的源库执行。先确认项目复制、素材回收和画布工具调用均已收敛，且源库的画布 outbox 已投递。目标数据库使用 `backend/db/canvas.sql` 初始化。操作凭据须能锁定源表和写入空目标库。运行服务仍使用各自的受限登录。

设置 `GLOWLOOM_CANVAS_CUTOVER_SOURCE_DSN` 和 `GLOWLOOM_CANVAS_CUTOVER_TARGET_DSN`，在 `backend` 执行 `go run ./cmd/glowloom canvas-cutover` 做回滚验证。确认输出的行数和 SHA-256，保持源库停写，再用 `-commit` 提交，并比对同一组校验值。工具复制主画布绑定、图、协作状态及历史、未过期的画布管理回执和可重放的 MCP 回执，并初始化已完成素材回收的屏障。提交前校验目标外键和每张表的内容摘要，目标库已有业务数据时退出。

### 独立库回归

后端 CI 使用专用的 `canvas_cutover_source` 和 `canvas_cutover_target`。产品回归只接受这两个库名以及合成账号。测试会临时将源库的 `canvas` 改名为 `archived_cutover_canvas`，测试结束时恢复，禁止指向共享库。运行入口见 [CI](../.github/workflows/ci.yml) 的独立 Canvas 浏览器作业。

存量迁移须先停写、备份并完成真实事件投递，保留源库用于回滚核验。离线命令会检查活动连线端点、输入版本、协作头、主画布登记及目标库外键。既有独立库的运维升级需核对 [Canvas 权限](../backend/db/canvas.sql) 中到期清理所需的列更新和历史清理权限。空库初始化脚本不能直接用于升级。

切换后，Backend 的 API、任务执行器和事件消费者都必须配置 Canvas 生命周期服务。服务不可达时请求失败或进入待确认状态，禁止恢复本地读写。单库路由只由 `backend/tests/routerfixture` 装配。执行 `go test ./tests/boundaries -run TestCanvasSQLStaysWithOwner` 可检查跨模块 SQL。

现有库切换前核对项目创建回执、邀请链接、授权失效触发器、生成输出序号和回收围栏。切换时解除项目主画布指向旧库的外键，归档旧 schema 并撤销应用账号访问权。恢复写入之后，不可直接切回归档库，必须先对账新增写入。Kafka 应按当前生产者的完整 topic 名建置并检查消费者积压。
