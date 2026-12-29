---
title: 织光项目工程规范
description: Glowloom 的工程工具链、运行约定、数据契约与质量门禁。
---

[总体架构设计](./ARCHITECTURE.md)说明项目的服务拓扑与数据权威。

项目为 Glowloom（织光），仓库 `StephenQiu30/glowloom`；当前前端、Go 业务后端、协作运行时及文档同仓维护，包含独立 `agent/`。Go 模块暂保留 `github.com/StephenQiu30/glowloom-server/backend`，模块名称不等于旧实现兼容。目标配置只使用 `GLOWLOOM_*`，不保留 `LV_*` 别名；资源名称以实际部署为准。

## 1. 当前阶段与文件职责

业务规则从[领域索引](content/index.mdx)查阅。运行拓扑及迁移边界由[总体架构](ARCHITECTURE.md)维护。

[文档索引](./content/index.mdx)按领域组织需求、设计、验收和证据。按[编写规范](./content/12-文档模板/05-编写规范.md)更新现有专题。BACKLOG 维护当前进度、优先级与阻塞。调研保留来源、适用版本与边界，设计采纳及产品验收各有独立记录。AGENTS 维护长期协作规则，根 DESIGN 维护共享视觉与交互。产品范围沿[产品规格](content/04-Go核心服务/requirement/02-产品范围.md)与[总 PRD](content/04-Go核心服务/prd/03-产品总览与交付边界.md)核对。

## 2. 可继续使用的工具

新增实现先查标准库、框架原语和仓库已有实现。请求标识、通用错误响应、公共协议校验复用 `backend/internal/platform/httpapi`，请求级横切行为由中间件处理，接口参数和业务规则由所属模块维护。前端复用现有请求层、状态工具和 shadcn 组件。已有实现覆盖不了合同且复用收益明确时，选用职责明确、持续维护的依赖，核对版本、许可证和维护状态。内部复用放在最小共同拥有者下，以职责命名。

Agent 创作与运行架构见[设计48](content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#agent-stack-contract)，独立模型服务见[网关边界](content/01-AI网关/design/02-独立AI网关与号池调度架构设计.md#gw-ownership)和[本地验证](../backend/tests/aigateway/README.md)，早期运行网关与 Prisma 数据层见[设计54](content/02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md)。

`canvas/` 维护私有包 `@glowloom/canvas` 和 Node.js 协作服务。浏览器从包根入口使用通用编辑器、React 组件、同步和历史能力。共享 Yjs 文档内核独立于 React 和业务页面。Hocuspocus 负责实时连接与同步，Node.js 通过私有 gRPC 提供候选计算，Go 负责鉴权、持久化和接受回执。正式画布的业务投影、媒体上传、生成输入、导演和时间线编辑归 `frontend/src/components/canvas/` 与 `frontend/src/components/canvas-editor/`。

Go 入口为 `backend/cmd/glowloom`。Backend 和独立 Canvas 分别使用 `--role=all` 与 `--role=canvas`。跨服务 gRPC 合同在 `backend/api/proto/glowloom/`，Canvas 分为 authority、lifecycle 和 runtime，Agent 使用 runtime。通过 Buf 和各服务生成命令同步绑定。

Go 业务代码收敛于 `backend/internal/`（按业务域组织 `identity`、`creation`、`media`、`execution` 及专用子包 `datacenter`、`agent`、`skill`、`analytics`、`observability`、`audit`、`infra`、`platform`、`app`、`gen`），保留根 `backend/go.mod`/`go.sum`、`backend/cmd/glowloom`、`backend/api/proto`、`backend/db` 与 `backend/tests`。已有业务分层保持 `adapter → application → domain`：`domain` 只含规则，`application` 编排用例，`adapter/<技术>` 对接协议、数据库或外部系统；领域与应用不依赖 Gin、GORM，跨模块事实由消费方定义小接口，不使用 `util`、`common` 等无职责通用包。

`backend/internal/platform/` 的职责为 Go 配置、日志及 PostgreSQL、Redis、Kafka、对象存储连接。Agent 负责 Pi 执行循环和会话存储。独立网关以 `GLOWLOOM_AGENT_ROLE=gateway` 运行，与 Agent 分开配置 HTTP、健康检查、服务凭据和 PostgreSQL 受限账号。Go 负责业务授权与原账。配置只接受当前 `GLOWLOOM_*`，不保留旧键回退。实际凭据、数据库角色与既有资源使用现有部署配置；新增受限角色/schema 由部署管理员按完整结构定义提供，应用启动不建表。

前端复用组件按 feature 放在 `frontend/src/components/<feature>/`；`components/ui/` 只保留有消费者的 shadcn/Radix 基础组件。当前跨页面复用内容按实际业务职责归属维护，直接导入具体文件，不使用产品拼音目录或统一导出层。

CSS 由使用范围决定归属。`globals.css` 管理基础样式、主题和跨路由布局。共享设计值由设计令牌维护，单路由或单组件的样式文件由对应组件导入。

页面与页面独有组件放在对应 App Router 页面目录：`src/app/<路由>/page.tsx` 负责入口与元数据，`src/app/<路由>/_components/` 存放页面实现、局部状态和私有组件；首页使用 `src/app/_components/`。不额外建立 `src/features/` 或另一套 Pages Router。共享认证视图服务登录、注册和重置密码三个页面；公共灵感素材在 `components/inspiration/`，个人素材合同和预览在 `components/media/`。复用组件不得反向导入路由页面或页面私有组件；页面不得从其他页面模块导入共用数据或控件。

<a id="go-engineering-standards"></a>

### Go、Gin 与 GORM

Go 源码以 [Google Go Style Guide](https://google.github.io/styleguide/go/guide) 为编码基线，歧义参考 [Style Decisions](https://google.github.io/styleguide/go/decisions)。HTTP 工程遵循 Gin 官方合同，数据库适配遵循 GORM 官方合同。仓库的模块化单体、所有权、目录和依赖方向由[设计47](content/04-Go核心服务/design/01-Go模块化单体架构与RPC集成设计.md)维护。Gin、GORM 与驱动版本以 `backend/go.mod` 为准。

| 层            | 工程要求                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Go 编写       | 提交前运行 `gofmt`。方法按职责和调用语境命名。跨层接口由消费方定义必要方法。请求接收 `context.Context` 并沿调用链传递。用 `errors.Is/As` 和 `%w` 保持可判定错误，处理异常后再返回或记录。后台任务声明超时、取消和退出条件。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Gin HTTP 适配 | Handler 解析路由、对请求 DTO 校验、调用用例并按现有合同映射错误或回执。公共 JSON 复用 `httpapi` 的严格解码与 RFC 9457 错误，兼容供应商协议的路由按已声明的原协议响应。边界携带 `c.Request.Context()`，跨请求生命周期传不可变参数和受控工作上下文。 [Gin 绑定](https://gin-gonic.com/en/docs/binding/binding-and-validation/) · [Gin 上下文](https://gin-gonic.com/en/docs/middleware/goroutines-inside-a-middleware/)                                                                                                                                                                                                                                                                                                                                                                               |
| Go 应用和领域 | `application` 组织用例和事务所需的端口，`domain` 维护业务不变量。两者的输入输出使用业务类型，与 Gin 和 GORM 解耦。组合层连接依赖，表级读写及权限 SQL 由领域所属适配器维护。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GORM 持久化   | 请求查询从干净的 `WithContext(ctx)` 会话开始，事务内复用同一 `tx`。每张业务表定义强类型 GORM 模型（`TableName()` + 显式列标签），JSONB 字段须封装 `driver.Valuer` / `sql.Scanner` 类型。**非必要不手写 SQL**：所有常规 CRUD、筛选分页、关联投影、行锁（`clause.Locking`）与冲突处理（`clause.OnConflict`）必须使用 GORM 链式 API，禁止在业务代码中散落 `.Raw()` / `.Exec()`。终结操作必须检查 `Error`，需确认命中行时核对 `RowsAffected`。仅当确需 PostgreSQL 专有原语（如事务级 advisory lock、递归 CTE、复杂窗口聚合）时，方可在所属适配器封装为独立命名的参数化仓储方法并注明不可用 GORM 表达的原因。 [上下文](https://gorm.io/docs/context.html) · [事务](https://gorm.io/docs/transactions.html) · [错误](https://gorm.io/docs/error_handling.html) · [更新](https://gorm.io/docs/update.html) |

整改以正常入口和原错误合同为基线。先固定模块所有权、请求与存储边界，再逐域改动。涉及事务、并发、权限或既有数据的变更用隔离 PostgreSQL 与适用 HTTP 用例验证，按仓库 CI 执行构建、架构门禁、Go 质量及漏洞检查。进度与证据归[Plan42](content/04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md)，其中 Agent 接入由[Plan48](content/02-Agent运行时/plan/03-Agent执行链路解耦与任务恢复实施计划.md)联验。

每次运行 Backend CI 都检查全 Go 模块的构建、`golangci-lint`、`go vet` 和 `govulncheck`。日常回归覆盖框架依赖、Agent 创作路径的查询所有权和两种数据库初始化入口。单体由 `backend/db/schema.sql` 初始化，独立 Canvas 服务由 `backend/db/canvas.sql` 初始化，SQL 模块沿各自的 `\ir` 引用维护。

### NestJS 服务

NestJS 的组织基准以服务实际锁定的框架主版本和本地 CLI 为准。仓库里的多语言工程可以分别使用 Nest CLI 的 Standard mode。只有由 Nest CLI 统一管理多应用或库时，才启用其 Monorepo mode。目录名 `modules/`、`common/`、`infrastructure/` 和 `generated/` 各有项目用途，框架通过模块元数据确定依赖关系。 [官方 CLI 工作区说明](https://docs.nestjs.com/v11/cli/monorepo)

| 范围         | 可核对的规范                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 框架要求     | Agent 使用 NestJS 12，Canvas 保持 NestJS 11。两者都从根模块构建应用依赖图。`@Module()` 的 `controllers` 注册控制器，`providers` 注册依赖注入对象。`imports` 引入其他模块，`exports` 显式声明供其他模块注入的 provider。可配置模块可使用 `DynamicModule` 补充注册。 [官方模块说明](https://docs.nestjs.com/v11/modules) · [动态模块](https://docs.nestjs.com/v11/fundamentals/dynamic-modules)                                    |
| 官方组织建议 | 按功能把相关的 Controller、Service 与 Module 放在一起。Controller 处理请求、协议转换及响应，Provider 承担用例、业务规则和外部依赖。一个功能同时提供 HTTP 和 gRPC 时，控制器可以同属一个功能模块。 [控制器](https://docs.nestjs.com/v11/controllers) · [Provider](https://docs.nestjs.com/v11/providers) · [功能模块](https://docs.nestjs.com/v11/modules#feature-modules)                                                        |
| 多协议启动   | HTTP 与 gRPC 共进程时，通过 `NestFactory` 创建应用，以 `connectMicroservice()` 注册 `Transport.GRPC`，再启动微服务和 HTTP 监听。每个传输的鉴权、验证和错误映射在注册时明确配置。Hybrid 微服务默认独立于 HTTP 应用的全局配置。 [Hybrid 应用](https://docs.nestjs.com/v11/faq/hybrid-application) · [gRPC](https://docs.nestjs.com/v11/microservices/grpc) · [生命周期](https://docs.nestjs.com/v11/fundamentals/lifecycle-events) |

本仓库的 Agent 和 Canvas 在 `src/modules/<feature>/` 组织业务能力。模块使用 `<feature>.module.ts`，Controller、Service、仓储和策略就近放置。明确区分 `.controller.ts` 协议入口、`.service.ts` 用例、`.policy.ts` 规则和 `.repository.ts` 持久化。技术客户端与连接工厂归 `infrastructure/`，守卫和通用错误归 `common/`，环境与静态配置归 `config/`。按实际职责建目录，避免空模块和无职责的转导文件。

Canvas 使用本地 `pnpm exec nest generate module modules/<feature>`，核对生成文件位置和模块注册。Agent 用已有模块模板和 TypeScript 编译入口，构建还会生成 Prisma 客户端并打包 Temporal Workflow。两者的 NodeNext 相对导入均带 `.js` 后缀，CI 通过各服务的构建命令验证入口。

NestJS 源码采用仓库的 Node.js 24、pnpm、TypeScript strict 和 ESM/NodeNext 约定。TypeScript 编码以 Google TS 指南为准，使用命名导出、明确区分值与类型导入、在外部边界验证 `unknown`，格式采用 Google GTS 的 Prettier 参数。生成文件由源合同和生成命令维护。供浏览器使用的共享包入口只触达可在浏览器运行的代码，具体包导出由所属服务的边界测试校验。 [Google TypeScript 指南](https://google.github.io/styleguide/tsguide.html) · [GTS 格式配置](https://github.com/google/gts/blob/main/.prettierrc.json)

### 业务用例与状态变更

| 环节       | 实现规则                                                                                                                               | 必测行为                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 入口与授权 | HTTP、RPC 和消息入口解析协议，应用层按可信身份校验组织、项目、资源归属与操作权限。异步执行前复核实时授权。                             | 跨项目、权限撤回、版本过期均不得产生新副作用                           |
| 决策与存储 | 领域规则或 Agent 的 `*.policy.ts` 只根据输入事实判断。应用层编排，存储适配器在同一事务内校验当前版本、条件更新、保存回执及待投递事件。 | 非法转换被拒绝，竞争写入仅一个成功，事务失败不发事件                   |
| 幂等与恢复 | 按业务作用域、稳定请求标识和输入摘要去重。同键同参返回原结果，换参报冲突。提交事务后再调用外部服务。结果未知时按原标识查证。           | 重放不重复计费，丢失响应不重复执行                                     |
| 投递与确认 | 恢复任务原子领取，按任务、所属运行和领取次数限制回写。超时接管沿用原指令标识。区分已受理、已应用和已被后续版本取代。                   | 旧进程不能覆盖接管结果，迟到指令不能重开终态，缺失有效回执不得显示成功 |

## 3. 数据与契约

- 业务规则由对应后端模块维护。授权、业务校验、状态与可用操作、日期边界、结果分组、排序、筛选和分页由服务端确定，接口返回前端可直接消费的结果。前端采集输入、管理交互与请求生命周期、渲染回执。跨批追加只按服务端标识拼接回执。共享规则的变更先修改业务拥有者和接口合同。
- 按接受的设计维护 Handler/DTO 和注解，由固定版本 swag 生成规范，再由固定版本 @umijs/openapi 生成前端调用；`frontend/src/api/` 全部为生成文件，不手改，不在组件目录手写业务请求函数或维护另一套客户端。`frontend/openapi2ts.config.ts` 只声明生成配置，遵循 [@umijs/openapi 官方用法](https://github.com/chenshuai2144/openapi2typescript#usage)，不执行外部命令、切换进程目录或改写工具模板。在 `frontend/` 执行 `pnpm api:generate`：先运行 `api:schema` 将后端注解导出到忽略目录 `node_modules/.cache/openapi/swagger.json`，再运行官方 openapi2ts 和项目 Prettier。无需启动后端；生成需要 Go、Node 和已安装的前端依赖。`pnpm api:check` 独立重生成并逐文件核对、核对全部 operationId，发现手改、漏生成或额外文件即失败。
- 通用请求层为 `frontend/src/lib/request.ts`：使用 Axios 实例、原生 Axios 配置和拦截器，统一超时、幂等键、multipart 与 HTTP 错误转换，直接返回后端 payload。取消保留 Axios 的取消语义；传输层不导入 UI/认证组件，不弹窗或跳转。认证文案和会话校验位于 `components/auth/contracts.ts`。页面导入 `@/api/<标签>`，类型使用生成的 `API` 命名空间。下载传入自定义 options 时显式指定 `responseType: "blob"`；@umijs/openapi 1.14.1 原始模板只有在 options 未提供时使用 hook 默认值，不通过改写模板改变该行为。
- 后端不提供在线 Swagger 路由，不新增跟踪的 backend/docs 产物。生成合同检查与实际路由双向核对。
- 业务库与独立画布库按各自入口加载 `backend/db/schema/` 下的结构模块。CI 使用标准 PostgreSQL 18。项目出场与原文读取由 Go 和 PostgreSQL 负责。业务库在开发、CI 和部署时先用 `schema.sql` 初始化空库，再导入 `backend/db/data.sql` 的公共供应商、能力、版本化模型候选及官方计价参考。模型目录运行时读取 PostgreSQL 的固定版本快照；种子不写入连接、凭据、真实验证或已审核价目，同版本内容冲突拒绝导入。存量环境以 PostgreSQL 实际结构为准，部署前核对其与当前定义是否一致。仓库仅维护完整结构，禁止向已有业务库重放空库 SQL，禁止新增 migrations 目录或增量 SQL 文件，服务启动及运行时严禁执行任何动态 DDL，防止新实例冷启动时产生数据与结构不一致。邮箱与身份引用保护见[用户系统设计](content/05-用户与团队系统/design/01-用户系统总体设计.md#81-d6-迁移与切换)。
- Go 的业务查询与写入由表所属模块的 PostgreSQL 适配器维护。HTTP、Worker 和组合层调用所属模块的查询或命令。同一快照或原子操作需要跨域事实时，由所属模块提供投影或谓词并复用调用方的事务。
- **非必要不手写 SQL**：常规查询、分页、行锁、写入和冲突处理一律使用强类型 GORM 模型与查询链（`Model`/`Where`/`Joins`/`Create`/`Updates`/`Delete`/`clause.Locking`/`clause.OnConflict`）。仅当业务合同确实依赖 PostgreSQL 专有能力（如事务级 advisory lock、数据库时钟校验租约、递归 CTE 或复杂窗口聚合）时，方可在所属适配器内封装为独立命名的参数化方法，就近注明保障的业务约束与事务边界，并用回归测试覆盖。 [GORM 查询](https://gorm.io/docs/query.html) · [行锁与子查询](https://gorm.io/docs/advanced_query.html) · [参数化 SQL](https://gorm.io/docs/sql_builder.html)
- 浏览器请求经同站代理；服务端 `GLOWLOOM_BACKEND_ORIGIN` 不进入浏览器。凭据不进入文档、日志、前端包或提交。
- 默认本地工程验证不发起真实收费生成；fixture、协议握手或页面成功不能代替真实供应商验收。模型可用性以实际配置和适配能力为准。
- 跨服务 RPC 以 `backend/api/proto/glowloom/` 下的 .proto 文件为准，经 Buf 生成 Go 合同至 `backend/internal/gen/`，并通过 Compose `additional_contexts` 将运行时协议注入 `canvas/` 与 `agent/` 构建上下文。
- `docker-compose-env.yml` 启动 PostgreSQL、Redis、Kafka 和 Temporal 并创建共享私有网络。数据库初始化和存量核对完成后，用 `docker compose up -d --build --wait` 启动正式应用拓扑。前端经 `backend:8080` 访问业务 API，经 `canvas:4410` 转发画布实时连接。

诊断事件通过现有 Kafka 传输，由 Go 写入 log_center 并为管理端提供授权查询。参见[日志设计](content/10-管理后台与可观测/design/03-管理后台日志服务中心设计.md#log-pipeline)。项目上下文采用[关系与原文查询](content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence)，[历史执行面退役](content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#agent-project-rag-migration)另行实施，现有运行环境与 CI 尚未据此变更。

- API 生成使用上述 package.json 命令组织标准工具；其他检查使用现有工具直接命令，不新增 shell 脚本或 Makefile。

<a id="agent-protocol-standards"></a>

### Agent 协作、协议与工具

新增或修改 Agent 协作、协议、工具和 Skill 时，设计须登记**职责、官方规范及版本、SDK 及锁定版本、项目扩展、错误行为、兼容与回退**。协议版本、SDK 版本、业务能力版本各自管理。选用客户端和服务端共同支持的协议及已核对的能力。新版本经真实协议互操作验收后更新本节；在途 Run 按冻结的兼容合同恢复，并重新核验实时授权。

| 边界                       | 规范基线                                                                                                                                                                                                                                           | Glowloom 约定                                                                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 跨服务 Agent 委派          | Google 发起的 [A2A v1.0.0 官方规范](https://a2a-protocol.org/v1.0.0/specification/)                                                                                                                                                                | 首期目标为 HTTP+JSON、受控内部只读子 Agent。使用官方 Agent Card、Message、Task、Artifact 和错误模型。实施见[设计56](content/02-Agent运行时/design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-to-agent)。                                             |
| Agent 调用业务能力         | [MCP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25) 和官方 SDK                                                                                                                                                              | 当前客户端与服务端的共同基线为 2025-11-25。TypeScript 锁定 `@modelcontextprotocol/sdk@1.32.2`，Go 锁定 `github.com/modelcontextprotocol/go-sdk@v1.8.0`。[MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) 另行做双端互操作验收后采用。 |
| 同进程模型工具与子 Agent   | 仓库锁定的 `@earendil-works/pi-agent-core@1.10.0` 公开接口及模型供应商的工具调用合同。[Pi 上游实现](https://github.com/earendil-works/pi/tree/main/packages/agent) · [AI SDK 工具调用](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) | 每个 Run 一个通用主 Agent。专业角色和工具调用 Agent 按步骤委派。Pi 负责 ReAct 步进，Agent 运行时负责 Run 的控制、预算、暂停和交付。                                                                                                                             |
| Skill                      | [Agent Skills 规范](https://agentskills.io/specification)                                                                                                                                                                                          | 使用标准 `SKILL.md`，包含 YAML frontmatter 的 `name` 和 `description`，按需加载正文及其引用资源。项目字段放进 `metadata` 的 `glowloom.*` 命名空间。固定 Skill 版本和摘要，注册与交付通过已有目录和适配器。                                                      |
| Go 与 Agent 控制面、长流程 | [Protobuf 兼容规则](https://protobuf.dev/programming-guides/proto3/#updating) · [Buf 兼容检查](https://buf.build/docs/breaking/) · [Temporal TypeScript Workflow](https://docs.temporal.io/develop/typescript/workflows/basics)                    | AgentRuntime 继续沿唯一 `.proto` 合同，保持旧客户端可用并再生成 Go 和 TS 合同。Temporal 中 Workflow 保持可重放，A2A、MCP、模型及数据库 I/O 在 Activity 执行。                                                                                                   |

**A2A 实现规则**

1. 各 A2A 服务提供 Agent Card，调用方通过受控服务目录获取和校验。核对服务身份、`supportedInterfaces`、绑定、认证要求、公开能力和 Skill 版本。按 v1.0.0 实现已选绑定并发送 `A2A-Version: 1.0`，HTTP+JSON 媒体类型采用 `application/a2a+json`。卡片声明与实际支持保持一致，不支持的版本按协议返回错误。
2. 跨服务委派使用 `SendMessage`，用 `GetTask` 核对状态和产物，用 `CancelTask` 请求停止。服务声明支持流式时才启用对应操作。父 Run、步骤与远端 `taskId`、`contextId` 明确映射。终态、补充输入和待授权均按标准 Task 生命周期处理。
3. 业务约束和委派身份放入有版本的项目载荷或标准扩展。接收方验证服务身份与受限授权。织光内部接入额外要求按稳定委派标识去重，同标识同输入返回原 Task，换参拒绝。响应未知时先回查原委派。远端完成状态需结合获准产物及领域回执判定实际交付。取消后核对远端终态与已受理动作。

**MCP 与 Tools 实现规则**

[画布生图协议对照](content/02-Agent运行时/design/05-Agent意图识别与工具调用及任务编排架构设计.md#canvas-image-agent)区分 Canvas MCP 写入、只读 A2A 目标核对和业务审批。

1. 使用官方 SDK 和 Streamable HTTP。按当前基线完成 `initialize`、版本和能力协商、`notifications/initialized`，后续 HTTP 请求携带协商后的 `MCP-Protocol-Version`，有会话标识时由传输层处理。仅在协商支持工具时调用 `tools/list`、`tools/call`，支持分页和已声明的列表变化通知。跨版本实现须按对应版本的生命周期与传输规范验证。 [生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) · [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
2. Tool 由业务 owner 维护稳定名称、能力版本、说明、输入 Schema 和副作用语义。MCP 输入使用对象 Schema，缺省方言按 JSON Schema 2020-12。新建有机器消费结果或写入回执的工具声明 `outputSchema`，以 `structuredContent` 返回匹配数据。需要兼容既有消费者时保留等价文本表示，并由同一回执生成。模型适配器因供应商差异转换 Schema 时仍按 owner 合同验证。 [MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
3. JSON-RPC 层的协议错误与 Tool 执行错误分别处理。Tool 执行错误以 `isError: true` 和可安全回传的结构化信息表达。输入在模型、协议和 owner 边界分别按职责校验。结果作为数据处理，核对 Schema、授权和来源后才回注 Pi，保持模型调用 ID 与结果配对，截断参数时停止派发。
4. `read`、`write`、`billable`、角色、操作标识、修订号和账务回执属于项目业务合同。MCP annotations、Skill 与 Agent Card 描述能力，实际放行取 Run、角色、Skill、步骤能力与实时授权的交集。显式工具列表为空时保持为空。外部工具通过目录审核和固定版本接入，默认只开放经核准的只读能力。只读瞬时错误可在预算内重试，未知写入先查原回执，计费由 Go 审批与账本确认。
5. 内部 MCP 保持项目服务鉴权并由 Go 核对每次业务访问。对外或第三方 HTTP MCP 使用授权规范时，按该规范做资源元数据发现和令牌受众校验。下游凭据独立取得，访问令牌不跨服务透传，日志与 Artifact 仅保留必要引用。 [MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

**Agent 运行与评审**

- 主 Agent 持有目标、Run 状态、共享预算和最终输出。感知和记忆提供有范围的观察及快照，决策提出行动，执行返回回执。子 Agent 接收当前步骤的子目标、能力集、证据、剩余额度与取消信号。Skill 方法、模型提案和远端消息均经过当前授权策略。
- Pi 工具走锁定版本的参数校验和前后钩子。只有已核准、相互独立的只读动作可以并发。工作流挂起、重启和取消沿原 Run、步骤、委派和业务操作身份恢复。Go 领域服务负责业务事实与副作用。
- 修改设计或实现时附协议对照表，区分官方要求、项目补充与已测证据。A2A 验证任务与产物的完整生命周期、错误映射、去重和断线回查。MCP 验证协商、发现、Schema、权限和调用错误。Agent 验证工具结果配对、父子关联、取消与共享预算。涉及写入、审批或持久化的变更，再查原回执、重放和不重复生效。技术验证归设计，执行结果归对应 Plan。

## 4. 质量门禁

### 开发与检查入口

Go 版本由 `backend/go.mod` 指定。四个 Node 工程分别安装依赖，统一 Node.js 24 和各包声明的同一固定 pnpm 版本。安装用 `pnpm install --frozen-lockfile`。先构建 Canvas 再安装前端，确保本地共享包包含编译产物与类型声明。跨工程工具链一致性由 `backend/tests/deployment/toolchain_test.go` 检查。

| 操作     | Backend 目录                                          | Agent、Canvas、Frontend、Workspace 各自目录        |
| -------- | ----------------------------------------------------- | -------------------------------------------------- |
| 开发     | `go run ./cmd/glowloom`                               | `pnpm dev`                                         |
| 静态检查 | `go vet ./...` 和 CI 锁定的 `golangci-lint run ./...` | `pnpm lint`、`pnpm format:check`、`pnpm typecheck` |
| 测试     | `go test ./tests/<模块>/...`                          | `pnpm test`                                        |
| 构建     | `go build ./...`                                      | `pnpm build`                                       |

Frontend 的路由类型生成和构建要求设置 `GLOWLOOM_BACKEND_ORIGIN`，独立画布代理使用 `GLOWLOOM_CANVAS_LIVE_ORIGIN`。Workspace 的 `pnpm test` 校验编号、导航、相对链接、设计归属与状态，并与 Go 核对画布协议版本，构建后另跑 `node --test tests/markdown-standalone.test.mjs`。Next.js 使用各自的组件、MDX 和样式格式配置。

修改 `backend/api/proto/` 时，使用对应服务的 `pnpm proto:generate` 更新 TypeScript 绑定。CI 从空输出目录重建并对比整棵目录。两个服务固定相同的 ts-proto 版本，生成文件省略本机工具版本注释。Go 绑定和兼容性由 Buf 验证，前端业务 API 由 `pnpm api:check` 验证。

### 开发时如何确定代码归属

先找出谁有权改变这项事实。由该模块定义合法状态、授权条件和幂等键。入口负责校验输入，用例协调操作，仓储负责条件写入和事务。对外调用放在事务外，状态与本地持久事件一同提交，提交后再通知订阅方。超时后先按原请求查询，不能凭超时推断外部操作失败。

| 修改范围  | 需要守住的边界                                                 | 在对应目录执行                                                                            |
| --------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Backend   | 业务所有权、包依赖方向、跨模块访问                             | `go test -count=1 ./tests/boundaries`                                                     |
| Agent     | 模块依赖、驱动归属、仓储访问、工作流隔离、Run 状态转换         | `pnpm test --runTestsByPath tests/module-boundaries.test.ts tests/run-transition.test.ts` |
| Canvas    | 浏览器共享内核不依赖服务端实现，导出合同可在前端使用           | `pnpm build && node --test tests/architecture.test.mjs`                                   |
| Frontend  | 共享逻辑不反向依赖视图，组件不导入路由实现，跨服务使用公开合同 | `pnpm test --runTestsByPath tests/unit/module-boundaries.test.ts`                         |
| Workspace | 专题关联、编号、状态、链接和画布协议                           | `pnpm test`                                                                               |

涉及状态转换时，补充成功、拒绝、重复调用与竞争写入的测试。修改服务合同还要验证消费方能否读取并确认回执。隔离 PostgreSQL 用例沿用 CI 的受限角色和空库初始化步骤，禁止接入开发业务库。

### 持续集成

[CI 工作流](https://github.com/StephenQiu30/glowloom/blob/main/.github/workflows/ci.yml) 在 PR 和主分支提交上验证生产构建、公开 API 和生成客户端、会话与项目权限、PostgreSQL 角色隔离与账务幂等、Agent/Canvas 协议以及 standalone 入口。关键数据库用例必须实际通过，缺少夹具导致跳过视为门禁失败。

完整回归每日运行，也可以在同一工作流手动触发。它包含完整测试套件、全量 Go lint、格式检查及 Kafka、Temporal 和私有对象存储集成。部署与真实供应商验收独立验证。

验证范围与修改风险匹配。文档变更不需要重跑无关业务测试；UI/工程检查、隔离存储、真实邮件、实际数据库迁移和产品接受分别记录。缺少外部条件或未执行的检查不得报告通过。

Go 测试统一放在 `backend/tests/<业务模块>/`，通过模块构造函数、应用接口或真实协议入口验证行为；生产源码目录不放置 `*_test.go`。前端测试统一放在 `frontend/tests/`：单元与组件测试在 `frontend/tests/unit/`，目录与 `src/` 对齐，并通过 `@/` 导入被测模块；浏览器夹具留在 `frontend/tests/browser/`。生产源码目录不放置 `*.test.ts` 或 `*.test.tsx`。Agent、Canvas 的测试也放在所属工程的 `tests/`。CI 禁止在生产目录新增测试文件。迁移存量同包测试时保留原有断言和失败场景，通过公开入口验证，不为测试扩大生产接口。

## 5. 本地文档与交付

文档使用简短、直接的表述，只保留现行规则、必要条件与验收；重复说明改为来源链接，界面文案遵循[DESIGN 极简呈现](https://github.com/StephenQiu30/glowloom/blob/main/DESIGN.md#极简呈现)。

项目知识以标准 Markdown／Git 维护。服务根目录包含[总体架构](./ARCHITECTURE.md)及本工程规范，专题正文位于 `workspace/content/`。Workspace 直接采用官方 `create-fumadocs-app`：Next.js、Fumadocs UI（官方 Base UI 实现、Neutral 主题和 Spacious 阅读布局）、Fumadocs MDX、TypeScript strict、Tailwind、Node24／pnpm，以及 Fumadocs 内置搜索（`/api/search`）与 LLM 知识接口（`/llms.txt`、`/llms-full.txt`、`/llms.mdx`）。官方组件提供布局、侧栏、目录、代码块、相邻页与搜索，普通 .md 由官方内容源编译，旧地址通过 Next.js 原生重定向承接。只有标准 Next.js 构建与 1130 免登录入口，预渲染阅读内容；不另建静态／在线双应用，不保留自研构建、认证、PG 协作、执行桥、任务运行器或 TTS。规则见[设计45](content/04-Go核心服务/design/05-Workspace官方Fumadocs设计.md)，运行见[服务说明](https://github.com/StephenQiu30/glowloom/blob/main/workspace/README.md)，当前进度与验证边界见 BACKLOG。

知识文档按分类使用唯一的 `NN-名称` 文件编号，Fumadocs 从文件名同步侧栏、页面与搜索标题；已有编号空缺和稳定 ID 保留。COS 等基础设施配置归 `workspace/content/05-运维与治理/`，工具安装设置与临时过程文档不纳入知识库。维护规则见[编写规范](./content/12-文档模板/05-编写规范.md)。

需求、设计、PRD、Plan、长期调研和模板继续各自保留独立文件与导航。原始需求、确认、文件名及稳定 ID 不因整理而删除或覆盖；引用修复不得改变业务含义。技术合同、产品范围和实施步骤各有唯一维护位置，当前调度只在 BACKLOG。仓库根 AGENTS、DESIGN 和各工程 README 继续各自维护，知识站通过链接引用。知识正文不添加脚本、测试、依赖或构建产物；本机编辑器配置和第三方版权不随整理覆盖或删除。

提交遵循 AGENTS；只包含本任务，报告检查结果、未决项与工作区状态。未经用户要求不提交、推送或发布，不改外部任务系统状态。

<a id="page-recovery"></a>

### 浏览器业务恢复

2026-10-24 确认的规则适用于草稿、创建、复制、试运行和配置命令。未决请求只在当前页面内存按身份和范围隔离，重试保留原命令与版本。切换身份时释放私有内容并阻止迟到回调。禁止回读或上传旧 IndexedDB、localStorage、sessionStorage 业务数据。刷新或关闭后从服务端核对已接受事实，跨页通过身份通知重新查询。验证见[计划19](content/03-Canvas画布服务/plan/05-画布Yjs协作编辑实施计划.md)。
