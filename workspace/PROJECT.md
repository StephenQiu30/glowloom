---
title: 02 · 织光项目工程规范
description: Glowloom 的工程工具链、运行约定、数据契约与质量门禁。
---

[总体架构设计](./ARCHITECTURE.md)说明项目的服务拓扑与数据权威。

项目为 Glowloom（织光），仓库 `StephenQiu30/glowloom`；当前前端、Go 业务后端、协作运行时及文档同仓维护，包含独立 `agent/`。Go 模块暂保留 `github.com/StephenQiu30/glowloom-server/backend`，模块名称不等于旧实现兼容。目标配置只使用 `GLOWLOOM_*`，不保留 `LV_*` 别名；资源名称以实际部署为准。

## 1. 当前阶段与文件职责

已确认规则保留：邮箱 + 密码、注册验证邮箱；个人与团队创作者共用账号，平台管理与团队管理权限分别校验；账号注销采用即时软删除并撤权。当前实施进度、下一步与剩余接受统一见 [BACKLOG](https://github.com/StephenQiu30/glowloom/blob/main/BACKLOG.md)，历史证据保留在[用户系统设计](./content/design/01-用户系统总体设计.md)和[测试与运行设计](./content/design/01-用户系统总体设计.md)。

[文档索引](./content/index.mdx)提供 Requirement → Design → PRD → Plan 的入口。Requirement 记录问题推导、功能与非功能规格和生命周期追溯。Design 维护技术合同，PRD 维护用户目标、交付与产品验收，Plan 维护执行、验证与实际证据。每份 PRD 指定一个主设计，每份 Plan 指定一个主 PRD，专项依赖用章节链接表达。按[四层模板](./content/templates/00-模板导航.md)和[编写规范](./content/templates/05-编写规范.md)组织正文。BACKLOG 维护当前进度、优先级与阻塞。调研保留来源、适用版本与边界，设计采纳及产品验收各有独立记录。AGENTS 维护长期协作规则，根 DESIGN 维护共享视觉与交互。产品范围沿[产品规格](./content/requirement/01-产品范围.md)与[总 PRD](./content/prd/10-产品总览与交付边界.md)核对。

## 2. 可继续使用的工具

前端现有 Next.js App Router、React、TypeScript strict、pnpm、Tailwind、shadcn/Radix、ESLint/Prettier；后端现有 Go、Gin、GORM、pgx、gRPC-Go/Protobuf、Kafka（`franz-go`）、Redis、swag（已移除归档的 Wire）。安装版本以包清单和 lockfile 为准。继续使用工具不等于继续使用旧业务合同或要求所有旧依赖进入新运行架构。

新增实现先查标准库、框架原语和仓库已有实现。请求标识、通用错误响应、公共协议校验复用 `backend/internal/platform/httpapi`，请求级横切行为由中间件处理，接口参数和业务规则由所属模块维护。前端复用现有请求层、状态工具和 shadcn 组件。已有实现覆盖不了合同且复用收益明确时，选用职责明确、持续维护的依赖，核对版本、许可证和维护状态。内部复用放在最小共同拥有者下，以职责命名。

同仓独立的 `agent/` 使用 Node.js 24、TypeScript strict ESM 与 NestJS 11（Fastify 5 探针 `:4401` + `ts-proto` 强类型双向 gRPC `:4402`），彻底移除 Mastra 与 `capabilities/`。制作人与专家用 `@earendil-works/pi-agent-core` 执行模型和工具循环，通过官方 `@modelcontextprotocol/sdk` 消费受权业务工具，模型调用经服务内 AI 运行时网关（Vercel AI SDK Core + 受控 `undici` + `maxRetries: 0`）执行；长任务与审批恢复由 Temporal 原生 TypeScript SDK 沙箱承接。完整技术栈、独立网关与 Prisma 数据层规范见[设计48](./content/design/48-Agent服务Pi架构与技术选型设计.md#agent-stack-contract)与[设计54](./content/design/54-Agent服务AI运行时网关与Prisma数据层设计.md)。

`agent/`、Compose 服务与 CI 作业均使用 `agent`，镜像为 `glowloom/agent`。Go 通过内部 gRPC（`:4402`）启动运行与调用 `AiRuntimeGateway`，健康探针沿用 `:4401`。Agent 通过 Go 内部 MCP 访问受权业务工具，通过强类型 `AgentBusiness` gRPC 完成权限、冻结与结算闭环。Agent 统一采用 **Prisma 7（`@prisma/client` + `@prisma/adapter-pg` + `pg.Pool`）** 在受限的 `agent` schema 中保存会话、运行投影、记忆摘要与网关派发/尝试轨迹；应用表结构由 `backend/db/schema.sql` 加载的模块统一定义，严禁 `prisma migrate` 与运行时 DDL。Temporal 基础设施的持久化由 Temporal 部署管理。内容质量与恢复使用独立评分器和 Jest 验证，运行追踪接入 OTel 与自托管 Langfuse。目录和编码规范见 [agent/AGENTS.md](https://github.com/StephenQiu30/glowloom/blob/main/agent/AGENTS.md)。

`canvas` 服务对应 `canvas/`、Compose 内部地址 `canvas:4402`（gRPC）/ `canvas:4400`（HTTP 健康）、镜像 `glowloom/canvas` 与私有包 `@glowloom/canvas`。服务定位为**纯协作引擎（前后端同构 Yjs/Tiptap 协议内核 + 无状态 Node 24 gRPC 候选计算边车）**，不包含 React/Next/Three.js 等浏览器 UI 源码或前端 peerDependencies，也不直接访问数据库；Go 拥有鉴权、接受、WebSocket 广播与持久化权威。全部画布浏览器编辑器 UI 统一归位 `frontend/src/components/canvas-editor/`（与 `frontend/src/components/canvas/` 同属 `frontend/` 唯一 UI 权威），单向消费 `@glowloom/canvas/{recovery,session,journal,wire,model,rich-text,service-document}` 纯内核子路径，不再维护 `canvas/editor/` 与 `@glowloom/canvas-host` 反向别名。

Agent 创作业务合同由[设计32](./content/design/48-Agent服务Pi架构与技术选型设计.md)维护，运行架构与工程目录规范由[设计48](./content/design/48-Agent服务Pi架构与技术选型设计.md)和 [agent/AGENTS.md](https://github.com/StephenQiu30/glowloom/blob/main/agent/AGENTS.md) 维护。

Go 业务模块按 `adapter → application → domain` 单向依赖并显式注入依赖；编码与审查遵循根 [AGENTS](https://github.com/StephenQiu30/glowloom/blob/main/AGENTS.md) 中的 Google Go 与 Vercel/Next.js 规则。独立 Node 24 TypeScript 服务遵循 Google TypeScript Style Guide 及各自目录下的 `AGENTS.md` 约定。两端都不预建空层、通用框架或仅转发调用的抽象。

Go 业务后端已按 [设计47](./content/design/47-Go模块化单体架构与RPC集成设计.md)（来源 [需求32](./content/requirement/32-Go模块化单体架构改造需求.md)）收敛为遵循 Google Go 规范的**模块化单体**：唯一入口为 `backend/cmd/glowloom`，默认 `--role=all` 通过 `errgroup` 在单进程内统一运行公开 HTTP/SSE/WebSocket API、后台任务 Worker、Kafka（`franz-go`）异步事件 Relay，以及进程内有界并发（`semaphore.Weighted`）的 TXT/DOCX 文档提取与 FFmpeg 规范化；已移除独立 `gateway`、`creation`、`media`、`worker`、`relay` 微服务容器、`writefence` 分布式围栏与旧 Go 内部微服务 proto，跨模块不变量回归 PostgreSQL 本地 ACID 事务。独立 `canvas/` 与 `agent/` 为 Node 24 TypeScript 运行时，Go 单体与二者通过标准 **gRPC + Protobuf + Buf**（方案 A：`backend/api/proto/glowloom/{canvas,agent}/runtime.proto`，生成物位于 `backend/internal/gen/`）通信，其中 Agent 事件流采用 gRPC Server Streaming，对外浏览器保持标准 HTTP/SSE/WebSocket 合同。Compose 收敛为 5 个应用服务：`frontend`（1122）、`backend`（1123）、`canvas`（gRPC 4402 / HTTP 健康 4400）、`agent`（gRPC 4402 / HTTP 健康 4401）与 `workspace`（1130）。

Go 业务代码收敛于 `backend/internal/`（按业务域组织 `identity`、`creation`、`media`、`execution` 及专用子包 `agent`、`skill`、`analytics`、`observability`、`audit`、`infra`、`platform`、`app`、`gen`），保留根 `backend/go.mod`/`go.sum`、`backend/cmd/glowloom`、`backend/api/proto`、`backend/db` 与 `backend/tests`。已有业务分层保持 `adapter → application → domain`：`domain` 只含规则，`application` 编排用例，`adapter/<技术>` 对接协议、数据库或外部系统；领域与应用不依赖 Gin、GORM，跨模块事实由消费方定义小接口，不使用 `util`、`common` 等无职责通用包。

`backend/internal/platform/` 的职责为 Go 配置、日志及 PostgreSQL、Redis、Kafka、对象存储连接。Agent 独立拥有 Pi 执行循环、gRPC/健康探针与受限 PostgreSQL 运行存储；双方不共享业务数据库模型。配置只接受当前 `GLOWLOOM_*`，不保留旧键回退。实际凭据、数据库角色与既有资源使用现有部署配置；新增受限角色/schema 由部署管理员按完整结构定义提供，应用启动不建表。

前端复用组件按 feature 放在 `frontend/src/components/<feature>/`；`components/ui/` 只保留有消费者的 shadcn/Radix 基础组件。当前跨页面复用内容按实际业务职责归属维护，直接导入具体文件，不使用产品拼音目录或统一导出层。

CSS 由使用范围决定归属。`globals.css` 管理基础样式、主题和跨路由布局。共享设计值由设计令牌维护，单路由或单组件的样式文件由对应组件导入。

页面与页面独有组件放在对应 App Router 页面目录：`src/app/<路由>/page.tsx` 负责入口与元数据，`src/app/<路由>/_components/` 存放页面实现、局部状态和私有组件；首页使用 `src/app/_components/`。不额外建立 `src/features/` 或另一套 Pages Router。共享认证视图服务登录、注册和重置密码三个页面；公共灵感素材在 `components/inspiration/`，个人素材合同和预览在 `components/media/`。复用组件不得反向导入路由页面或页面私有组件；页面不得从其他页面模块导入共用数据或控件。

## 3. 数据与契约

- 业务规则由对应后端模块维护。授权、业务校验、状态与可用操作、日期边界、结果分组、排序、筛选和分页由服务端确定，接口返回前端可直接消费的结果。前端采集输入、管理交互与请求生命周期、渲染回执。跨批追加只按服务端标识拼接回执。共享规则的变更先修改业务拥有者和接口合同。
- 按接受的设计维护 Handler/DTO 和注解，由固定版本 swag 生成规范，再由固定版本 @umijs/openapi 生成前端调用；`frontend/src/api/` 全部为生成文件，不手改，不在组件目录手写业务请求函数或维护另一套客户端。`frontend/openapi2ts.config.ts` 只声明生成配置，遵循 [@umijs/openapi 官方用法](https://github.com/chenshuai2144/openapi2typescript#usage)，不执行外部命令、切换进程目录或改写工具模板。在 `frontend/` 执行 `pnpm api:generate`：先运行 `api:schema` 将后端注解导出到忽略目录 `node_modules/.cache/openapi/swagger.json`，再运行官方 openapi2ts 和项目 Prettier。无需启动后端；生成需要 Go、Node 和已安装的前端依赖。`pnpm api:check` 独立重生成并逐文件核对、核对全部 operationId，发现手改、漏生成或额外文件即失败。
- 通用请求层为 `frontend/src/lib/request.ts`：使用 Axios 实例、原生 Axios 配置和拦截器，统一超时、幂等键、multipart 与 HTTP 错误转换，直接返回后端 payload。取消保留 Axios 的取消语义；传输层不导入 UI/认证组件，不弹窗或跳转。认证文案和会话校验位于 `components/auth/contracts.ts`。页面导入 `@/api/<标签>`，类型使用生成的 `API` 命名空间。下载传入自定义 options 时显式指定 `responseType: "blob"`；@umijs/openapi 1.14.1 原始模板只有在 options 未提供时使用 hook 默认值，不通过改写模板改变该行为。
- 后端不提供在线 Swagger 路由，不新增跟踪的 backend/docs 产物。生成合同检查与实际路由双向核对。
- `backend/db/schema.sql` 是仓库唯一的 PostgreSQL 空库初始化入口，按依赖顺序加载 `backend/db/schema/` 下的结构模块。CI 使用标准 PostgreSQL 18。项目向量存储单独使用 Milvus Standalone 2.6.7，Go 通过 REST v2 接入。开发、CI 和部署先用它初始化空库，再导入 `backend/db/data.sql` 的公共供应商、能力、版本化模型候选及官方计价参考。模型目录运行时读取 PostgreSQL 的固定版本快照；种子不写入连接、凭据、真实验证或已审核价目，同版本内容冲突拒绝导入。存量环境以 PostgreSQL 实际结构为准，部署前核对其与当前定义是否一致。仓库仅维护完整结构，禁止向已有业务库重放空库 SQL，禁止新增 migrations 目录或增量 SQL 文件，服务启动及运行时严禁执行任何动态 DDL，防止新实例冷启动时产生数据与结构不一致。邮箱与身份引用保护见[用户系统设计](./content/design/01-用户系统总体设计.md#81-d6-迁移与切换)。
- Go 的 PostgreSQL 读取优先使用 GORM 的字段投影、组合条件、排序和分页。跨表权限函数、投影和事务原子性所依赖的 PostgreSQL 表达式可以保留在所属适配器。
- 浏览器请求经同站代理；服务端 `GLOWLOOM_BACKEND_ORIGIN` 不进入浏览器。凭据不进入文档、日志、前端包或提交。
- 默认本地工程验证不发起真实收费生成；fixture、协议握手或页面成功不能代替真实供应商验收。模型可用性以实际配置和适配能力为准。
- 跨服务 RPC 的唯一协议真源位于 `backend/api/proto/glowloom/{canvas,agent}/runtime.proto`，经 Buf 生成 Go 合同至 `backend/internal/gen/`，并通过 Compose `additional_contexts` 注入 `canvas/` 与 `agent/` 构建上下文。
- `docker-compose.yml` 是部署基础配置；完成数据库结构核验后的 `docker compose up -d --build --wait` 统一启动 5 个应用服务：`frontend`（`http://localhost:1122`）、`backend`（`http://127.0.0.1:1123`，单进程 `--role=all`）、`canvas`（内部 gRPC `4402` / 健康 `4400`）、`agent`（内部 gRPC `4402` / 健康 `4401`）与 `workspace`（`http://localhost:1130/docs`）。前端使用 Next.js standalone 镜像经 `backend:18080` 访问业务后端；`agent` 与 `canvas` 不发布宿主端口，Go 与 Agent 不设置相互 `service_healthy` 等待。复用既有 PostgreSQL、Redis、Kafka、对象存储，不创建依赖栈。当前源码与 Compose 采用此拓扑；已有库的结构核验在启动前独立完成。

诊断事件通过现有 Kafka 传输，由 Go 写入 `log_center` 并为管理端提供授权查询。项目语义检索连接环境负责人维护的 Milvus，应用 Compose 仅传递运行地址及令牌。参见[日志设计](content/design/52-管理后台日志服务中心设计.md#log-pipeline)与[向量集合初始化](content/plan/43-Agent服务Pi架构重构执行计划.md#milvus-cutover)。

- 本地开发可显式叠加 `docker-compose.dev.yml` 使用 Compose Watch。前端用 Next.js 开发服务器同步页面源码和静态文件。Go、Agent、画布协作由 Compose 分别重建并替换容器。开发镜像使用独立标签，沿用基础配置的端口、健康检查和宿主依赖。
- API 生成使用上述 package.json 命令组织标准工具；其他检查使用现有工具直接命令，不新增 shell 脚本或 Makefile。

## 4. 质量门禁

| 范围        | 适用检查                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Go 实现     | gofmt、goimports、go vet、golangci-lint、go test -race、govulncheck；相应契约生成一致性                                                                                                                 |
| 前端实现    | 在 frontend 执行 pnpm format:check、pnpm exec eslint .、pnpm exec next typegen、pnpm exec tsc --noEmit、pnpm test、pnpm exec next build；交互变化补浏览器验证                                           |
| Agent 服务  | 在 agent 独立执行 TypeScript strict、lint、单元/官方 Storage conformance、真实隔离 PostgreSQL 与跨服务测试及构建；Go Agent 边界保留 backend/tests；验证根 owner/grant、可靠控制投递、SSE 一致性与无兼容 |
| Canvas 服务 | 在 `canvas/` 执行 `pnpm typecheck`、`pnpm check` 和 `pnpm test`，并验证 Go 内部 HTTP 和前端共享包导出。编辑器源在 frontend 由 ESLint 和 Next.js 生产构建检查，包边界与交互由 Jest 验证。                |
| 文档        | Markdown 格式、相对链接与锚点、来源路径、需求/验收对应关系、陈述与源码一致；第三方许可原文保持不变                                                                                                      |

默认 CI 并行运行 backend、agent、frontend 三个任务。Go 版本来自 `backend/go.mod`，Node.js 使用统一的 24 主版本，pnpm 版本来自各包清单，依赖使用冻结锁文件及缓存。

- Backend 的跨领域用例和 AI 核心共用一次全量 Go Race，检查 AI 核心实际执行且无跳过。独立凭据或数据库合同继续用专用集成场景。Canvas 的 `pnpm test` 同时构建生产入口，供后续 Go 测试使用。CI 从同一次空库初始化克隆各个隔离数据库。
- Agent 执行类型检查、ESLint 和生产编译，`pnpm test` 一次运行 Jest 测试与评测。画布 Skill 使用独立 PostgreSQL 库与受限角色，Go 边界测试覆盖 gRPC 合同。
- Frontend 构建共享 Canvas 包后检查 Prettier 和 ESLint，再运行全量 Jest，最多两个 worker。一次 Next.js 生产构建完成 TypeScript 检查，并用 standalone 产物验证协作代理。Prettier 使用前端配置检查源码与手工维护资源。导演台紧凑动作数据按单文件保留原始字节，由实际夹具检查动作目录、骨骼轨道和四元数。

格式、lint、专项安全扫描和容器镜像检查按改动范围执行。部署与真实供应商验收单独验证。

验证范围与修改风险匹配。文档变更不需要重跑无关业务测试；UI/工程检查、隔离存储、真实邮件、实际数据库迁移和产品接受分别记录。缺少外部条件或未执行的检查不得报告通过。

Go 测试统一放在 `backend/tests/<业务模块>/`，通过模块构造函数、应用接口或真实协议入口验证行为；生产源码目录不放置 `*_test.go`。前端测试统一放在 `frontend/tests/`：单元与组件测试在 `frontend/tests/unit/`，目录与 `src/` 对齐，并通过 `@/` 导入被测模块；浏览器夹具留在 `frontend/tests/browser/`。生产源码目录不放置 `*.test.ts` 或 `*.test.tsx`。测试布局沿用现有工程约定，由本地检查和评审维护；迁移测试时保留原有断言。

## 5. 本地文档与交付

文档使用简短、直接的表述，只保留现行规则、必要条件与验收；重复说明改为来源链接，界面文案遵循[DESIGN 极简呈现](https://github.com/StephenQiu30/glowloom/blob/main/DESIGN.md#极简呈现)。

项目知识以标准 Markdown／Git 维护。服务根目录包含[总体架构](./ARCHITECTURE.md)及本工程规范，专题正文位于 `workspace/content/`。Workspace 直接采用官方 `create-fumadocs-app`：Next.js、Fumadocs UI（官方 Base UI 实现、Neutral 主题和 Spacious 阅读布局）、Fumadocs MDX、TypeScript strict、Tailwind、Node24／pnpm，以及 Fumadocs 内置搜索（`/api/search`）与 LLM 知识接口（`/llms.txt`、`/llms-full.txt`、`/llms.mdx`）。官方组件提供布局、侧栏、目录、代码块、相邻页与搜索，普通 .md 由官方内容源编译，旧地址通过 Next.js 原生重定向承接。只有标准 Next.js 构建与 1130 免登录入口，预渲染阅读内容；不另建静态／在线双应用，不保留自研构建、认证、PG 协作、执行桥、任务运行器或 TTS。规则见[设计45](./content/design/45-Workspace官方Fumadocs设计.md)与 [workspace/AGENTS.md](https://github.com/StephenQiu30/glowloom/blob/main/workspace/AGENTS.md)，运行见[服务说明](https://github.com/StephenQiu30/glowloom/blob/main/workspace/README.md)，当前进度与验证边界见 BACKLOG。

知识文档按分类使用唯一的 `NN-名称` 文件编号，Fumadocs 从文件名同步侧栏、页面与搜索标题；已有编号空缺和稳定 ID 保留。COS 等基础设施配置归 `workspace/content/operations/`，工具安装设置与临时过程文档不纳入知识库。维护规则见[编写规范](./content/templates/05-编写规范.md)。

需求、设计、PRD、Plan、长期调研和模板继续各自保留独立文件与导航。原始需求、确认、文件名及稳定 ID 不因整理而删除或覆盖；引用修复不得改变业务含义。技术合同、产品范围和实施步骤各有唯一维护位置，当前调度只在 BACKLOG。仓库根 AGENTS、DESIGN 和各工程 README 继续各自维护，知识站通过链接引用。知识正文不添加脚本、测试、依赖或构建产物；本机编辑器配置和第三方版权不随整理覆盖或删除。

提交遵循 AGENTS；只包含本任务，报告检查结果、未决项与工作区状态。未经用户要求不提交、推送或发布，不改外部任务系统状态。
