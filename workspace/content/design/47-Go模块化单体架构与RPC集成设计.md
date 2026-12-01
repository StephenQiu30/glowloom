# Go 模块化单体架构与 RPC 集成设计

状态：已确认方向（RPC 方案 A 与保留 Kafka 已由 `SRC-GO-MONO-02` 确认）。唯一需求来源：[需求32：Go模块化单体架构改造需求](../requirement/32-Go模块化单体架构改造需求.md#src-go-mono-01)。本设计自 2026-11-25 起替代原 Go 微服务拆分设计（已清理删除，历史见 Git）；实施进度与调度仍只在 [BACKLOG](../../../BACKLOG.md) 维护。

## 1. 设计目标、约束与对应规格

需求来源为 [需求32](../requirement/32-Go模块化单体架构改造需求.md)。

### 1. 摘要

当前项目在现阶段业务体量与团队规模下，将 Go 后端拆分为多个微服务（独立 Gateway、Creation 计算服务、Media 计算服务、四域写入权拆分与跨服务分布式围栏）带来了显著的部署、协议与一致性复杂度，属于过度设计。本设计将 Go 业务后端收敛为**遵循 Google Go 规范的模块化单体（Modular Monolith）**：

- **单一 Go 进程与二进制**：回收独立 `gateway`、`creation`、`media`、`worker`、`relay` 容器与进程，由单一 `glowloom` 单体进程统一承载公开 HTTP/SSE/WebSocket API、后台任务处理与本地媒体/文档计算。
- **本地 ACID 事务替代分布式围栏**：移除跨 Go 服务的 `WriterFence`、17 个 Go 内部微服务 `.proto` 及四套受限业务 DB 角色拆分，跨模块不变量回归单一 PostgreSQL 数据库的本地事务与行锁。
- **Go ↔ Canvas / Agent 升级为强类型 RPC**：保留 `canvas/`（Yjs）与 `agent/`（目标内核 Pi）两个独立 Node.js 运行时，使用 **Buf + Protobuf + gRPC** 统一跨语言远程调用（含服务端流式替代内部 SSE），消除脆弱的双向内部 OpenAPI 胶水。
- **不重复造轮子**：全面清点并替换自研基础设施与已归档依赖（移除归档的 `google/wire`，引入 `errgroup`/`semaphore`、Buf 工具链，评估以 **River** 事务队列替代自研 `taskruntime` + Outbox/Relay），保持工程简洁、稳定、可维护。

### 2. 参与者

| 参与者                | 职责                                                           |
| --------------------- | -------------------------------------------------------------- |
| 项目所有者            | 确认单体收敛范围、RPC 协议选型、开源组件替换及分阶段实施授权   |
| Go 后端维护者         | 按 Google Go 规范收敛目录与显式装配，回收微服务代码与分布式围栏 |
| Agent / Canvas 维护者 | 接入 Protobuf/gRPC 服务端与客户端，保持既有业务语义与测试通过  |
| 前端维护者            | 验证公开 `/api` 契约、SSE、WebSocket 及生成客户端零破坏        |
| 运维 / 数据库管理员   | 核对精简后的 Compose 拓扑与 `backend/db/schema.sql` 离线变更   |

### 3. 背景

#### 3.1 当前架构冗余事实

基于对当前仓库（`docker-compose.yml`、`backend/`、`canvas/`、`agent/`）的核查，现状存在以下高成本冗余：

| 现状痛点                 | 实际源码与配置位置                                                               | 冗余表现                                                                     |
| ------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Go 进程与容器过度拆分    | `docker-compose.yml`（`gateway`、`backend`、`worker`、`relay`、`creation`、`media`） | 同一 Go 仓库拆出 6 个 Go 容器，引入额外健康检查链、内网跳数、mTLS 与多套令牌 |
| 进程内计算被强行网络化   | `backend/creation/main.go`（TXT/DOCX 提取）、`backend/media/main.go`（FFmpeg）   | 纯本地计算被包装成双向 gRPC 字节流与独立 tmpfs 容器，增加内存拷贝与故障面    |
| 分布式围栏替代本地事务   | `backend/internal/platform/writefence/`、`backend/api/proto/glowloom/*`（17 份） | 在单库 PostgreSQL 上手写四 writer 协调、epoch 围栏、跨 RPC 恢复与四套 RLS    |
| 自研轮子与归档工具并存   | `google/wire`（已归档）、自研 `taskruntime`、自研 `outbox` + Kafka `relay`       | 维护成本高；自研任务租约与 Outbox/Relay 远重于当前单体需求                   |
| Go ↔ Node 内部通信脆弱   | `agent/` 双向 OpenAPI（`oapi-codegen` + `@umijs/openapi`）、`canvas/` 裸 JSON HTTP | Yjs 二进制被迫 Base64+JSON 传输；Agent 内部契约需维护两套 OpenAPI 生成链     |

#### 3.2 不可绕过的约束

1. **Google Go 规范**：所有 Go 代码继续遵循 [AGENTS](../../../AGENTS.md) 中的 Google Go Style Guide / Decisions / Best Practices 与 `adapter → application → domain` 单向依赖。
2. **唯一数据库规范**：`backend/db/schema.sql` 仍是唯一结构规范，`backend/db/data.sql` 是唯一公共种子；严禁 `migrations/` 目录、自动迁移框架与运行时 DDL。
3. **前端与公共合同不变**：浏览器仍经前端同站代理访问 `/api`、SSE 与 WebSocket；公共 OpenAPI 继续沿用 `swag` → `@umijs/openapi` 生成 `frontend/src/api/`。
4. **独立 Node 运行时保留**：`canvas/`（Yjs 协作核心与共享编辑器）与 `agent/`（Pi Agent 服务）的语言与状态所有权不变，Go 不重写 Yjs 或 Pi，不监督 Node 进程。

### 4. 目标

#### 4.1 设计目标

- 将 Go 后端收敛为单一可执行程序、单一容器镜像与单一 `go.mod`，内部以高内聚业务模块隔离职责。
- 彻底清理 Go 内部微服务拆分产生的冗余入口、代理、计算 RPC、分布式围栏与 17 份内部微服务 proto。
- 建立清晰、强类型、支持流式的 Go ↔ Canvas 与 Go ↔ Agent RPC 协议（基于 Buf + Protobuf + gRPC）。
- 用成熟稳定的开源组件替代自研基础设施与已归档工具，降低代码量与运维复杂度。

#### 4.2 非目标

- 不将 `canvas/`、`agent/` 或 `workspace/` 重写为 Go。
- 不改变既有产品功能范围、页面交互（[DESIGN](../../../DESIGN.md)）或前端公开 `/api` 语义。
- 不在本次文档阶段直接修改源码、数据库结构或执行线上部署。

### 6. 价值

- **部署大幅简化**：应用容器从 10 个缩减至 5 个（`frontend`、`backend`、`canvas`、`agent`、`workspace`），显著降低内存占用与启动排障成本。
- **一致性大幅增强**：回归 PostgreSQL 单库 ACID 事务，消除分布式围栏、跨 RPC 丢 ACK 恢复与四套受限角色维护负担。
- **跨语言通信更健壮**：Go 与 Canvas/Agent 共享唯一 `.proto` 契约源，编译期校验接口一致性，天然具备超时、取消、流式与二进制传输能力。
- **研发效率提升**：减少自研基础设施维护，开发者聚焦核心创作、画布、AI 网关与 Agent 业务。

## 2. 关键场景与流程

### 5. 使用场景

| 场景                 | 触发与路径                                          | 必须保持的结果                                                  |
| -------------------- | --------------------------------------------------- | --------------------------------------------------------------- |
| 前端常规 API 与流式  | 浏览器 → Frontend 同站代理 → Go 单体（HTTP/SSE/WS） | 少一跳 Gateway 转发；鉴权、Cookie、CSRF、幂等与流式背压完全一致 |
| 跨模块强一致业务写入 | 报价确认、项目创建、账号撤权、素材上传与引用保护    | 同一 PostgreSQL 本地事务完成，不再需要跨服务围栏与两阶段协调    |
| 画布协作候选计算     | Go 单体（WS 收到编辑）→ gRPC → Canvas 运行时        | Yjs 二进制通过 Protobuf `bytes` 零 Base64 传递，支持 deadline   |
| 创作 Agent 执行与流式 | Go 单体 ↔ 双向 gRPC ↔ Agent 运行时                  | 强类型会话/控制/业务工具调用，服务端流式替代内部 HTTP SSE       |
| 后台异步任务处理     | 文档导入、媒体规范化、模型出站、邮件发送            | 单体内有界并发执行，事务型入队保证“业务写成功则任务必可见”      |

## 3. 备选方案与取舍

用户确认采用标准 gRPC＋Protobuf＋Buf，并保留 Kafka 用于异步事件。组件候选、兼容和取舍见下文。

### 7.5 不重复造轮子：开源稳定组件库与工具集选型

本节遵循“优先成熟稳定、社区活跃、与现有栈契合的开源组件，杜绝自研轮子与重复框架”原则：

| 能力领域         | 当前自研 / 冗余实现                                   | 推荐开源稳定组件与工具集                                                   | 选型理由与取舍                                                         |
| ---------------- | ----------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **依赖注入**     | `github.com/google/wire`（已于 2025-08-25 归档）      | **纯 Go 显式构造函数装配**                                                 | 符合 Google Go 规范，零生成代码、编译期类型安全、无归档维护风险         |
| **异步事件解耦** | 独立 Kafka `relay` 容器 + 跨服务四域 Outbox 表                                 | **已确认保留 Kafka（`twmb/franz-go`）**，收归单体进程内 `errgroup` 后台协程投递与消费 | 保留高吞吐异步解耦与削峰能力，同时去除独立 `relay` 容器与跨服务多角色 Outbox 复杂度 |
| **后台任务队列** | 自研 `taskruntime`（PG 租约/心跳/抢占/重试）                                   | **建议：River**（`github.com/riverqueue/river`, Apache-2.0, 基于 `pgx/v5`）            | 与业务共享同一 PostgreSQL 事务 `InsertTx`，开箱提供幂等唯一键、退避重试、并发控制与优雅停机，替代自研调度轮子（与 Kafka 分工互补：River 管可靠后台作业，Kafka 管领域事件解耦） |
| **跨服务 RPC**   | 17 份内部微服务 proto + Agent 双向 OpenAPI + Canvas JSON HTTP | **Buf CLI** + **gRPC-Go** + **`@grpc/grpc-js`** + **`@grpc/proto-loader`** | 单一 `.proto` 生成 Go 桩代码，Node 直接加载协议，支持流式与二进制 |
| **HTTP 框架**    | `gin` + 自研独立 `gateway` 反向代理                   | 保留 **`gin`** + 标准 **`net/http.Server`** + **`swag`**（移除 `gateway`） | 保留现有 Handler 与前端 `openapi2ts` 生成链，零前端破坏                 |
| **数据库访问**   | `gorm` + `pgx/v5`（四角色 RLS + 分布式围栏表）        | 保留 **`gorm` / `pgx/v5`** + 唯一 **`schema.sql`**                         | 回归单库本地事务，不引入自动迁移框架，避免全量重写数据访问层           |
| **并发与限流**   | 手写 goroutine / WaitGroup / 简单通道控制             | **`golang.org/x/sync/errgroup`**、**`semaphore`**、**`golang.org/x/time/rate`** | Go 官方扩展库，彻底收敛 goroutine 生命周期与 FFmpeg/文档解析并发上限   |
| **重试与熔断**   | 零散手写重试逻辑                                      | **`github.com/cenkalti/backoff/v5`**（已在 `go.mod`）、按需 **`sony/gobreaker`** | 统一外部 AI 供应商与 RPC 的有界指数退避与过载保护                      |
| **日志与观测**   | `go.uber.org/zap` + OpenTelemetry                     | 保留 **`zap`**（或逐步对齐标准库 **`log/slog`**）+ 官方 **`OpenTelemetry`**（补齐 `otelgrpc`） | 统一 HTTP、gRPC、DB、队列全链路 Trace 与结构化日志                     |
| **对象存储**     | `tencentyun/cos-go-sdk-v5`                            | 保留官方 SDK                                                               | 稳定直连，无须额外抽象                                                 |
| **缓存与锁**     | `redis/go-redis/v9`                                   | 保留官方客户端                                                             | 仅用于缓存、限流与短期协调，不替代 PG 业务权威                         |
| **WebSocket**    | `github.com/coder/websocket`                          | 保留                                                                       | 现代标准库风格、支持 Context 与并发安全                                |
| **校验与测试**   | `validator/v10`、`testify`、`golangci-lint`、`govulncheck` | 保留并统一由 CI 固定版本执行                                               | 保障 Google Go 编码质量与依赖安全                                      |

> [!NOTE]
> **Kafka 与后台任务队列的分工（已确认）**：按 `SRC-GO-MONO-02` 确认保留 Kafka 作为异步事件解耦能力（使用现有成熟 Go 客户端 `twmb/franz-go`），事件投递/消费作为单体内部受 `errgroup` 管理的协程运行，不再维护独立 `relay` 容器；长耗时的后台作业（文档导入、媒体处理、模型轮询等）由事务型任务队列（建议 River）承担，职责清晰且不重复造轮子。

## 4. 详细设计

### 7. 方案

#### 7.1 目标拓扑与职责划分

```mermaid
flowchart LR
  Browser[浏览器] <-->|HTTP / SSE / WS| FE[Frontend<br/>Next.js :1122]
  FE <-->|同站代理 HTTP / SSE / WS| BE[Glowloom Backend<br/>Go 模块化单体 :1123]

  subgraph Go 单体进程内高内聚模块
    BE --- M_ID[identity 身份与账号]
    BE --- M_CR[creation 项目/画布/剧本/主体]
    BE --- M_MD[media 上传/资产/FFmpeg]
    BE --- M_EX[execution 报价/目录/账务/AI出站]
    BE --- M_AG[agent 业务授权与工具适配]
  end

  BE <-->|本地 ACID 事务 / 队列| PG[(PostgreSQL)]
  BE <-->|项目向量写入与检索| MV[(Milvus)]
  BE <-->|异步事件解耦| KF[(Kafka)]
  BE <-->|缓存 / 限流 / 短期状态| RD[(Redis)]
  BE <-->|对象读写| COS[(对象存储 COS)]

  BE <-->|gRPC + Protobuf| Canvas[Canvas Runtime<br/>Node.js / Fastify / Yjs · gRPC :4402]
  BE <-->|双向 gRPC + Server Stream| Agent[Agent Runtime<br/>Node.js / Pi · gRPC :4402]
  Agent <-->|独立 agent schema| PG
```

| 服务        | 技术栈                 | 唯一职责                                                     | 通信方式                           |
| ----------- | ---------------------- | ------------------------------------------------------------ | ---------------------------------- |
| `frontend`  | Next.js / React / TS   | 界面呈现、同站代理、消费 `@glowloom/canvas` 公开协作内核子路径           | 对外 HTTP/WS/SSE；对内直连 `backend` |
| `backend`   | Go 模块化单体          | 全部核心业务权威、认证授权、计费、媒体/文档处理、后台任务    | 对外 HTTP/SSE/WS；对 `canvas`/`agent` 走 gRPC |
| `canvas`    | Node.js / Fastify / Yjs | 无状态 Yjs 候选合并与投影计算（无 DB 访问） | gRPC `:4402`，探针与内部兼容 HTTP `:4400` |
| `agent`     | Node.js / Pi / Temporal | Agent 会话、规划与恢复执行（独立 `agent` schema），旧 Mastra 运行沿原路径收尾 | gRPC `:4402`、内部 MCP 与模型网关，HTTP 探针 `:4401` |
| `workspace` | Next.js / Fumadocs     | 项目知识库阅读与搜索（`:1130`）                              | 独立静态/预渲染站点                |

#### 7.2 清理的微服务冗余清单

实施改造时，以下微服务过渡产物将按阶段有序移除（不保留兼容双轨或空壳目录）：

1. **独立网关层**：移除 `backend/gateway/`（`main.go`、`app/`、`proxy/`、`Dockerfile`）及 Compose 中的 `gateway` 服务；`backend` 直接监听公开端口 `1123`（容器内 `8080`），前端 `GLOWLOOM_BACKEND_ORIGIN` 直指 `http://backend:18080`。
2. **独立 Go 计算微服务**：
   - 移除 `backend/creation/main.go`、`creation/app/`、`creation/Dockerfile` 及 Compose `creation` 服务；TXT/DOCX 提取直接由进程内 `creation/document` 包调用，配 `semaphore.Weighted` 控制并发上限。
   - 移除 `backend/media/main.go`、`media/app/`、`media/Dockerfile` 及 Compose `media` 服务；WebM→H264 MP4 规范化由进程内 `media/processing` 调用本地 FFmpeg，配 `semaphore.Weighted` 与受控临时目录。
3. **Go 内部微服务协议与分布式围栏**：
   - 移除 `backend/api/proto/glowloom/{coordination,creation,execution,identity,media}/` 下全部 17 份 Go-to-Go 微服务 `.proto` 及对应 `backend/internal/contract/gen/` 生成物。
   - 移除 `backend/internal/platform/writefence/`、`backend/internal/platform/artifactrpc/` 及跨服务四 writer 协调代码。
   - 收敛数据库运行角色：单体回归统一受控应用角色（仍禁止 DDL 权限，保留 `agent` 独立受限角色），清理 `schema.sql` 中仅为四域微服务拆分的跨服务围栏表与四角色 RLS（离线更新 `schema.sql`，遵循无运行时 DDL 规范）。
4. **独立角色容器**：Compose 中移除独立的 `worker`、`relay` 服务容器；单体默认以完整模式启动（内置 HTTP Server + 内部 gRPC Server + 后台任务 Worker），保留显式运维子命令（如 `identity`、`storage`、`partitions ensure`）。

#### 7.3 遵循 Google Go 规范的模块化单体目录结构

遵循 [Google Go Style Guide](https://google.github.io/styleguide/go/guide)、[Style Decisions](https://google.github.io/styleguide/go/decisions) 与 [Go Modules Layout](https://go.dev/doc/modules/layout) 的核心原则：**清晰、简单、高内聚、消费方定义小接口、显式装配、不过度分层**。

```text
backend/
  go.mod / go.sum
  Dockerfile                        # 唯一 Go 单体镜像（含运行时所需 FFmpeg）
  buf.yaml / buf.gen.yaml           # Buf 协议检查与多语言（Go + TS）生成配置
  api/
    proto/glowloom/
      canvas/runtime.proto          # Go -> Canvas RPC 契约
      agent/runtime.proto           # Go -> Agent RPC 契约（含 Server Streaming）
      agent/business.proto          # Agent -> Go RPC 契约
  cmd/
    glowloom/
      main.go                       # 唯一薄入口：解析参数、加载配置、信号处理、启动 App
  internal/
    app/                            # 单体组合根：纯 Go 显式构造函数装配（移除 Wire）
      app.go                        # 统一生命周期（errgroup 管理 HTTP / gRPC / Worker）
      router.go                     # Gin 路由注册与中间件
      grpc_server.go                # 供 Agent 回调的内部 gRPC Server 装配
    platform/                       # 薄基础设施封装（仅包装开源稳定库，不含业务规则）
      config/                       # 强类型环境变量配置
      db/                           # PostgreSQL (pgx/GORM) 连接池
      redis/                        # Redis 连接
      storage/                      # 腾讯 COS 对象存储客户端
      queue/                        # River 事务任务队列装配（待确认）
      telemetry/                    # zap/slog + OpenTelemetry (HTTP/gRPC/DB)
      rpcauth/                      # gRPC 内部服务令牌与 TLS 拦截器
    gen/                            # Buf 生成的 Go Protobuf/gRPC 代码（唯一生成目录）
    identity/                       # 账号、认证、会话、平台权限、邮件
      domain/ application/ adapter/
    creation/                       # 空间、团队、项目、画布、剧本、设定、主体、提示词、文档提取
      workspace/ canvas/ script/ bible/ subject/ prompt/ document/
    media/                          # 上传、资产、引用保护、媒体工具、FFmpeg 规范化
      domain/ application/ adapter/ processing/ mediatool/
    execution/                      # 报价、AI 统一网关、模型目录、计费钱包、执行任务
      operation/ catalog/ billing/ gateway/
    agent/                          # Go 侧 Agent 业务授权、工具执行与 gRPC 客户端/服务端适配
      domain/ application/ adapter/
    analytics/                      # 创作与经营分析读模型
    audit/                          # 审计记录
  db/
    schema.sql                      # 唯一 PostgreSQL 结构规范
    data.sql                        # 唯一公共种子数据
  tests/                            # 集中测试（单元、集成、边界门禁）
```

Google Go 关键工程落地点：

1. **目录私有性由工具链强制**：所有业务包迁入 `backend/internal/`（保留集中 `backend/tests/` 处于 `backend/` 子树内，因此 Go 工具链天然允许 `backend/tests` 导入 `backend/internal/...`，同时杜绝仓外误依赖）。
2. **严格单向依赖**：业务模块内部维持 `adapter → application → domain`，`domain` 零外部框架依赖（不导入 Gin、GORM、Protobuf 生成物）。跨模块的服务调用和状态访问通过消费方的小接口在 `internal/app` 装配，事务内调用通过明确端口协作。纯领域类型和不可变的版本化规则可以单向引用，禁止循环导入。
3. **显式装配替代 Wire**：`github.com/google/wire` 已于 2025-08-25 官方归档，单体组合根改为清晰的纯 Go 构造函数装配，按领域拆分为 `wireIdentity`、`wireCreation`、`wireMedia`、`wireExecution`、`wireAgent` 等模块装配函数，可读性更高且零代码生成负担。
4. **并发与生命周期收敛**：进程内 HTTP Server、内部 gRPC Server、后台 Worker 全部由 `golang.org/x/sync/errgroup` + `signal.NotifyContext` 统一管理所有权、取消信号与优雅停机超时，禁止失控野 goroutine。
5. **错误与上下文**：错误显式包装（`fmt.Errorf("...: %w", err)`）保留 `errors.Is`/`errors.As` 判定链；`context.Context` 贯穿 HTTP/gRPC/DB/Worker 全链路，不存入结构体字段。

Operation 写入报价快照时，在同一事务内通过 Workspace 校验项目状态和当前范围。授权成功后，Workspace 取得的项目写锁保持到事务结束，覆盖报价批次、操作和冻结输入的写入。

Media Tool 通过 Media 授权端口取得同一类项目写锁，覆盖导出和深度任务的创建、重试、项目并发配额检查及入队。源画布和原件仍由各自领域验证。

Canvas 持有保存的报价来源读取、文档共享锁、节点解码和批量引用解析。旧版 Operation 的生成、批量及分镜报价以及 AI 网关的分镜报价通过装配取得来源事实。报价要求精确文档版本，分镜确认允许其它镜头引起文档版本更新，所选镜头的身份和内容版本须匹配。模型、报价输入比对和计费规则由消费方负责。

编辑器的生成输入快照包含 Canvas 从锁定节点读取的内容版本。Operation 将该版本写入提交回执，用作结果目标。AI 网关确认继续比较冻结草稿。常规报价使用请求输入，Canvas 在语句快照内校验项目、画布、节点与修订的来源关系。

Prompt 维护 v1 模板允许的操作、生成能力、纲要选项和编译策略。选择检查、冻结模板和 Operation 的报价回执共用该规则。编译进程在一次报价内使用同一份模板基线核对身份、定制内容与最终提示词。Operation 绑定报价请求和回执摘要，历史回执继续按 v1 规则校验其原模板 ID。AI 网关在原授权事务中只提交模板编译实际消费的事实。

Catalog 在调用方的报价事务中读取模型和价格。旧版目录、编辑器选模、普通报价与确认共用生效版本规则。托管模型采用启用发布绑定的模型版本和销售价，旧适配器采用当前模型版本和生效时点的价格。各入口继续按自己的条件检查区域、模式和凭据。项目默认优先于平台默认。管理试用读取指定的草稿或活动发布，在锁定该发布时一并取得模型身份和价格。Operation 持有项目授权、冻结报价、确认结果及存量路由事实。

存量 Operation 的新报价由 Catalog 在原事务中锁定模型和供应商，匹配当前发布的模型与售价版本。Catalog 根据是否指定上游端点决定能否使用路由池。Operation 先写发布绑定，外键取得发布行锁后，再通过 Catalog 读取最新已提交的池版本。Catalog 与管理查询共用最新版本的读取规则。Agent 报价固定发布。发布绑定和池版本随报价一同提交。

存量 Operation 确认读取历史发布与路由池版本，再由 Catalog 按绑定事实判断是否还可执行。已绑定路由池的报价使用原池版本。仅调整售价后退役的发布仍需匹配原采购合同及当前验证凭据。试用在原事务中由 Identity 锁定活动管理员，再由 Catalog 读取指定发布、试用采购上限和凭据。Operation 保持冻结绑定、计费和确认回执。

存量执行快照先由 Operation 在事务内核对当前 worker 权限。对非终态操作，Billing 使用与结算共用的冻结命令和锁款读法判断能否继续。Catalog 按快照保存的模型和售价版本读取供应商规格与计价单位，归档或较新草稿不改变历史版本。Operation 保留操作、输入输出及回执身份。上传和复用继续按各自的模型读取规则处理。

Workspace 向 Canvas 提供主画布 ID、项目名称、所有者名称和归档事实。Canvas 结合当前写权限和图的可写性选择只读原因。请求与 Agent 分别沿各自的身份和空间授权读取此投影。

Operation 解析并校验旧版私有图片回执，绑定持久操作、输出序号、项目、类型、长度和摘要。Media 从注入接口取得这些事实，首次导入按固定存储路由读取暂存图片，重放核对已入库的原件和派生件。

Operation 持有生成素材所用的确认人、操作状态及输出记录。普通入库要求确认人仍拥有项目权限。终态补交复核原请求、原调度和结算，并与输出写入共用可补交状态规则。Media 使用同一事务调用 Operation 的读取和写入，先锁源操作，再锁审核涉及的输出和素材。素材、派生件、对象位置与输出一并提交，重放仍优先返回已有且一致的结果。普通链接与私有回执共用固定存储路由。

终态补交开始时，Operation 从锁定的源操作取得原派发身份。Media 的每个读写事务重新调用已绑定的补交校验，取得已授权且锁定的项目事实。写入、审核及完成复用此事实，普通入库继续由当前确认人权限和 `ingesting` 状态决定。

托管产物从一次读取的成功回执取得序号、大小、媒体类型和摘要。终态补交先对照私有清单验证该回执。下载按这些固定事实核对暂存对象和字节。Media 的暂存入库、候选重放和最终归档均核对同一份产物事实。归档完成同时要求序号完整、原件位置已接受、审核通过及必要的派生件可用。

Operation 持有交付序列、供应商清单与原始复用关系，通过事务绑定的 Media 读取器批量取得资产事实。Media 判定审核和物理位置可读性，保留历史未绑定位置及跳过审核的复用合同。报价按历史顺序查找最新可复用结果。确认和复制时锁定资产及已绑定位置，直到外层事务结束。

Operation 的 Canvas 报价在写入复用外键前持有项目计费准入锁。批量确认的准备、写入和回滚后过期处理先校验项目权限及批次报价状态，再持项目准入锁检查子项与复用来源。确认仍锁定来源操作，防止确认期间通过外键追加来源输出。

公开任务详情、恢复请求和控制派送各读取一次账务及交付证据。终态原件资格使用该次付款结论，并核对原派发及输出审核。恢复写入仍在各自事务中核验申请权限，锁定源操作并重新检查原派发和账务。恢复已可交付任务只记请求回执。

公开任务详情在同一授权快照读取输出序列及 Media 素材事实，供候选展示、交付校验与字幕准入共用。候选保留本项目素材类型和输出审核状态，素材下载仍由 Media 按可读性授权。

AI 网关的正式产物详情、作品发布和公开签名都由 Media 校验固定项目、原请求、资产类型、摘要及绑定位置。发布在提交前锁定正式输出及 Media 事实。作品读取在签名前后分别取得公开作品和 Media 的快照。

AI 网关报价冻结及供应商派发从 Media 取得同事务锁定的输入原件。普通引用限定当前项目，主体素材先由主体模块核验固定绑定。Media 要求原件位置已接受且键、摘要和大小与资产一致，并核对资产状态、审核和真实人物限制。网关保留引用版本、模型计量与签名合同。

Workspace 维护项目默认模型的持久映射及修订。设置读取和报价从同一查询取得映射，设置写入沿用 Workspace 的项目权限和修订条件。AI 网关在写事务校验可用模型，保存命令回执和审计，并继续读取历史回执。

Workspace 持有创作空间的活跃项目和历史可读项目判定。网关校验会话或 Worker 凭证后，在原事务锁定项目。归档项目保留历史只读访问。个人历史列表沿用 Workspace 的同一可读项目条件，在排序和分页前筛选。

Evidence 在现有事务中读取与配置语义策略，管理索引的清理、版本启用和扫描游标。操作员停用与项目归档清理共用项目向量删除。项目归档保留策略代次、预算和下次扫描，恢复后可按原回执重建。运维状态读取与运行时共用可用模型关联和索引就绪判定。AI 网关负责操作员准入、预算核验、供应商调用和任务编排。

每次证据扫描在任务围栏内一次锁定项目和有效策略代次，据此选择活跃索引或归档清理。项目恢复与清理通过项目锁协调，失效代次结束扫描，归档的有效代次保留下次扫描。

Media Tool 提供[深度引用的清理判定](08-文件上传服务调研与架构设计.md#720-与现有对象的关系)，Media 负责存储锁、位置状态和清理流程。Go 域依赖门禁禁止任何环路。

#### 7.4 Go 单体与 Canvas / Agent 的 RPC 集成设计

##### 7.4.1 RPC 协议与工具链选型（已确认：方案 A）

已由 [SRC-GO-MONO-02](../requirement/32-Go模块化单体架构改造需求.md#src-go-mono-02) 确认采用 **方案 A（标准 gRPC + Protobuf + Buf）**：

- **Go 侧**：复用仓库已有的 `google.golang.org/grpc` + `google.golang.org/protobuf` + 官方 `otelgrpc` 拦截器。
- **Node.js 侧**使用 `@grpc/grpc-js` 与 `@grpc/proto-loader` 读取同一份 Protobuf 定义，服务入口以显式构造函数装配。
- **原生优势**：原生 HTTP/2 服务端流式（`StreamRunEvents`）、Protobuf 原生 `bytes` 传输 Yjs 二进制、内置 deadline 与取消传播，配套 `grpcurl` 与 Buf 工具链。

**统一契约生成链（Buf）**

- 唯一的 `buf.yaml` 与 `buf.gen.yaml` 位于 `backend/`。`buf generate` 生成 Go 服务端和客户端桩代码至 `backend/internal/gen/`。
- Node 服务读取部署包内的 `runtime.proto`。修改协议时核对 `buf lint`、兼容性和 Go 生成物。
- 对外前端保留 `swag` → `@umijs/openapi` 生成链。

##### 7.4.2 Go ↔ Canvas RPC 合同（`glowloom.canvas.CanvasRuntime`）

通过 `backend/api/proto/glowloom/canvas/runtime.proto` 维护 `Initialize`、`Prepare`、`Rename`、`Commands` 与 `CheckHealth`。计算请求的 `payload_json` 承载候选参数，`Prepare` 支持单独的 `update_bytes`。计算响应由 `payload_json`、错误代码和确定性标志组成。请求和响应字段以 Protobuf 定义为准。

Compose 使用 Canvas gRPC `:4402`。Fastify 通过 `:4400` 提供 HTTP 健康检查及已使用的内部 JSON 兼容路由。计算调用共享 Bearer 校验和并发门禁。兼容接口停用以调用方和部署核验为前置条件。画布运行实现见[协作编辑设计](17-画布Yjs协作编辑设计.md)。

##### 7.4.3 Go ↔ Agent 双向 RPC 合同

Go 调 Agent 的 gRPC 入口和 `StreamRunEvents` 契约，以及 Agent 调 Go 使用的 gRPC、MCP 和模型网关，由 [Agent 运行设计](48-Agent服务Pi架构与技术选型设计.md#73-跨服务协议设计已确认方向字段细化为设计建议)维护。浏览器继续使用对外 HTTP 与 SSE。

#### 7.6 精简后的部署与开发拓扑

- `docker-compose.yml` 应用服务收敛为 5 个：
  1. `frontend`（Next.js，宿主 `127.0.0.1:1122`，直连 `http://backend:18080`）
  2. `backend`（Go 单体，公开 HTTP 宿主 `127.0.0.1:1123 -> 18080`，Agent 内部协议按设计48部署）
  3. `canvas`（Node.js Yjs 运行时，内网 gRPC `4402`，HTTP `4400`）
  4. `agent`（Node.js Pi 运行时与 Temporal 客户端，内网 gRPC `4402`，HTTP 探针 `4401`）
  5. `workspace`（Fumadocs 知识库，宿主 `127.0.0.1:1130`）
- 移除 `gateway`、`creation`、`media`、`worker`、`relay` 五个冗余容器及其专属环境变量（`GLOWLOOM_GATEWAY_*`、`GLOWLOOM_CREATION_EXTRACTION_*`、`GLOWLOOM_MEDIA_NORMALIZATION_*`）。

## 5. 异常、风险与恢复

切换前清点在途任务，失败时逐阶段回退；复验授权、报价、项目与素材的本地事务不变量。

## 6. 技术验证

按 FR-GOMO 和 NFR-GOMO 验证单体入口、依赖方向、真实 RPC、生成链及事务回归。 产品验收见 [PRD33](../prd/33-Go模块化单体架构改造.md)，步骤及实际证据见 [Plan42](../plan/42-Go模块化单体架构改造执行计划.md)。

### 8. 实施与验收

#### 8.1 分阶段演进门禁

| 门禁             | 必须证明的条件                                                                      | 对应需求验收 |
| ---------------- | ----------------------------------------------------------------------------------- | ------------ |
| G-GOMO-01 文档   | 需求32 → 设计47 → PRD33 → Plan42 及导航完整贯通，旧微服务文档明确标注替代且保留历史 | AC-GOMO-01   |
| G-GOMO-02 单体收敛 | `gateway`、`creation`、`media` 独立入口与容器移除；全后端单一二进制构建与启动通过   | AC-GOMO-02   |
| G-GOMO-03 事务回归 | `writefence` 与 17 份内部微服务 proto 移除；报价、撤权、上传引用回归本地 PG 事务    | AC-GOMO-05   |
| G-GOMO-04 RPC 集成 | Buf 生成链在 CI 通过；Go ↔ Canvas 与 Go ↔ Agent 均经真实 gRPC 与流式测试验收        | AC-GOMO-03   |
| G-GOMO-05 规范门禁 | `gofmt`、`go vet`、`golangci-lint`、`go test -race`、`govulncheck` 与前端生成链全绿 | AC-GOMO-04   |

#### 8.2 最小技术验证场景

| ID           | 前置与动作                                         | 可观察接受结果                                                      |
| ------------ | -------------------------------------------------- | ------------------------------------------------------------------- |
| CASE-GOMO-01 | 单一 `glowloom` 进程启动，经 `1123` 访问公开 `/api` | 认证、Cookie、CSRF、幂等、SSE、WebSocket 与改造前合同完全一致       |
| CASE-GOMO-02 | 上传 WebM 视频与导入 TXT/DOCX 文档                 | 单体进程内经有界信号量完成规范化与文本提取，无独立计算容器，临时文件无泄漏 |
| CASE-GOMO-03 | 并发报价确认、账号撤权与项目关闭                   | 本地 PostgreSQL ACID 事务保证唯一预占、立即撤权生效与引用保护       |
| CASE-GOMO-04 | 画布多人并发编辑触发 Go → Canvas gRPC `Prepare`    | Protobuf 二进制更新正确合并并投影；超时取消能及时释放服务端计算槽   |
| CASE-GOMO-05 | 发起创作 Agent 对话并中途取消/断线重连             | Go ↔ Agent 双向 gRPC 与 Server Streaming 正常推进，断连不泄漏订阅   |
| CASE-GOMO-06 | 业务写入后模拟进程重启（异步任务恢复）             | 事务型队列确保已提交业务对应的异步任务可靠恢复且不重复扣费          |
| CASE-GOMO-07 | 运行全量依赖方向门禁与 `golangci-lint`             | 零反向依赖（`domain` 零框架/Proto 依赖）、零 Wire 残留、lint 0 issues |
| CASE-GOMO-08 | 解析并启动精简后的 5 服务 Docker Compose           | 无健康依赖环，无废弃容器与环境变量，前端 `1122` 端到端可用          |

具体任务拆解与验证步骤见 [PRD33](../prd/33-Go模块化单体架构改造.md) 与 [Plan42](../plan/42-Go模块化单体架构改造执行计划.md)。

[原始需求32](../requirement/32-Go模块化单体架构改造需求.md) · [技术设计导航](00-设计导航.md) · [知识库索引](../index.mdx)
