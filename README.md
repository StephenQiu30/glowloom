<p align="center">
  <img src="frontend/public/brand/icons/icon-192.png" width="72" height="72" alt="Glowloom 织光标识">
</p>

<h1 align="center">Glowloom · 织光</h1>

<p align="center">把图片、视频、声音与参考素材，组织在同一张创作画布上。</p>

<p align="center">
  <a href="https://github.com/StephenQiu30/glowloom/actions/workflows/ci.yml"><img src="https://github.com/StephenQiu30/glowloom/actions/workflows/ci.yml/badge.svg" alt="CI 构建与测试状态"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-171717" alt="MIT License"></a>
</p>

<p align="center">
  <a href="#开始开发">开始开发</a> ·
  <a href="workspace/content/index.mdx">阅读文档</a> ·
  <a href="BACKLOG.md">当前进展</a>
</p>

> Agent 使用 NestJS、Pi Agent Core 和 Prisma 7。独立 AI 网关负责模型转发，文本使用 Pi AI 适配器。持久任务由 Temporal 调度。各服务的职责和迁移进度见[总体架构](workspace/ARCHITECTURE.md)。

## 在织光中创作

Glowloom 是面向个人与团队的视觉创作工作台。仓库包含 Frontend、Backend、独立 Canvas（Go 与 Yjs）、Agent、独立 AI 网关和 Workspace。

- **从参考开始**：通过创作入口和多参考提示词编辑器，组织文字、图片及其他参考内容。
- **在画布中连接**：用节点组织创作内容、主体与引用关系，配合画布持久化和协作运行时。
- **管理创作资源**：通过资产、参考素材和主体入口，管理上传内容与可复用的创作资料。
- **接入 AI 模型**：配置供应商及模型；模型是否可用，以实际适配、配置和验证结果为准。

项目仍在持续开发。功能设计不代表全部已实现或通过验收；完整范围见[产品总览](workspace/content/04-Go核心服务/design/04-产品总览与交付边界设计.md)，实际进展与阻塞见 [BACKLOG](BACKLOG.md)。真实供应商生成、邮件、支付及生产环境须分别验证。

## 开始开发

> 当前提供复用现有基础设施的开发环境。新克隆仓库仍需先准备依赖、配置和密钥；Compose 不会自动部署基础依赖或迁移数据库。

```sh
git clone https://github.com/StephenQiu30/glowloom.git
cd glowloom
```

启动前，按 [.env.example](.env.example) 与 [PROJECT](workspace/PROJECT.md) 准备本地配置：

1. 可用的 PostgreSQL 18、Redis、Kafka、Temporal 与对象存储。项目资料由 Go 读取，Skill 与个人记忆在授权范围内做本地词法匹配。
2. 按 [.env.example](.env.example) 填写依赖连接、身份与 Access 会话密钥、Agent 服务凭据、网关的三个方向令牌、Canvas 的三个服务令牌及受限 DSN。模型接入还需要凭据加密与请求 MAC 密钥。
3. 业务空库由管理员加载 [schema.sql](backend/db/schema.sql)，独立 Canvas 空库加载 [canvas.sql](backend/db/canvas.sql)。已有画布按[独立 Canvas 数据搬迁方案](workspace/content/03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)离线搬迁并核对后再连接新库。

发布随仓库维护的内置技能时，构建 Agent 并通过有权写入技能目录的运维连接执行离线同步。运行中的 Agent 动态读取已发布版本，创作入口根据项目上下文解析和锁定版本。

```sh
cd agent
pnpm build
pnpm skills:sync --dry-run
# 在运维环境设置 GLOWLOOM_SKILL_SYNC_DB_DSN 后执行
pnpm skills:sync
cd ..
```

本地需要验证工作区中的技能包时，可启用 `GLOWLOOM_SKILL_LOCAL_OVERRIDE=true`。内置包位于 `agent/resources/skills/`，修改已发布内容时递增包版本。

在仓库根目录先启动基础设施。首次运行时，由管理员准备业务库和独立 Canvas 库，再启动应用。

```sh
docker compose -f docker-compose-env.yml up -d --wait
# 首次启动先按下方说明初始化数据库结构和运行角色。
docker compose up -d --build --wait
docker compose ps
```

| 服务       | 本地地址                                                              |
| ---------- | --------------------------------------------------------------------- |
| 前端工作台 | [localhost:1122](http://localhost:1122)                               |
| Go 单体后端 | Compose 内部 `backend:8080`（业务 API）与 `backend:4403`（内部 gRPC） |
| Workspace  | [localhost:1130/docs](http://localhost:1130/docs)                     |
| Agent      | Compose 内部 `agent:4401`（HTTP），无宿主端口 |
| AI 网关    | Compose 内部 `ai-gateway:4420`（HTTP 与流式转发），无宿主端口 |
| Canvas     | Compose 内部 `canvas:4410`（HTTP、MCP、WebSocket）与 `canvas:4411`（生命周期 gRPC） |

首次启动成功后，打开工作台；需要私人素材、主体、画布或生成时，使用有效账号登录，并按对象权限访问。容器健康不等于真实生成能力已验收。

正式应用入口是 `docker-compose.yml`。Canvas 镜像运行 Go 业务进程与 Yjs CRDT 进程。Go 连接独立 PostgreSQL 并发布 Kafka outbox，Yjs 负责合并并发更新。Backend 的 `--role=all` 继续承接业务 API、Worker 与 Relay，并通过私有 gRPC 与 Canvas 交换鉴权和生命周期请求。Agent 通过私有 HTTP MCP 调用 Canvas，前端将画布 WebSocket 转发到同一个 Canvas 服务。更新涉及双方的 Go 源码后重建两个镜像：

```sh
docker compose up -d --build --wait canvas backend
docker compose logs --tail=100 canvas backend
```

后端已健康时，可单独更新前端：

```sh
docker compose up -d --build --no-deps --wait frontend
```

日常检查用 `docker compose ps`。基础设施状态用 `docker compose -f docker-compose-env.yml ps` 检查。两个项目通过 `GLOWLOOM_DOCKER_NETWORK` 指定的私有网络通信，基础设施维护独立的持久卷。

独立 Canvas 的生产启动仍受服务端限制。公网切换条件见[独立 Canvas 发布设计](workspace/content/03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)。

<details>
<summary>配置、数据库初始化与运行注意事项</summary>

Backend、Canvas 和前端复用同一个 `GLOWLOOM_PUBLIC_ORIGIN`，本地默认为 `http://localhost:1122`。Canvas、Agent、Yjs 计算及 worker/relay 的健康检查使用容器内端口。

基础设施入口启动 PostgreSQL、Redis、Kafka 和 Temporal。运行 `--role=all` 时，Backend 的 Worker 需要通过 `GLOWLOOM_OBJECT_STORAGE_CONFIG` 配置可访问的 COS 写入配置及其凭据。部署前核对 `.env`、身份密钥和数据库结构。

部署管理员创建空业务库 `glowloom`、`glowloom_app NOLOGIN NOSUPERUSER`、[四个受限业务角色](backend/db/schema/00-bootstrap.sql)、业务运行账号，以及分别用于 Agent 和网关的 `glowloom_agent`、`glowloom_gateway` 两个独立受限的 `LOGIN NOSUPERUSER` 角色，再配置登录凭据。由结构所有者执行一次空库初始化：

```sh
docker compose -f docker-compose-env.yml exec postgres \
  psql -U postgres -d glowloom -X --single-transaction -v ON_ERROR_STOP=1 -f /schema/schema.sql
```

应用启动依赖已初始化的业务结构。配置 `GLOWLOOM_AGENT_DB_DSN` 使用 `glowloom_agent`，`GLOWLOOM_AGENT_SERVICE_TOKEN` 和 `GLOWLOOM_AGENT_BUSINESS_TOKEN` 为两个不同的至少32字节凭据；Go 不能把自己的业务库账号复用于 Agent。

Go 和 Agent 通过 `GLOWLOOM_AI_GATEWAY_ORIGIN` 调用独立网关。网关以 `GLOWLOOM_AGENT_ROLE=gateway` 单独启动，使用 `GLOWLOOM_AI_GATEWAY_DB_DSN` 连接 `glowloom_gateway`，用 `GLOWLOOM_REDIS_URL` 连接共享 Redis。`GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN`（Go 调网关）、`GLOWLOOM_AI_GATEWAY_AGENT_TOKEN`（Agent 调网关）和 `GLOWLOOM_AI_GATEWAY_BUSINESS_TOKEN`（网关回调 Go）须分别生成至少 32 字节的独立凭据，不与 Agent 服务令牌复用。

在管理台选择模型服务或调用方，保存路由和流量保护后，新请求直接使用当前设置。默认每分钟 600 次，Go 每实例有 128 个调用方并发名额，其中 16 个预留给交互请求。详见[网关设置与请求链路](workspace/public/design/ai-gateway/guide.html)和[隔离验证](backend/tests/aigateway/README.md)。初始化 SQL 仅用于空库，已有业务库不能直接重放。

Canvas 管理员单独创建受限的 `glowloom_canvas` NOLOGIN 组、专用运行账号和空库 `glowloom_canvas`，通过同一个 PostgreSQL 容器执行 `psql -U postgres -d glowloom_canvas -X --single-transaction -v ON_ERROR_STOP=1 -f /schema/canvas.sql`。应用使用受限账号的 `GLOWLOOM_CANVAS_DB_DSN`。若环境关闭 Kafka 自动建主题，部署前创建 `glowloom.workspace.project_canvas_provision`、`glowloom.canvas.authority_invalidated`、`glowloom.canvas.document_changed` 和 `glowloom.canvas.collaboration_committed`。

分模块定义保存在 `backend/db/schema/`。使用 `psql -f` 加载入口，保留各模块的相对路径。CI 使用同一个入口。

已有业务库以 PostgreSQL 中的实际结构为准。部署前从相同版本的 `schema.sql` 建立隔离参考库，再用同版本的 PostgreSQL 18 客户端对两库分别执行 `pg_dump --schema-only --restrict-key=GlowloomSchemaCompare`，核对表、约束、索引、触发器和授权。按实际时间核对月分区，按环境核对所有者。发现结构差异时暂停部署并由数据库管理员处理。完整 schema 仅允许用于空库。详见 [PostgreSQL pg_dump 文档](https://www.postgresql.org/docs/18/app-pgdump.html)。

启动前确认回环端口 1122 和 1130 可用。启动错误可用 `docker compose logs --tail=100 canvas backend agent frontend` 排查。

身份与会话密钥由 `.env` 直接注入，配置名及格式见 `.env.example`：`GLOWLOOM_IDENTITY_KEY`、`GLOWLOOM_IDENTITY_JWT_PRIVATE_KEY`、`GLOWLOOM_IDENTITY_JWT_VERIFY_KEYS`、`GLOWLOOM_IDENTITY_JWT_ACTIVE_KID`、`GLOWLOOM_IDENTITY_REFRESH_RECEIPT_KEY`。JWT 私钥使用 Base64 PEM，验证映射为 KID 到 Base64 公钥 PEM 的 JSON，回执密钥为独立32字节 Base64值；运行时不加载独立密钥文件或 Compose secret 挂载。已有密钥不得随启动重新生成，缺失密钥按恢复授权处理，身份主密钥必须保留。

模型预设接入还需要独立的凭据加密 RSA 密钥对与请求 MAC 密钥，配置四个 `GLOWLOOM_CREDENTIAL_*` 项（见 `.env.example`）。采用 PEM 环境值，或由部署环境明确提供容器内只读密钥文件并配置对应 FILE 项；当前 Compose 不自动挂载宿主凭据目录。首次配置使用至少 2048 位 RSA 的 PKCS8 私钥及 PKIX 公钥；请求 MAC 密钥为随机 32 字节的十六进制编码。密钥文件和 `.env` 不进入 Git，已有加密凭据对应的密钥必须保留，不在启动时自动重新生成。

Compose 的 Go 服务以 `--role=all` 运行，与 `--role=worker --queues=auto` 共用队列选择。配置独立网关地址和服务身份后，或配置凭据私钥后，自动选择 `flow,media,provider`。仅配置网关时也需要 `provider` 处理结算回执与恢复任务。两者都未配置时自动选择 `flow,media`。分进程部署时可用 `--role=worker --queues=provider` 单独启动。只启动 `--role=api` 不会处理后台任务。

Go 二进制和 Next.js 构建产物均在镜像构建阶段生成，容器启动时直接运行镜像内产物。变更代码、依赖、Dockerfile 或 Compose 配置后，使用上述带 `--build` 的命令更新对应服务。构建会纳入工作区当前源码，包括未提交修改。

</details>

业务 Kafka 主题按领域和事件命名，例如 `glowloom.audit.recorded`。[部署与切换](workspace/content/11-运维与治理/04-Kafka主题部署与切换.md)

### 管理后台日志

在既有 Kafka 预建主题 `glowloom.<环境>.diagnostics`（本地为 `glowloom.local.diagnostics`），按环境设置复制数、允许的同步副本下限、磁盘配额和保留期。规划七天排障窗口时可使用七天主题保留期，并核对磁盘配额覆盖写入峰值。Go 运行身份需要该主题读写权限及同名加 `.index` 后缀的消费组权限。多副本部署使用同一环境名和消费组。

Go 和 Next 服务设置 `GLOWLOOM_LOG_MODE=kafka` 和相同的 `GLOWLOOM_LOG_INGEST_TOKEN`（32～256 字节）。Go 复用 `GLOWLOOM_KAFKA_BROKERS`，将已确认的诊断事件消费到 PostgreSQL 的 `log_center`。在 `/admin/logs` 输入一次请求的 `X-Request-Id` 核对两个来源。来源水位随实际回执更新，空闲来源可显示较早的检查时间。使用 `off` 暂停采集后，保留期内的历史仍可查询。

使用已有 Prometheus 时，可加载 [Go 日志告警规则](backend/observability/alerts.yaml)。在私有指标端点用 `glowloom_outbox_pending` 和 `glowloom_outbox_oldest_seconds` 查看待发量和最早等待时长。

已在 Kafka 确认的事件可在保留期内重读；内存缓冲中的普通诊断可能在异常退出时丢失。业务受理与扣费仍以所属模块的持久记录为准。

## 配置文件职责与使用

配置由不同工具按各自的格式读取，不能只因扩展名相同就合并；也不能把“文件存在”当作“自动生效”。Compose 描述服务拓扑，`.env` 文件提供变量值，工程 YAML 则分别由对应工具读取。

| 文件 | 用途 | 使用方式与现状 |
| --- | --- | --- |
| [`docker-compose.yml`](docker-compose.yml) | 正式应用入口，启动前端、Backend、Canvas、Agent 和 Workspace。 | `docker compose up -d --build --wait` |
| [`docker-compose-env.yml`](docker-compose-env.yml) | 环境启动入口，启动 PostgreSQL、Redis、Kafka 和 Temporal，管理私有网络及持久卷。 | `docker compose -f docker-compose-env.yml up -d --wait` |
| [`.env.example`](.env.example) 与本地 `.env` | 两个入口共用的变量模板和实例配置。 | 配置实际连接和密钥后启动。 |
| [`backend/buf.yaml`](backend/buf.yaml)、[`backend/buf.gen.yaml`](backend/buf.gen.yaml) | Proto 模块 lint/breaking 规则，以及 Go 和 gRPC 代码生成插件配置。 | Backend CI 检查 lint、协议兼容性与 Go 生成一致性。可在 `backend/` 使用 Buf 1.69.0、`protoc-gen-go` 1.36.12 和 `protoc-gen-go-grpc` 1.6.1 复现。 |
| [`backend/.golangci.yml`](backend/.golangci.yml) | Go lint/format 规则；由 `golangci-lint` 自动发现。 | CI 在 `backend/` 执行 `golangci-lint run ./...`，会读取此配置。 |
| [`backend/observability/alerts.yaml`](backend/observability/alerts.yaml) | Prometheus 告警规则，引用 Go 日志投影、拒绝和未确认投递指标；仓库内没有 Prometheus 服务或自动加载配置。 | 接入外部 Prometheus 的规则加载配置后才生效；可用 `promtool check rules backend/observability/alerts.yaml` 校验。 |
| `agent/`、`canvas/`、`frontend/`、`workspace/` 下的 `pnpm-workspace.yaml` | 各独立 Node 项目的 pnpm 安装策略（如允许哪些依赖运行构建脚本、例外的新版本等待期）；它们没有声明一个跨目录共享 workspace。 | CI 在对应项目目录安装依赖时读取；各项目配置不同，不合并。 |
| 上述四个项目各自的 `pnpm-lock.yaml` | 精确锁定该项目依赖树，保障本地与 CI 可复现安装；不是手写配置。 | 由 pnpm 在依赖变更时更新，提交时与对应 `package.json` 一起审阅，不手工合并或删除。 |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | GitHub Actions 的 CI 流程、质量门禁和触发条件。 | 推送、PR 或手动触发时由 GitHub Actions 执行。 |
| [`.github/fixtures/services.yml`](.github/fixtures/services.yml) | CI 集成测试依赖的临时 PostgreSQL、Kafka、Temporal 服务；其中 PostgreSQL 的 `trust` 认证仅用于隔离 CI fixture。 | 由 CI 工作流启动；不要当作本地/生产 Compose 栈使用。 |
| `agent/resources/skills/<技能>/agents/openai.yaml` | 每个技能包单独携带的展示元数据；发布技能时读取 `display_name` 和 `short_description`，不承载服务连接或模型密钥配置。 | 随所属技能维护。不同技能的名称和简介不同，保留在技能目录内，不合并。 |


截图中的 `alerts.yaml` 只在外部 Prometheus 加载后才生效。技能元数据和 pnpm 策略分别由技能发布流程和 pnpm 安装流程读取。

## 仓库结构

```text
frontend/      Next.js 工作台与交互界面（含画布编辑器 UI）
backend/       单 Go module 模块化单体（API / Worker / Relay）及 Canvas Go 入口与两库结构定义
agent/         独立 Node 24 TypeScript Agent 服务（Pi、gRPC、MCP、Prisma 7）
canvas/        独立服务镜像与 Yjs 同构内核，启动 Go Canvas 与 NestJS 候选计算进程
workspace/     官方 Fumadocs 知识库（正文在 content/）
```

GitHub 仓库现名为 `StephenQiu30/glowloom`。后端保留根单 Go module `github.com/StephenQiu30/glowloom-server/backend`，唯一入口为 `backend/cmd/glowloom`，按 [设计47](workspace/content/04-Go核心服务/design/01-Go模块化单体架构与RPC集成设计.md) 组织模块化单体目录：

```text
backend/
  cmd/glowloom/  模块化单体唯一入口（默认 --role=all）
  internal/      identity/、creation/、media/、execution/、agent/、skill/、datacenter/、analytics/、observability/、audit/、infra/、platform/、app/、gen/
  api/proto/     唯一跨服务 gRPC/Protobuf 协议源（Buf 管理）
  tests/         集中行为与工程门禁
  db/            业务库 schema.sql、画布库 canvas.sql、共享 schema/ 模块和业务种子 data.sql
```

配置只使用当前 `GLOWLOOM_*`，旧环境变量别名已移除；运行资源名称以实际部署为准。

## 文档与协作

| 入口                                                                                                                                                    | 内容                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| [文档索引](workspace/content/index.mdx)                                                                                                            | 从产品范围进入各主题文档       |
| [总体架构设计](workspace/ARCHITECTURE.md) | 服务拓扑、业务职责和数据边界 |
| [产品总览](workspace/content/04-Go核心服务/design/04-产品总览与交付边界设计.md) · [设计导航](workspace/content/index.mdx)                                 | 能力范围、技术方案与交付边界   |
| [工作台与创作入口](workspace/content/04-Go核心服务/design/03-统一顶栏与阶段入口设计.md) · [多参考编辑器](workspace/content/06-创作工作台与资产主体/design/01-多参考提示词编辑器调研与设计.md) | 创作流程与交互合同             |
| [AI 接入](workspace/archive/legacy-ai-gateway/design/07-AI平台接入市场调研与架构设计.md)                                                                                  | 供应商与模型接入方案           |
| [用户系统](workspace/content/05-用户与团队系统/prd/01-用户系统.md) · [需求与软件规格](workspace/content/05-用户与团队系统/requirement/01-用户系统需求.md)                                       | 账号、权限及验收规则           |
| [PROJECT](workspace/PROJECT.md) · [AGENTS](AGENTS.md) · [DESIGN](DESIGN.md)                                                                                       | 工程工具链、协作规则与视觉规范 |
| [BACKLOG](BACKLOG.md)                                                                                                                                   | 当前实施进展、剩余工作和阻塞   |

文档按 Requirement → Design → PRD → Plan 维护问题与规格、技术方案、产品验收及实施证据，使用[四层模板](workspace/content/12-文档模板/00-模板导航.md)。当前待办与阻塞见 [BACKLOG](BACKLOG.md)，验收证据见对应计划。

总体架构和工程规范位于 `workspace/`，专题正文位于 `workspace/content/`。独立 Workspace 使用 Fumadocs 提供 Markdown 阅读、搜索和源码入口，启动与部署见[服务说明](workspace/README.md)。

默认 CI 包含后端全量 Race、隔离 PostgreSQL 集成与协作运行时测试，以及前端全量 Jest 测试 和含 TypeScript 检查的生产构建。完整质量门禁见 [PROJECT](workspace/PROJECT.md#4-质量门禁)。CI 通过不代表真实邮件、供应商或生产环境已通过验收。

## 许可

项目采用 [MIT License](LICENSE)。第三方素材与依赖的版权说明见 [THIRD_PARTY_NOTICES](frontend/public/THIRD_PARTY_NOTICES.md) 及对应目录中的许可文件。
