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

> 独立 Agent 服务采用 Node.js、TypeScript 和受限 PostgreSQL，通过 gRPC 接收运行请求。当前运行内核为 Mastra，重构使用 Pi，模型网关继续采用 Vercel AI SDK，长任务接入 Temporal。见 [Agent 服务设计](workspace/content/design/48-Agent服务Pi架构与技术选型设计.md)。

## 在织光中创作

Glowloom 是一个围绕视觉创作组织的 Web 工作台。这个仓库同时包含 Next.js 前端、Go 后端、TypeScript Agent、私有 Yjs 协作运行时及产品文档。

- **从参考开始**：通过创作入口和多参考提示词编辑器，组织文字、图片及其他参考内容。
- **在画布中连接**：用节点组织创作内容、主体与引用关系，配合画布持久化和协作运行时。
- **管理创作资源**：通过资产、参考素材和主体入口，管理上传内容与可复用的创作资料。
- **接入 AI 模型**：配置供应商及模型；模型是否可用，以实际适配、配置和验证结果为准。

项目仍在持续开发。功能设计不代表全部已实现或通过验收；完整范围见[产品总览](workspace/content/design/24-产品总览与交付边界设计.md)，实际进展与阻塞见 [BACKLOG](BACKLOG.md)。真实供应商生成、邮件、支付及生产环境须分别验证。

## 开始开发

> 当前提供复用现有基础设施的开发环境。新克隆仓库仍需先准备依赖、配置和密钥；Compose 不会自动部署基础依赖或迁移数据库。

```sh
git clone https://github.com/StephenQiu30/glowloom.git
cd glowloom
```

启动前，按 [.env.example](.env.example) 与 [PROJECT](workspace/PROJECT.md) 准备本地配置：

1. 可用的 PostgreSQL 18、Redis、Kafka、Temporal 与对象存储。启用项目语义检索时，由环境负责人在外部 Milvus 离线准备并加载 `agent_project_evidence`，只给 Agent 配置可访问的 REST 地址及受限运行凭据。Go 不连接 Milvus。[部署与索引恢复](workspace/content/plan/43-Agent服务Pi架构重构执行计划.md#milvus-cutover)
2. `.env` 中的依赖连接、身份与会话密钥、协作令牌、两个方向独立的 Agent 服务令牌与受限 PostgreSQL DSN，模型接入另需凭据加密与请求 MAC 密钥。
3. 与运行版本匹配的 PostgreSQL 结构。空库使用 [schema.sql](backend/db/schema.sql) 初始化。已有库在部署前核对实际结构。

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

确认端口可用后，在仓库根目录启动：

```sh
lsof -nP -iTCP:1122 -iTCP:1123 -iTCP:1130 -sTCP:LISTEN
docker compose up -d --build --wait
docker compose ps
```

| 服务       | 本地地址                                                              |
| ---------- | --------------------------------------------------------------------- |
| 前端工作台 | [localhost:1122](http://localhost:1122)                               |
| Go 单体后端 | [127.0.0.1:1123](http://127.0.0.1:1123)（容器内 `:18080`，`--role=all`） |
| Workspace  | [localhost:1130/docs](http://localhost:1130/docs)                     |
| Agent      | Compose 内部 `agent:4402`（gRPC）/ `4401`（健康），无宿主端口         |
| Canvas     | Compose 内部 `canvas:4402`（gRPC）/ `4400`（健康），无宿主端口        |

首次启动成功后，打开工作台；需要私人素材、主体、画布或生成时，使用有效账号登录，并按对象权限访问。容器健康不等于真实生成能力已验收。

`docker-compose.yml` 是当前本地应用栈配置，包含 5 个应用服务：`frontend`、`backend`、`canvas`、`agent` 与 `workspace`（架构合同见 [设计47](workspace/content/design/47-Go模块化单体架构与RPC集成设计.md) 与 [设计48](workspace/content/design/48-Agent服务Pi架构与技术选型设计.md)）。Go 后端以模块化单体 `backend/cmd/glowloom --role=all` 运行，统一承接公开 HTTP/SSE/WebSocket API、后台任务 Worker、Kafka 事件 Relay 与进程内有界并发的文档提取及 FFmpeg 规范化，通过强类型 gRPC 与 `canvas` / `agent` 通信。更新后端镜像时执行：

```sh
docker compose up -d --build --wait backend
docker compose logs --tail=100 backend
```

后端已健康时，可单独更新前端：

```sh
docker compose up -d --build --no-deps --wait frontend
```

已有可用镜像时，单独启动前端可用 `docker compose up -d --no-build --no-deps --wait frontend`。在当前服务上执行 `docker compose ps` 并访问两个端口的 `/healthz` 即可确认启动状态。

### 本地开发与热更新

在仓库根目录使用 Docker Compose 2.32.0 或更高版本启动开发模式：

```sh
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build --watch
```

保存 `frontend/src` 或 `frontend/public` 下的文件后，Compose 将改动同步到 Next.js 开发容器。页面组件由 Fast Refresh 更新。前端依赖、配置或共享画布包变更时重建前端镜像。Go、Agent 和画布协作的源码变更会重建对应镜像并替换容器，期间该服务会短暂中断。

开发模式沿用同一个 Compose 项目和本地端口。结束开发模式后，执行 `docker compose up -d --build --wait` 可切回普通镜像。

### 单机 Docker 生产部署

生产部署在基础服务定义上显式叠加 `docker-compose.prod.yml`，不要叠加 `docker-compose.dev.yml`。先复制并填写环境模板（不要覆盖已有文件）：

```bash
cp -n .env.production.example .env.production
chmod 600 .env.production
```

生产 Compose 在宿主机从当前源码构建带唯一 `GLOWLOOM_RELEASE_TAG` 的应用镜像，Go 使用 `backend/Dockerfile` 的 `production` target；PostgreSQL、Redis、Kafka、对象存储和 Temporal 必须由外部生产服务提供。Agent 连接外部 Temporal 时强制挂载 CA、客户端证书和私钥，并以只读方式挂入容器。证书文件路径只写在未跟踪的 `.env.production` 中；证书需让 Agent 容器 UID 1000 可读，同时限制客户端私钥权限，不得设为全局可读。

对公网的 HTTPS 应由宿主机反向代理终止，并转发到仅绑定回环地址的前端 `127.0.0.1:1122`；Workspace 仅在 `127.0.0.1:1130`。生产配置不发布 Go 后端端口，并通过 TLS 连接外部 Temporal 集群。设置好 `.env.production` 后运行：

```bash
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml config --quiet
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
```

该 Compose 文件提供单机服务拓扑，不替代反向代理、外部数据服务、Temporal 集群持久化/备份或数据库结构升级流程。

<details>
<summary>配置、数据库初始化与运行注意事项</summary>

两端的浏览器 Origin 同步固定为 `http://localhost:1122`，忽略 `.env` 中旧的 Origin，避免端口切换后登录或写入被 Origin 校验拒绝。worker/relay 健康检查在容器内执行，不额外开放宿主端口。

现有 PostgreSQL、Redis、Kafka、COS、身份密钥及 `.env` 须提前准备。Compose 复用这些资源，数据库结构在部署前独立核对。

部署管理员预建 `glowloom_app NOLOGIN NOSUPERUSER` 和独立的受限 `glowloom_agent LOGIN NOSUPERUSER`，通过受保护的渠道配置登录凭据。由结构所有者执行一次空库初始化：

```sh
psql "$GLOWLOOM_SCHEMA_DB_DSN" -X --single-transaction -v ON_ERROR_STOP=1 -f backend/db/schema.sql
```

应用启动依赖已初始化的业务结构。配置 `GLOWLOOM_AGENT_DB_DSN` 使用该受限角色，`GLOWLOOM_AGENT_SERVICE_TOKEN` 和 `GLOWLOOM_AGENT_BUSINESS_TOKEN` 为两个不同的至少32字节凭据；Go 不能把自己的业务库账号复用于 Agent。

分模块定义保存在 `backend/db/schema/`。使用 `psql -f` 加载入口，保留各模块的相对路径。CI 使用同一个入口。

已有业务库以 PostgreSQL 中的实际结构为准。部署前从相同版本的 `schema.sql` 建立隔离参考库，再用同版本的 PostgreSQL 18 客户端对两库分别执行 `pg_dump --schema-only --restrict-key=GlowloomSchemaCompare`，核对表、约束、索引、触发器和授权。按实际时间核对月分区，按环境核对所有者。发现结构差异时暂停部署并由数据库管理员处理。完整 schema 仅允许用于空库。详见 [PostgreSQL pg_dump 文档](https://www.postgresql.org/docs/18/app-pgdump.html)。

启动前确认1122和1123未被占用：`lsof -nP -iTCP:1122 -iTCP:1123 -sTCP:LISTEN`。若被其他进程占用，应先协调端口冲突，再启动应用。启动后使用 `docker compose ps` 查看状态，使用 `docker compose logs --tail=100 backend` 排查启动错误；可分别请求前端、后端的 `/healthz` 检查访问链路。

身份与会话密钥由 `.env` 直接注入，配置名及格式见 `.env.example`：`GLOWLOOM_IDENTITY_KEY`、`GLOWLOOM_IDENTITY_JWT_PRIVATE_KEY`、`GLOWLOOM_IDENTITY_JWT_VERIFY_KEYS`、`GLOWLOOM_IDENTITY_JWT_ACTIVE_KID`、`GLOWLOOM_IDENTITY_REFRESH_RECEIPT_KEY`。JWT 私钥使用 Base64 PEM，验证映射为 KID 到 Base64 公钥 PEM 的 JSON，回执密钥为独立32字节 Base64值；运行时不加载独立密钥文件或 Compose secret 挂载。已有密钥不得随启动重新生成，缺失密钥按恢复授权处理，身份主密钥必须保留。

模型预设接入还需要独立的凭据加密 RSA 密钥对与请求 MAC 密钥，配置四个 `GLOWLOOM_CREDENTIAL_*` 项（见 `.env.example`）。采用 PEM 环境值，或由部署环境明确提供容器内只读密钥文件并配置对应 FILE 项；当前 Compose 不自动挂载宿主凭据目录。首次配置使用至少 2048 位 RSA 的 PKCS8 私钥及 PKIX 公钥；请求 MAC 密钥为随机 32 字节的十六进制编码。密钥文件和 `.env` 不进入 Git，已有加密凭据对应的密钥必须保留，不在启动时自动重新生成。Compose 的 `worker --queues=auto` 与显式 `--role=all` 都在配置私钥后加入 `provider` 队列；没有私钥时只选 flow、media，agent.codex 不自动启用。显式 `--role=worker --queues=provider` 仍可单独选择供应商队列。

Go 二进制和 Next.js 构建产物均在镜像构建阶段生成，容器启动时直接运行镜像内产物。变更代码、依赖、Dockerfile 或 Compose 配置后，使用上述带 `--build` 的命令更新对应服务。构建会纳入工作区当前源码，包括未提交修改。

</details>

业务 Kafka 主题按领域和事件命名，例如 `glowloom.audit.recorded`。[部署与切换](workspace/content/operations/04-Kafka主题部署与切换.md)

### 管理后台日志

在既有 Kafka 预建主题 `glowloom.<环境>.diagnostics`（本地为 `glowloom.local.diagnostics`），按环境设置复制数、允许的同步副本下限、磁盘配额和保留期。规划七天排障窗口时可使用七天主题保留期，并核对磁盘配额覆盖写入峰值。Go 运行身份需要该主题读写权限及同名加 `.index` 后缀的消费组权限。多副本部署使用同一环境名和消费组。

Go 和 Next 服务设置 `GLOWLOOM_LOG_MODE=kafka` 和相同的 `GLOWLOOM_LOG_INGEST_TOKEN`（32～256 字节）。Go 复用 `GLOWLOOM_KAFKA_BROKERS`，将已确认的诊断事件消费到 PostgreSQL 的 `log_center`。在 `/admin/logs` 输入一次请求的 `X-Request-Id` 核对两个来源。来源水位随实际回执更新，空闲来源可显示较早的检查时间。使用 `off` 暂停采集后，保留期内的历史仍可查询。

使用已有 Prometheus 时，可加载 [Go 日志告警规则](backend/observability/alerts.yaml)。在私有指标端点用 `glowloom_outbox_pending` 和 `glowloom_outbox_oldest_seconds` 查看待发量和最早等待时长。

已在 Kafka 确认的事件可在保留期内重读；内存缓冲中的普通诊断可能在异常退出时丢失。业务受理与扣费仍以所属模块的持久记录为准。

## 配置文件职责与使用

配置由不同工具按各自的格式读取，不能只因扩展名相同就合并；也不能把“文件存在”当作“自动生效”。Compose 描述服务拓扑，`.env` 文件提供变量值，工程 YAML 则分别由对应工具读取。

| 文件 | 用途 | 使用方式与现状 |
| --- | --- | --- |
| [`docker-compose.yml`](docker-compose.yml) | 本地应用栈入口，复用外部 PostgreSQL、Redis、Kafka、Temporal 和对象存储；不负责部署基础设施或数据库结构。 | 仓库根目录执行 `docker compose up -d --build --wait`。默认配置含本地构建、回环地址，并通过 `host.docker.internal` 连接宿主机 Temporal。 |
| [`docker-compose.dev.yml`](docker-compose.dev.yml) | Compose Watch 开发覆盖层，定义源码同步与镜像重建规则；不会自动叠加。 | 显式组合使用：`docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build --watch`。 |
| [`docker-compose.prod.yml`](docker-compose.prod.yml) | 单机 Docker 生产覆盖层；使用 Go production 镜像、唯一发布标签和外部 mTLS Temporal，不发布后端宿主端口。 | 用 `--env-file .env.production` 与基础配置一起启动；宿主反向代理负责 HTTPS。该文件不部署数据库、Kafka、Redis 或 Temporal 集群。 |
| [`.env.example`](.env.example)、[`.env.production.example`](.env.production.example) 与本地 `.env` / `.env.production` | 本地及生产环境变量模板和实际值。Compose 默认读取项目目录下的 `.env` 做插值；只有显式映射到服务 `environment`/`env_file` 的变量才会进入容器。 | 生产启动时显式传入 `--env-file .env.production`。`.env` 和 `.env.*` 被忽略；模板不放真实凭据。 |
| [`backend/buf.yaml`](backend/buf.yaml)、[`backend/buf.gen.yaml`](backend/buf.gen.yaml) | Proto 模块 lint/breaking 规则，以及 Go 和 gRPC 代码生成插件配置。 | 可在 `backend/` 手动执行 `buf lint`、`buf generate`；当前 CI 工作流没有执行 Buf 校验或生成一致性检查。 |
| [`backend/.golangci.yml`](backend/.golangci.yml) | Go lint/format 规则；由 `golangci-lint` 自动发现。 | CI 在 `backend/` 执行 `golangci-lint run ./...`，会读取此配置。 |
| [`backend/observability/alerts.yaml`](backend/observability/alerts.yaml) | Prometheus 告警规则，引用 Go 日志投影、拒绝和未确认投递指标；仓库内没有 Prometheus 服务或自动加载配置。 | 接入外部 Prometheus 的规则加载配置后才生效；可用 `promtool check rules backend/observability/alerts.yaml` 校验。 |
| `agent/`、`canvas/`、`frontend/`、`workspace/` 下的 `pnpm-workspace.yaml` | 各独立 Node 项目的 pnpm 安装策略（如允许哪些依赖运行构建脚本、例外的新版本等待期）；它们没有声明一个跨目录共享 workspace。 | CI 在对应项目目录安装依赖时读取；各项目配置不同，不合并。 |
| 上述四个项目各自的 `pnpm-lock.yaml` | 精确锁定该项目依赖树，保障本地与 CI 可复现安装；不是手写配置。 | 由 pnpm 在依赖变更时更新，提交时与对应 `package.json` 一起审阅，不手工合并或删除。 |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | GitHub Actions 的 CI 流程、质量门禁和触发条件。 | 推送、PR 或手动触发时由 GitHub Actions 执行。 |
| [`.github/fixtures/services.yml`](.github/fixtures/services.yml) | CI 集成测试依赖的临时 PostgreSQL、Kafka、Temporal、Milvus 服务；其中 PostgreSQL 的 `trust` 认证仅用于隔离 CI fixture。 | 由 CI 工作流启动；不要当作本地/生产 Compose 栈使用。 |
| `agent/resources/skills/<技能>/agents/openai.yaml` | 每个技能包单独携带的展示元数据；发布技能时读取 `display_name` 和 `short_description`，不承载服务连接或模型密钥配置。 | 随所属技能维护。不同技能的名称和简介不同，保留在技能目录内，不合并。 |

目前根目录三份 Compose 分别负责默认本地栈、开发热更新和单机生产覆盖；生产覆盖依赖已有 HTTPS 反向代理及外部数据/Temporal 服务，不等于完整生产平台。生产配置要求 `.env.production` 提供 TLS CA、客户端证书与私钥路径；证书只读挂载到 Agent 容器。`docker-compose-env.yml` 不需要创建，环境变量用 `.env` / `.env.production` 管理。

截图中的 `alerts.yaml` 只在外部 Prometheus 加载后才生效。Buf 配置目前没有 CI 门禁；技能元数据和 pnpm 策略则分别由技能发布流程和 pnpm 安装流程消费。

## 仓库结构

```text
frontend/      Next.js 工作台与交互界面（含画布编辑器 UI）
backend/       单 Go module 模块化单体（API / Worker / Relay）与数据库唯一结构定义
agent/         独立 Node 24 TypeScript Agent 服务（gRPC + MCP + Kysely，目标内核 Pi）
canvas/        纯 Yjs 协作引擎（同构内核 + 无状态 gRPC 候选计算）
workspace/     官方 Fumadocs 知识库（正文在 content/）
```

GitHub 仓库现名为 `StephenQiu30/glowloom`。后端保留根单 Go module `github.com/StephenQiu30/glowloom-server/backend`，唯一入口为 `backend/cmd/glowloom`，按 [设计47](workspace/content/design/47-Go模块化单体架构与RPC集成设计.md) 组织模块化单体目录：

```text
backend/
  cmd/glowloom/  模块化单体唯一入口（默认 --role=all）
  internal/      identity/、creation/、media/、execution/、agent/、skill/、analytics/、observability/、audit/、infra/、platform/、app/、gen/
  api/proto/     唯一跨服务 gRPC/Protobuf 协议源（Buf 管理）
  tests/         集中行为与工程门禁
  db/            schema.sql 入口、schema/ 模块、公共 data.sql
```

配置只使用当前 `GLOWLOOM_*`，旧环境变量别名已移除；运行资源名称以实际部署为准。

## 文档与协作

| 入口                                                                                                                                                    | 内容                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| [文档索引](workspace/content/index.mdx)                                                                                                            | 从产品范围进入各主题文档       |
| [总体架构设计](workspace/ARCHITECTURE.md) | 服务拓扑、业务职责和数据边界 |
| [产品总览](workspace/content/design/24-产品总览与交付边界设计.md) · [设计导航](workspace/content/design/00-设计导航.md)                                 | 能力范围、技术方案与交付边界   |
| [工作台与创作入口](workspace/content/design/09-统一顶栏与阶段入口设计.md) · [多参考编辑器](workspace/content/design/06-多参考提示词编辑器调研与设计.md) | 创作流程与交互合同             |
| [AI 接入](workspace/content/design/07-AI平台接入市场调研与架构设计.md)                                                                                  | 供应商与模型接入方案           |
| [用户系统](workspace/content/prd/01-用户系统.md) · [需求与软件规格](workspace/content/requirement/02-用户系统需求.md)                                       | 账号、权限及验收规则           |
| [PROJECT](workspace/PROJECT.md) · [AGENTS](AGENTS.md) · [DESIGN](DESIGN.md)                                                                                       | 工程工具链、协作规则与视觉规范 |
| [BACKLOG](BACKLOG.md)                                                                                                                                   | 当前实施进展、剩余工作和阻塞   |

文档按 Requirement → Design → PRD → Plan 维护问题与规格、技术方案、产品验收及实施证据，使用[四层模板](workspace/content/templates/00-模板导航.md)。当前待办与阻塞见 [BACKLOG](BACKLOG.md)，验收证据见对应计划。

总体架构和工程规范位于 `workspace/`，专题正文位于 `workspace/content/`。独立 Workspace 使用 Fumadocs 提供 Markdown 阅读、搜索和源码入口，启动与部署见[服务说明](workspace/README.md)。

默认 CI 包含后端全量 Race、隔离 PostgreSQL 集成与协作运行时测试，以及前端全量 Jest 测试 和含 TypeScript 检查的生产构建。完整质量门禁见 [PROJECT](workspace/PROJECT.md#4-质量门禁)。CI 通过不代表真实邮件、供应商或生产环境已通过验收。

## 许可

项目采用 [MIT License](LICENSE)。第三方素材与依赖的版权说明见 [THIRD_PARTY_NOTICES](frontend/public/THIRD_PARTY_NOTICES.md) 及对应目录中的许可文件。
